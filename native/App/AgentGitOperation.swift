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
    private(set) var commit: String?
    private(set) var attemptKind: AgentAttempt?
    private(set) var attemptNumber: Int?

    mutating func bindAttempt(_ kind: AgentAttempt, count: Int) throws {
        guard attemptKind == nil, attemptNumber == nil, count > 0 else {
            throw AgentGitOperationError.invalidChange
        }
        attemptKind = kind
        attemptNumber = count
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
        self.changes = identities
        diff = changes.sorted { $0.path < $1.path }
        changeIdentity = Self.digest(try encoder.encode(identities))
    }

    mutating func confirm(commit: String) throws {
        guard Self.isCommit(commit), commit != expectedHEAD, self.commit == nil else {
            throw AgentGitOperationError.invalidCommit
        }
        self.commit = commit
    }

    private static func isCommit(_ value: String) -> Bool {
        value.utf8.count == 40 &&
        value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
