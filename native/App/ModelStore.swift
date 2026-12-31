import CryptoKit
import Foundation

struct ModelAsset: Decodable {
    let path: String
    let bytes: Int64
    let sha256: String
}

enum PinnedModel {
    static let revision = "bb072268d0912bdc5cf4f41c8c6f53a03fd68624"
    static let source = URL(string: "https://huggingface.co/onnx-community/Qwen3.5-4B-ONNX-OPT/resolve/")!
        .appendingPathComponent(revision, isDirectory: true)
    static let embeddings = "onnx/embed_tokens_q4f16.onnx"
    static let decoder = "onnx/decoder_model_merged_q4f16.onnx"
    private static let sharedDigest = "fc1bb145d8839272a87c71e0cb4d34832a0d7bb4de06ab4fb74fea1aa6ddf7e5"
    static let graphs = [
        ModelAsset(path: embeddings, bytes: 1_064, sha256: "0e5fe965e5575b6428b7dea82661ed09bf7abadf29450c279e46e8113745110e"),
        ModelAsset(path: embeddings + "_data", bytes: 367_513_600, sha256: sharedDigest),
        ModelAsset(path: decoder, bytes: 933_554, sha256: "8f159924389ced435ff445b9aaf1604d7de7756961299568f106990415bedcbb"),
        ModelAsset(path: decoder + "_data", bytes: 2_065_635_328, sha256: "83a2b12931978d2a3577f1f1a19e7ec42b87a760e87567dd26313fd933dcddd3"),
        ModelAsset(path: decoder + "_data_1", bytes: 367_513_600, sha256: sharedDigest)
    ]

    private struct TokenizerManifest: Decodable {
        let revision: String
        let assets: [ModelAsset]
    }

    static func assets(in bundle: Bundle = .main) throws -> [ModelAsset] {
        guard let url = bundle.url(forResource: "native-tokenizer-manifest", withExtension: "json") else {
            throw ModelStore.Failure.unavailable
        }
        let manifest = try JSONDecoder().decode(TokenizerManifest.self, from: Data(contentsOf: url))
        let required: Set<String> = [
            "tokenizer.json", "tokenizer_config.json", "config.json", "generation_config.json", "chat_template.jinja"
        ]
        let paths = Set(manifest.assets.map(\.path))
        guard manifest.revision == revision, paths == required,
              paths.count == manifest.assets.count, manifest.assets.allSatisfy({
                  (1...32 * 1024 * 1024).contains($0.bytes) &&
                      $0.sha256.utf8.count == 64 &&
                      $0.sha256.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
              }) else { throw ModelStore.Failure.corrupt(url.lastPathComponent) }
        return graphs + manifest.assets
    }

}

actor ModelStore {
    static let shared = Result { try ModelStore() }

    struct Progress: Sendable {
        let path: String
        let receivedBytes: Int64
        let totalBytes: Int64
    }

    enum Failure: LocalizedError {
        case busy, unavailable, corrupt(String), response(String), storage(Int64, Int64)

        var errorDescription: String? {
            switch self {
            case .busy: return "A model operation is already running."
            case .unavailable: return "Model files have not been prepared."
            case .corrupt(let path): return "Model integrity check failed for \(path)."
            case .response(let path): return "Invalid download response for \(path)."
            case .storage(let required, let available):
                return "Model download requires \(required) free bytes. Available: \(available)."
            }
        }
    }

    private let files = FileManager.default
    private let session: URLSession
    private let root: URL
    private let chunkBytes: Int64 = 8 * 1024 * 1024
    private var preparing = false
    private var modelLease: UUID?
    private var staging: URL { root.appendingPathComponent("staging", isDirectory: true) }
    private var published: URL { root.appendingPathComponent("graphs", isDirectory: true) }

    private init() throws {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                   appropriateFor: nil, create: true)
        root = support.appendingPathComponent("AxForgeModels", isDirectory: true)
            .appendingPathComponent(PinnedModel.revision, isDirectory: true)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.timeoutIntervalForRequest = 60
        configuration.timeoutIntervalForResource = 180
        session = URLSession(configuration: configuration)
    }

    /// Called by explicit user action. Cancellation retains completed ranges for the next attempt.
    func prepareModel(progress: @Sendable (Progress) -> Void) async throws {
        guard !preparing, modelLease == nil else { throw Failure.busy }
        preparing = true
        defer { preparing = false }

        let assets = try PinnedModel.assets()
        if try modelsExist(assets) { return }
        var directory = root
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        var resource = URLResourceValues()
        resource.isExcludedFromBackup = true
        try directory.setResourceValues(resource)

        // A damaged publication can supply intact files for repair.
        if files.fileExists(atPath: published.path) {
            guard !files.fileExists(atPath: staging.path) else { throw Failure.corrupt(published.path) }
            try files.moveItem(at: published, to: staging)
        }
        try files.createDirectory(at: staging, withIntermediateDirectories: true)

        var offsets: [String: Int64] = [:]
        let total = assets.reduce(Int64(0)) { $0 + $1.bytes }
        for asset in assets {
            let part = staging.appendingPathComponent(asset.path)
            let bytes = try size(part)
            let invalidCompleteFile = try (bytes == asset.bytes && !verify(asset, at: staging))
            if bytes > asset.bytes || invalidCompleteFile {
                try files.removeItem(at: part)
            } else {
                offsets[asset.path] = bytes
            }
        }
        var received = offsets.values.reduce(Int64(0), +)
        let remaining = total - received
        if remaining > 0 {
            let available = try root.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
                .volumeAvailableCapacityForImportantUsage ?? 0
            let required = remaining
            guard available >= required else { throw Failure.storage(required, available) }
        }
        for asset in assets {
            let part = staging.appendingPathComponent(asset.path)
            var offset = offsets[asset.path, default: 0]
            progress(.init(path: asset.path, receivedBytes: received, totalBytes: total))
            while offset < asset.bytes {
                try Task.checkCancellation()
                let length = min(chunkBytes, asset.bytes - offset)
                try await fetch(asset, rangeStart: offset, length: length, to: part)
                offset += length
                received += length
                progress(.init(path: asset.path, receivedBytes: received, totalBytes: total))
            }
            if offsets[asset.path, default: 0] != asset.bytes, !(try verify(asset, at: staging)) {
                try files.removeItem(at: part)
                throw Failure.corrupt(asset.path)
            }
        }
        try Task.checkCancellation()
        try files.moveItem(at: staging, to: published)
    }

    private func verifiedModel() throws -> URL {
        guard !preparing, modelLease == nil else { throw Failure.busy }
        guard try modelsExist(PinnedModel.assets()) else { throw Failure.unavailable }
        return published
    }

    func acquireModel() throws -> (id: UUID, directory: URL) {
        let directory = try verifiedModel()
        let id = UUID()
        modelLease = id
        return (id, directory)
    }

    func relinquishModel(_ id: UUID) {
        if modelLease == id { modelLease = nil }
    }

    func deleteModel() throws {
        guard !preparing, modelLease == nil else { throw Failure.busy }
        if files.fileExists(atPath: root.path) { try files.removeItem(at: root) }
    }

    private func modelsExist(_ assets: [ModelAsset]) throws -> Bool {
        for asset in assets {
            if try !verify(asset, at: published) { return false }
        }
        return true
    }

    private func size(_ url: URL) throws -> Int64 {
        do {
            let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard values.isRegularFile == true, values.isSymbolicLink != true,
                  let bytes = values.fileSize else { throw Failure.corrupt(url.lastPathComponent) }
            return Int64(bytes)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return 0
        }
    }

    private func verify(_ asset: ModelAsset, at directory: URL) throws -> Bool {
        let url = directory.appendingPathComponent(asset.path)
        guard try size(url) == asset.bytes else { return false }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var digest = SHA256()
        var count: Int64 = 0
        while true {
            try Task.checkCancellation()
            let read = try autoreleasepool {
                let bytes = try handle.read(upToCount: 1024 * 1024) ?? Data()
                digest.update(data: bytes)
                return bytes.count
            }
            if read == 0 { break }
            count += Int64(read)
        }
        return count == asset.bytes && digest.finalize().map { String(format: "%02x", $0) }.joined() == asset.sha256
    }

    private func fetch(_ asset: ModelAsset, rangeStart: Int64, length: Int64, to part: URL) async throws {
        let last = rangeStart + length - 1
        var request = URLRequest(url: PinnedModel.source.appendingPathComponent(asset.path))
        request.setValue("bytes=\(rangeStart)-\(last)", forHTTPHeaderField: "Range")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let (body, response) = try await session.bytes(for: request)
        defer { body.task.cancel() }
        guard let http = response as? HTTPURLResponse, http.url?.scheme == "https",
              (http.statusCode == 206 && http.value(forHTTPHeaderField: "Content-Range") == "bytes \(rangeStart)-\(last)/\(asset.bytes)"
               || http.statusCode == 200 && rangeStart == 0 && length == asset.bytes) else {
            throw Failure.response(asset.path)
        }

        try Task.checkCancellation()
        try files.createDirectory(at: part.deletingLastPathComponent(), withIntermediateDirectories: true)
        if rangeStart == 0, !files.fileExists(atPath: part.path) {
            guard files.createFile(atPath: part.path, contents: nil) else {
                throw CocoaError(.fileWriteUnknown)
            }
        }

        let output = try FileHandle(forWritingTo: part)
        defer { try? output.close() }
        guard try output.seekToEnd() == UInt64(rangeStart) else { throw Failure.corrupt(asset.path) }
        do {
            let bufferSize = 256 * 1024
            var buffer = Data()
            buffer.reserveCapacity(bufferSize)
            var received: Int64 = 0
            for try await byte in body {
                guard received < length else { throw Failure.response(asset.path) }
                buffer.append(byte)
                received += 1
                if buffer.count == bufferSize {
                    try Task.checkCancellation()
                    try output.write(contentsOf: buffer)
                    buffer.removeAll(keepingCapacity: true)
                }
            }
            try Task.checkCancellation()
            guard received == length else { throw Failure.response(asset.path) }
            if !buffer.isEmpty { try output.write(contentsOf: buffer) }
            try output.synchronize()
        } catch {
            try output.truncate(atOffset: UInt64(rangeStart))
            throw error
        }
    }
}
