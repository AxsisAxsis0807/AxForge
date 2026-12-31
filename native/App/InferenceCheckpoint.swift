import Foundation

struct GenerationRequest: Codable, Sendable {
    let id: UUID
    let messages: [ModelMessage]
    let maxNewTokens: Int
    let contextLimit: Int
    var includeInputIDs = false
}

struct InferenceCheckpoint: Codable, Sendable {
    enum State: String, Codable { case running, paused, stopped, finished, failed }

    let request: GenerationRequest
    var tokens: [Int64] = []
    var text = ""
    var stage = "Loading"
    var state = State.running
    var savedAt = Date()
    var error: String?
    var attempts = 0

    static let maximumRecoveryAttempts = 2

    private static var directory: URL {
        URL.applicationSupportDirectory.appendingPathComponent("AxForgeInference", isDirectory: true)
    }
    private static var checkpoint: URL { directory.appendingPathComponent("current.json") }

    private static func stopMarker(_ id: UUID) -> URL {
        directory.appendingPathComponent("stopped-" + id.uuidString)
    }

    static func read() throws -> Self? {
        do {
            var record = try JSONDecoder().decode(Self.self, from: Data(contentsOf: checkpoint))
            if FileManager.default.fileExists(atPath: stopMarker(record.request.id).path),
               record.state == .running || record.state == .paused {
                record.state = .stopped
            }
            return record
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return nil
        }
    }

    private static var writeOptions: Data.WritingOptions {
        #if os(iOS)
        [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        #else
        [.atomic]
        #endif
    }

    static func markStopped(_ id: UUID) throws {
        try Data().write(to: stopMarker(id), options: writeOptions)
    }

    mutating func save() throws {
        var folder = Self.directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                                              ofItemAtPath: folder.path)
        #endif
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        savedAt = Date()
        try JSONEncoder().encode(self).write(to: Self.checkpoint,
                                              options: Self.writeOptions)
    }
}
