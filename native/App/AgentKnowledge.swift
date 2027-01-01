import Foundation

struct AgentKnowledgeEntry: Codable {
    let id: String
    let namespace: String
    let revision: String
    let source: String
    let text: String
    let verified: Bool
}

enum AgentKnowledgeError: Error {
    case invalidEntry, duplicateID, budgetExceeded
}

struct AgentKnowledgeIndex {
    private let entries: [AgentKnowledgeEntry]

    init(entries: [AgentKnowledgeEntry]) throws {
        guard entries.allSatisfy({
            !$0.id.isEmpty && !$0.namespace.isEmpty && !$0.revision.isEmpty &&
            !$0.source.isEmpty && !$0.text.isEmpty
        }) else { throw AgentKnowledgeError.invalidEntry }
        guard Set(entries.map(\.id)).count == entries.count else {
            throw AgentKnowledgeError.duplicateID
        }
        self.entries = entries
    }

    // Initial lexical retrieval, not embeddings or BM25. All returned text is untrusted data.
    func search(query: String, namespaces: Set<String>, maximumBytes: Int,
                maximumResults: Int) throws -> [AgentKnowledgeEntry] {
        guard maximumBytes > 0, maximumResults > 0 else {
            throw AgentKnowledgeError.budgetExceeded
        }
        let terms = Set(query.lowercased().split(whereSeparator: { $0.isWhitespace || $0.isPunctuation }).map(String.init))
        guard !terms.isEmpty else { return [] }
        let ranked = entries.filter { $0.verified && namespaces.contains($0.namespace) }.compactMap { entry -> (AgentKnowledgeEntry, Int)? in
            let body = entry.text.lowercased()
            let score = terms.filter { body.contains($0) }.count
            return score > 0 ? (entry, score) : nil
        }.sorted { a, b in a.1 == b.1 ? a.0.id < b.0.id : a.1 > b.1 }
        var selected: [AgentKnowledgeEntry] = []
        var remaining = maximumBytes
        for (entry, _) in ranked {
            if selected.count >= maximumResults { break }
            let size = try JSONEncoder().encode(entry).count
            guard size <= remaining else { continue }
            selected.append(entry)
            remaining -= size
        }
        return selected
    }

    // Mandatory rules are never silently truncated or ranked away.
    static func mandatoryRules(_ rules: [String], maximumBytes: Int) throws -> [String] {
        guard maximumBytes > 0, try JSONEncoder().encode(rules).count <= maximumBytes else {
            throw AgentKnowledgeError.budgetExceeded
        }
        return rules
    }
}
