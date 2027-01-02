import Foundation

struct AgentKnowledgeMetadata: Codable {
    var project: String?
    var projectID: UUID?
    var title: String?
    var tags: [String] = []
    var technologies: [String] = []
    var requirementIDs: [String]?
    var files: [String] = []
    var roles: [AgentRole] = []
    var evidence: [String] = []
    var verifiedCommit: String?
    var created: Date?
    var updated: Date?
    var version: Int = 1
    var active: Bool = true
    var relatedIDs: [String] = []
}

struct AgentKnowledgeArchive: Codable {
    let version: Int
    let entries: [AgentKnowledgeEntry]
}

struct AgentKnowledgeEntry: Codable {
    let id: String
    let namespace: String
    let revision: String
    let source: String
    let text: String
    let verified: Bool
    var metadata: AgentKnowledgeMetadata? = nil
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
                maximumResults: Int, project: String? = nil, role: AgentRole? = nil,
                requirementIDs: Set<String> = [], projectID: UUID? = nil) throws -> [AgentKnowledgeEntry] {
        guard maximumBytes > 0, maximumResults > 0 else {
            throw AgentKnowledgeError.budgetExceeded
        }
        let tokens = Self.tokens(query)
        guard !tokens.isEmpty else { return [] }
        let ranked = entries.filter { entry in
            guard entry.verified, namespaces.contains(entry.namespace), entry.metadata?.active != false else { return false }
            if entry.namespace == "Project", project == nil || entry.metadata?.project != project { return false }
            if let entryProject = entry.metadata?.project, entryProject != project { return false }
            let entryProjectID = entry.metadata?.projectID
            if entry.namespace == "Project" || entryProjectID != nil {
                guard entryProjectID == projectID else { return false }
            }
            if let roles = entry.metadata?.roles, !roles.isEmpty {
                guard let role, roles.contains(role) else { return false }
            }
            if !requirementIDs.isEmpty, requirementIDs.isDisjoint(with: entry.metadata?.requirementIDs ?? []) {
                return false
            }
            return true
        }.compactMap { entry -> (AgentKnowledgeEntry, Int)? in
            var fields = [entry.text, entry.metadata?.title ?? ""]
            if let metadata = entry.metadata {
                fields.append(contentsOf: metadata.tags)
                fields.append(contentsOf: metadata.technologies)
                fields.append(contentsOf: metadata.files)
                fields.append(contentsOf: metadata.requirementIDs ?? [])
            }
            let body = Self.normalize(fields.joined(separator: " "))
            let score = tokens.reduce(0) { $0 + (body.contains($1) ? $1.count : 0) }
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

    private static func normalize(_ value: String) -> String {
        value.folding(options: [.caseInsensitive, .widthInsensitive], locale: Locale(identifier: "ja"))
            .precomposedStringWithCanonicalMapping
    }

    private static func tokens(_ query: String) -> Set<String> {
        let words = normalize(query).split(whereSeparator: { $0.isWhitespace || $0.isPunctuation })
        var tokens = Set(words.map(String.init))
        for word in words where word.unicodeScalars.contains(where: {
            (0x3040...0x30ff).contains($0.value) || (0x3400...0x9fff).contains($0.value)
        }) {
            for pair in zip(word, word.dropFirst()) { tokens.insert(String([pair.0, pair.1])) }
        }
        return tokens
    }

    // Mandatory rules are never silently truncated or ranked away.
    static func mandatoryRules(_ rules: [String], maximumBytes: Int) throws -> [String] {
        guard maximumBytes > 0, try JSONEncoder().encode(rules).count <= maximumBytes else {
            throw AgentKnowledgeError.budgetExceeded
        }
        return rules
    }
}

struct AgentRoleKnowledgeContext: Codable, Sendable {
    struct Reference: Codable, Sendable {
        let id: String
        let revision: String
        let text: String
        var verifiedCommit: String? = nil
        var evidence: [String]? = nil
    }

    let mandatory: [AgentInstruction.Requirement]
    let optional: [Reference]

    static func mandatoryContext(from instruction: AgentInstruction?, required: Set<String>) throws -> [AgentInstruction.Requirement] {
        guard let instruction else { throw AgentKnowledgeError.invalidEntry }
        try instruction.validate(expectedMandatory: required)
        let rules = instruction.requirements.filter(\.mandatory)
        guard Set(rules.map(\.id)) == required else { throw AgentKnowledgeError.invalidEntry }
        return rules
    }

    static func optionalContext(index: AgentKnowledgeIndex, query: String, project: String,
                                role: AgentRole, projectID: UUID? = nil) throws -> [Reference] {
        // Mandatory specification is sourced separately from the task checkpoint.
        let namespaces: Set<String>
        switch role {
        case .planner, .guardian: namespaces = ["Common", "AxForge", "Project", "Patterns"]
        case .coder, .reviewer, .tester: namespaces = ["Common", "AxForge", "Project", "Patterns", "Debugging"]
        case .debugger: namespaces = ["AxForge", "Project", "Debugging"]
        case .git, .memory: return []
        }
        return try index.search(query: query, namespaces: namespaces, maximumBytes: 4_096,
                                maximumResults: 4, project: project, role: role, projectID: projectID)
            .filter { !containsCredentialMarker($0.text) && !containsCredentialMarker($0.id) }
            .map { entry in
                let commit = entry.metadata?.verifiedCommit.flatMap { value in
                    value.range(of: "^[0-9a-f]{40}$", options: .regularExpression) == nil ? nil : value
                }
                let evidence = (entry.metadata?.evidence ?? []).filter {
                    $0.range(of: "^actions/run/[0-9]+/attempt/[0-9]+/job/[0-9]+/step/[0-9]+$", options: .regularExpression) != nil
                }
                return Reference(id: entry.id, revision: entry.revision, text: entry.text,
                                 verifiedCommit: commit, evidence: evidence.isEmpty ? nil : evidence)
            }
    }

    static func containsCredentialMarker(_ text: String) -> Bool {
        let lower = text.lowercased()
        return ["github_pat_", "ghp_", "gho_", "ghs_", "ghu_", "ghr_", "authorization:", "bearer ", "private key-----"]
            .contains { lower.contains($0) }
    }
}

enum AgentTokenBudget {
    static func select(preferred: [Int64], contextLimit: Int, maximumNewTokens: Int,
                       fallback: () throws -> [Int64]?) throws -> [Int64] {
        guard maximumNewTokens > 0, maximumNewTokens <= contextLimit else {
            throw AgentKnowledgeError.budgetExceeded
        }
        // Same context bound as the fixed inference worker.
        let capacity = contextLimit - maximumNewTokens + 1
        if !preferred.isEmpty, preferred.count <= capacity { return preferred }
        guard let requiredOnly = try fallback(), !requiredOnly.isEmpty, requiredOnly.count <= capacity else {
            throw AgentKnowledgeError.budgetExceeded
        }
        return requiredOnly
    }
}
