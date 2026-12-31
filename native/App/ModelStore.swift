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
    private let root: URL
    private var preparing = false
    private var modelLease: UUID?
    private var staging: URL { root.appendingPathComponent("staging", isDirectory: true) }
    private var published: URL { root.appendingPathComponent("graphs", isDirectory: true) }

    private init() throws {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                   appropriateFor: nil, create: true)
        root = support.appendingPathComponent("AxForgeModels", isDirectory: true)
            .appendingPathComponent(PinnedModel.revision, isDirectory: true)
    }

    private var intent: URL { root.appendingPathComponent("background-download") }

    func resumeDownload() async {
        guard files.fileExists(atPath: intent.path) else {
            if !preparing {
                let tasks = await BackgroundModelTransfer.shared.session.allTasks
                if !preparing && !files.fileExists(atPath: intent.path) {
                    for task in tasks { task.cancel() }
                    BackgroundModelTransfer.shared.settled()
                }
            }
            return
        }
        try? await prepareModel { _ in }
    }

    /// Called by explicit user action. Cancellation retains completed ranges for the next attempt.
    func prepareModel(progress: @Sendable (Progress) -> Void) async throws {
        guard !preparing, modelLease == nil else { throw Failure.busy }
        preparing = true
        defer {
            preparing = false
            BackgroundModelTransfer.shared.settled()
        }

        let assets = try PinnedModel.assets()
        if try modelsExist(assets) {
            try? files.removeItem(at: intent)
            return
        }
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

        try Data().write(to: intent, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        do {
            try await download(assets, progress: progress)
        } catch {
            // A process kill leaves the intent in place. A handled exit requires explicit retry.
            try? files.removeItem(at: intent)
            throw error
        }
        try? files.removeItem(at: intent)
    }

    private func download(_ assets: [ModelAsset], progress: @Sendable (Progress) -> Void) async throws {
        try repairInterruptedAppend()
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
            // A partial legacy file coexists with the remainder until append finishes.
            let appendReserve = assets.map { asset -> Int64 in
                let offset = offsets[asset.path, default: 0]
                let range = BackgroundModelTransfer.Range(path: asset.path, start: offset,
                                                         length: asset.bytes - offset, total: asset.bytes)
                let onDisk = (try? size(BackgroundModelTransfer.shared.incoming(range))) ?? 0
                return offset > 0 && offset < asset.bytes ? max(0, asset.bytes - offset - onDisk) : 0
            }.max() ?? 0
            let alreadyDownloaded = assets.reduce(Int64(0)) { sum, asset in
                let offset = offsets[asset.path, default: 0]
                guard offset < asset.bytes else { return sum }
                let range = BackgroundModelTransfer.Range(path: asset.path, start: offset,
                                                         length: asset.bytes - offset, total: asset.bytes)
                return sum + ((try? size(BackgroundModelTransfer.shared.incoming(range))) ?? 0)
            }
            let required = remaining - alreadyDownloaded + appendReserve
            guard available >= required else { throw Failure.storage(required, available) }
        }
        for asset in assets {
            let part = staging.appendingPathComponent(asset.path)
            var offset = offsets[asset.path, default: 0]
            progress(.init(path: asset.path, receivedBytes: received, totalBytes: total))
            while offset < asset.bytes {
                try Task.checkCancellation()
                let length = asset.bytes - offset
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

    private var appendJournal: URL { root.appendingPathComponent("range-append.json") }

    private func repairInterruptedAppend() throws {
        guard files.fileExists(atPath: appendJournal.path) else { return }
        let range = try JSONDecoder().decode(BackgroundModelTransfer.Range.self, from: Data(contentsOf: appendJournal))
        guard try PinnedModel.assets().contains(where: { $0.path == range.path && $0.bytes == range.total }),
              range.start > 0, range.start < range.total, range.length == range.total - range.start else {
            throw Failure.corrupt(appendJournal.lastPathComponent)
        }
        let incoming = BackgroundModelTransfer.shared.incoming(range)
        if files.fileExists(atPath: incoming.path) {
            let part = staging.appendingPathComponent(range.path)
            guard try size(part) >= range.start else { throw Failure.corrupt(range.path) }
            let output = try FileHandle(forWritingTo: part)
            defer { try? output.close() }
            try output.truncate(atOffset: UInt64(range.start))
            try output.synchronize()
        }
        try files.removeItem(at: appendJournal)
    }

    private func fetch(_ asset: ModelAsset, rangeStart: Int64, length: Int64, to part: URL) async throws {
        let range = BackgroundModelTransfer.Range(path: asset.path, start: rangeStart,
                                                  length: length, total: asset.bytes)
        let incoming = try await BackgroundModelTransfer.shared.fetch(range)
        try Task.checkCancellation()
        guard try size(incoming) == length else {
            try? files.removeItem(at: incoming)
            throw Failure.response(asset.path)
        }
        try files.createDirectory(at: part.deletingLastPathComponent(), withIntermediateDirectories: true)
        if rangeStart == 0 {
            if files.fileExists(atPath: part.path) { try files.removeItem(at: part) }
            try files.moveItem(at: incoming, to: part)
            return
        }
        let input = try FileHandle(forReadingFrom: incoming)
        defer { try? input.close() }
        let output = try FileHandle(forWritingTo: part)
        defer { try? output.close() }
        guard try output.seekToEnd() == UInt64(rangeStart) else { throw Failure.corrupt(asset.path) }
        try JSONEncoder().encode(range).write(to: appendJournal,
                                               options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        do {
            while let block = try input.read(upToCount: 256 * 1024), !block.isEmpty {
                try Task.checkCancellation()
                try output.write(contentsOf: block)
            }
            try output.synchronize()
        } catch {
            try output.truncate(atOffset: UInt64(rangeStart))
            throw error
        }
        try files.removeItem(at: incoming)
        try files.removeItem(at: appendJournal)
    }
}
