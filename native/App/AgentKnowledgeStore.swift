import Foundation

actor AgentKnowledgeStore {
    static let application = AgentKnowledgeStore(file: URL.applicationSupportDirectory
        .appendingPathComponent("AxForge", isDirectory: true)
        .appendingPathComponent("knowledge.json"))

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
              verifiedTask.evidenceRevision == entry.revision,
              verifiedTask.evidence[evidenceRequirement] == entry.source,
              !entry.source.isEmpty else { throw AgentKnowledgeError.invalidEntry }
        var entries = try load()
        guard !entries.contains(where: {
            ($0.id == entry.id && $0.verified) ||
            ($0.verified && $0.namespace == entry.namespace && $0.metadata?.project == entry.metadata?.project &&
             $0.revision == entry.revision && $0.text == entry.text)
        }) else { throw AgentKnowledgeError.duplicateID }
        // A verified host result may promote its matching imported hypothesis.
        if let index = entries.firstIndex(where: { $0.id == entry.id }) {
            let old = entries[index]
            guard old.namespace == entry.namespace, old.metadata?.project == entry.metadata?.project,
                  old.text == entry.text, old.revision == entry.revision else { throw AgentKnowledgeError.duplicateID }
            entries[index] = entry
        } else {
            entries.append(entry)
        }
        try save(entries)
    }

    func exportArchive() throws -> Data {
        try JSONEncoder().encode(AgentKnowledgeArchive(version: 1, entries: load()))
    }

    func importArchive(_ data: Data) throws {
        guard data.count <= 2_000_000 else { throw AgentKnowledgeError.budgetExceeded }
        let archive = try JSONDecoder().decode(AgentKnowledgeArchive.self, from: data)
        guard archive.version == 1 else { throw AgentKnowledgeError.invalidEntry }
        var entries = try load()
        for item in archive.entries {
            // File imports cannot assert completed verification or become mandatory rules.
            let hypothesis = AgentKnowledgeEntry(id: item.id, namespace: item.namespace,
                                                 revision: item.revision, source: item.source,
                                                 text: item.text, verified: false, metadata: item.metadata)
            entries.append(hypothesis)
        }
        try save(entries)
    }

    func disable(id: String, at date: Date = Date()) throws {
        var entries = try load()
        guard let index = entries.firstIndex(where: { $0.id == id }) else { throw AgentKnowledgeError.invalidEntry }
        var metadata = entries[index].metadata ?? AgentKnowledgeMetadata()
        metadata.active = false
        metadata.updated = date
        entries[index].metadata = metadata
        try save(entries)
    }

    private func save(_ entries: [AgentKnowledgeEntry]) throws {
        _ = try AgentKnowledgeIndex(entries: entries)
        let data = try JSONEncoder().encode(entries)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try AgentCheckpointFile.replace(data, at: file)
    }

    func index() throws -> AgentKnowledgeIndex {
        try AgentKnowledgeIndex(entries: load())
    }
}
