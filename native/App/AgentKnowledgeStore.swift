import Foundation

actor AgentKnowledgeStore {
    private let file: URL
    init(file: URL) { self.file = file }

    func load() throws -> [AgentKnowledgeEntry] {
        guard FileManager.default.fileExists(atPath: file.path) else { return [] }
        let entries = try JSONDecoder().decode([AgentKnowledgeEntry].self, from: Data(contentsOf: file))
        _ = try AgentKnowledgeIndex(entries: entries)
        return entries
    }

    // Called only by trusted host after independent verification, never directly by model output.
    func remember(_ entry: AgentKnowledgeEntry, verifiedTask: AgentTaskState,
                  evidenceRequirement: String) throws {
        guard entry.verified, verifiedTask.phase == .completed,
              verifiedTask.evidence[evidenceRequirement] == entry.source,
              !entry.source.isEmpty else { throw AgentKnowledgeError.invalidEntry }
        var entries = try load()
        guard !entries.contains(where: { $0.id == entry.id }) else {
            throw AgentKnowledgeError.duplicateID
        }
        entries.append(entry)
        _ = try AgentKnowledgeIndex(entries: entries)
        let data = try JSONEncoder().encode(entries)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: file, options: .atomic)
    }

    func index() throws -> AgentKnowledgeIndex {
        try AgentKnowledgeIndex(entries: load())
    }
}
