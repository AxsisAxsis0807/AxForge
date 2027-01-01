import CryptoKit
import Foundation

enum AgentGitOperationError: Error {
    case invalidChange, duplicateOperation, unknownOperation, invalidCommit
}

struct AgentGitFileChange: Codable, Sendable {
    let path: String
    let before: Data?
    let after: Data?
}

struct AgentGitOperation: Codable, Sendable {
    struct FileIdentity: Codable, Sendable {
        let path: String
        let before: String?
        let after: String?
    }

    let id: UUID
    let taskID: UUID
    let repository: String
    let branch: String
    let expectedHEAD: String
    let changes: [FileIdentity]
    let changeIdentity: String
    let diff: [AgentGitFileChange]?
    let editIdentity: String?
    private(set) var commit: String?
    private(set) var attemptKind: AgentAttempt?
    private(set) var attemptNumber: Int?
    private(set) var workID: UUID?

    mutating func bindAttempt(_ kind: AgentAttempt, count: Int, workID: UUID? = nil) throws {
        guard attemptKind == nil, attemptNumber == nil, count > 0 else {
            throw AgentGitOperationError.invalidChange
        }
        attemptKind = kind
        attemptNumber = count
        self.workID = workID
    }

    init(id: UUID = UUID(), taskID: UUID, scope: AgentGitScope, defaultBranch: String,
         expectedHEAD: String, observedHEAD: String, phase: AgentPhase,
         changes: [AgentGitFileChange]) throws {
        guard Self.isCommit(expectedHEAD), changes.count <= 100,
              Set(changes.map(\.path)).count == changes.count,
              changes.allSatisfy({ $0.before != $0.after &&
                  ($0.before?.count ?? 0) <= 1_000_000 && ($0.after?.count ?? 0) <= 1_000_000 }) else {
            throw AgentGitOperationError.invalidChange
        }
        let size = changes.reduce(0) { $0 + ($1.before?.count ?? 0) + ($1.after?.count ?? 0) }
        guard size <= 2_000_000 else { throw AgentGitOperationError.invalidChange }
        try scope.validateWrite(repository: scope.repository, branch: scope.branch, defaultBranch: defaultBranch,
                                expectedRevision: expectedHEAD, currentRevision: observedHEAD,
                                paths: changes.map(\.path), phase: phase)
        self.id = id
        self.taskID = taskID
        repository = scope.repository
        branch = scope.branch
        self.expectedHEAD = expectedHEAD
        let identities = changes.map {
            FileIdentity(path: $0.path, before: $0.before.map(Self.digest), after: $0.after.map(Self.digest))
        }.sorted { $0.path < $1.path }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let ordered = changes.sorted { $0.path < $1.path }
        self.changes = identities
        diff = ordered
        changeIdentity = Self.digest(try encoder.encode(identities))
        editIdentity = Self.digest(try encoder.encode(ordered.map(Self.edit)))
    }

    mutating func confirm(commit: String) throws {
        guard Self.isCommit(commit), commit != expectedHEAD, self.commit == nil else {
            throw AgentGitOperationError.invalidCommit
        }
        self.commit = commit
    }

    private struct Edit: Encodable {
        let path: String
        let removed: String?
        let inserted: String?
        let leftContext: String
        let rightContext: String
    }

    // Fingerprint the changed byte span with local context. Unchanged bytes outside that
    // context do not alter the identity, and whitespace within the edit stays significant.
    private static func edit(_ change: AgentGitFileChange) -> Edit {
        guard let old = change.before, let new = change.after else {
            return Edit(path: change.path, removed: change.before.map(digest), inserted: change.after.map(digest),
                        leftContext: "", rightContext: "")
        }
        let before = Data(old)
        let after = Data(new)
        let limit = min(before.count, after.count)
        var left = 0
        while left < limit && before[left] == after[left] { left += 1 }
        var right = 0
        while right < limit - left && before[before.count - 1 - right] == after[after.count - 1 - right] {
            right += 1
        }
        let end = before.count - right
        let bounded = 32
        return Edit(path: change.path,
                    removed: digest(before.subdata(in: left..<end)),
                    inserted: digest(after.subdata(in: left..<(after.count - right))),
                    leftContext: digest(before.subdata(in: max(0, left - bounded)..<left)),
                    rightContext: digest(before.subdata(in: end..<min(before.count, end + bounded))))
    }

    private static func isCommit(_ value: String) -> Bool {
        value.utf8.count == 40 &&
        value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
