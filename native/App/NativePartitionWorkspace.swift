import CryptoKit
import Foundation

enum NativePartitionError: Error {
    case recipeMismatch, graphMismatch, invalidRange, invalidExternalData
}

struct NativePartitionRecipe: Decodable {
    enum Segment: Decodable {
        case literal(Data)
        case range(offset: Int, length: Int)

        init(from decoder: Decoder) throws {
            let value = try decoder.singleValueContainer()
            if let text = try? value.decode(String.self) {
                guard let bytes = Data(base64Encoded: text) else { throw NativePartitionError.recipeMismatch }
                self = .literal(bytes)
            } else {
                let range = try value.decode([Int].self)
                guard range.count == 2 else { throw NativePartitionError.invalidRange }
                self = .range(offset: range[0], length: range[1])
            }
        }
    }

    struct Stage: Decodable {
        let stage: Int
        let graph_bytes: Int
        let sha256: String
        let external_locations: [String]
        let recipe: [Segment]

        func reconstruct(from source: Data) throws -> Data {
            guard (1...1_000_000).contains(graph_bytes) else { throw NativePartitionError.graphMismatch }
            var graph = Data()
            graph.reserveCapacity(graph_bytes)
            for segment in recipe {
                try Task.checkCancellation()
                let bytes: Data
                switch segment {
                case .literal(let literal):
                    bytes = literal
                case .range(let offset, let length):
                    guard offset >= 0, length >= 0, offset <= source.count,
                          length <= source.count - offset else { throw NativePartitionError.invalidRange }
                    let start = source.startIndex + offset
                    bytes = source.subdata(in: start..<(start + length))
                }
                guard bytes.count <= graph_bytes - graph.count else { throw NativePartitionError.graphMismatch }
                graph.append(bytes)
            }
            guard graph.count == graph_bytes, NativePartitionRecipe.digest(graph) == sha256 else {
                throw NativePartitionError.graphMismatch
            }
            return graph
        }
    }

    static let pinnedRecipeSHA256 = "d71337317c107a4ed42e0a323606cc270ae5770296f2159b8e6a5089d9f520ce"
    static let sourceGraph = "onnx/decoder_model_merged_q4f16.onnx"
    static let sourceSHA256 = "8f159924389ced435ff445b9aaf1604d7de7756961299568f106990415bedcbb"
    static let revision = "bb072268d0912bdc5cf4f41c8c6f53a03fd68624"

    let schema: Int
    let revision: String
    let source_graph: String
    let source_sha256: String
    let original_outputs: [String]
    let stages: [Stage]

    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func pinned(_ data: Data) throws -> Self {
        guard digest(data) == pinnedRecipeSHA256 else { throw NativePartitionError.recipeMismatch }
        let recipe = try JSONDecoder().decode(Self.self, from: data)
        guard recipe.schema == 1, recipe.revision == revision, recipe.source_graph == sourceGraph,
              recipe.source_sha256 == sourceSHA256, recipe.stages.map(\.stage) == [1, 2, 3],
              recipe.original_outputs.count == 65, recipe.original_outputs.first == "logits",
              Set(recipe.original_outputs).count == 65 else { throw NativePartitionError.recipeMismatch }
        return recipe
    }
}

/// Keep this object for as long as an ORT session can reference the graphs.
/// The caller must keep the ModelStore lease for the verified model as well.
final class NativePartitionWorkspace {
    let directory: URL
    let graphs: [URL]

    private init(directory: URL, graphs: [URL]) {
        self.directory = directory
        self.graphs = graphs
    }

    deinit { try? FileManager.default.removeItem(at: directory) }

    /// Called on the sole CPU executor before loading, with no sessions holding this scratch root.
    static func recoverScratch(in parent: URL = FileManager.default.temporaryDirectory) throws -> URL {
        let files = FileManager.default
        let root = parent.appendingPathComponent("AxForgePartitionScratch", isDirectory: true)
        do {
            try files.removeItem(at: root)
        } catch let error as CocoaError where error.code == .fileNoSuchFile {
            // Fresh installation or an OS-purged temporary directory.
        }
        try files.createDirectory(at: root, withIntermediateDirectories: false,
                                  attributes: [.posixPermissions: 0o700])
        return root
    }

    static func prepare(verifiedModelDirectory: URL, recipeData: Data, scratchParent: URL) throws -> NativePartitionWorkspace {
        let recipe = try NativePartitionRecipe.pinned(recipeData)
        let sourceURL = verifiedModelDirectory.appendingPathComponent(recipe.source_graph)
        guard try regularFile(sourceURL) else { throw NativePartitionError.graphMismatch }
        let source = try Data(contentsOf: sourceURL, options: .mappedIfSafe)
        guard NativePartitionRecipe.digest(source) == recipe.source_sha256 else { throw NativePartitionError.graphMismatch }
        return try materialize(source: source, stages: recipe.stages,
                               weightsDirectory: sourceURL.deletingLastPathComponent(), scratchParent: scratchParent)
    }

    // The host fixture exercises bounded ranges, hashes and alias lifetime here.
    static func materialize(source: Data, stages: [NativePartitionRecipe.Stage], weightsDirectory: URL,
                            scratchParent: URL) throws -> NativePartitionWorkspace {
        let files = FileManager.default
        let directory = scratchParent.appendingPathComponent("axforge-partition-" + UUID().uuidString, isDirectory: true)
        try files.createDirectory(at: directory, withIntermediateDirectories: false,
                                  attributes: [.posixPermissions: 0o700])
        do {
            var links = Set<String>()
            var graphs: [URL] = []
            for stage in stages {
                try Task.checkCancellation()
                for location in stage.external_locations where !links.contains(location) {
                    guard !location.isEmpty, location != ".", location != "..",
                          !location.contains("/"), !location.contains("\\") else {
                        throw NativePartitionError.invalidExternalData
                    }
                    let sourceWeight = weightsDirectory.appendingPathComponent(location)
                    let linkedWeight = directory.appendingPathComponent(location)
                    guard try regularFile(sourceWeight) else { throw NativePartitionError.invalidExternalData }
                    try files.linkItem(at: sourceWeight, to: linkedWeight)
                    let original = try files.attributesOfItem(atPath: sourceWeight.path)
                    let alias = try files.attributesOfItem(atPath: linkedWeight.path)
                    guard try regularFile(linkedWeight), let inode = original[.systemFileNumber] as? NSNumber,
                          let device = original[.systemNumber] as? NSNumber,
                          alias[.systemFileNumber] as? NSNumber == inode,
                          alias[.systemNumber] as? NSNumber == device else { throw NativePartitionError.invalidExternalData }
                    links.insert(location)
                }
                let graph = directory.appendingPathComponent("stage-\(stage.stage).onnx")
                try stage.reconstruct(from: source).write(to: graph, options: .withoutOverwriting)
                graphs.append(graph)
            }
            return NativePartitionWorkspace(directory: directory, graphs: graphs)
        } catch {
            try? files.removeItem(at: directory)
            throw error
        }
    }

    private static func regularFile(_ url: URL) throws -> Bool {
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        return values.isRegularFile == true && values.isSymbolicLink != true
    }
}
