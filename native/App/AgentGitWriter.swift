import Foundation

protocol AgentGitWritingRemote: Sendable {
    func target() async throws -> AgentGitTarget
    func file(path: String, revision: String) async throws -> Data?
    func create(_ operation: AgentGitOperation) async throws -> String
    func commits() async throws -> [AgentGitRemoteCommit]
}

struct AgentGitTarget: Sendable {
    let repository: String
    let defaultBranch: String
    let head: String
    let canWrite: Bool
}

struct AgentGitRemoteCommit: Sendable {
    let oid: String
    let message: String
    let parents: [String]
    let changedFiles: Int?
}

enum AgentGitWriteError: Error {
    case targetMismatch, baseMismatch, unresolved
}

struct AgentCoderSourceFile: Codable, Sendable {
    let path: String
    let beforeSHA256: String?
    let text: String?
}

struct AgentGitWriter: Sendable {
    let scope: AgentGitScope
    let remote: any AgentGitWritingRemote

    func currentHEAD() async throws -> String {
        let target = try await remote.target()
        guard target.repository == scope.repository else { throw AgentGitWriteError.targetMismatch }
        return target.head
    }

    func prepare(taskID: UUID, expectedHEAD: String, changes: [AgentGitFileChange]) async throws -> AgentGitOperation {
        let target = try await remote.target()
        guard target.repository == scope.repository, target.canWrite else { throw AgentGitWriteError.targetMismatch }
        let operation = try AgentGitOperation(taskID: taskID, scope: scope, defaultBranch: target.defaultBranch,
                                               expectedHEAD: expectedHEAD, observedHEAD: target.head,
                                               phase: .implementing, changes: changes)
        try await verify(operation, revision: expectedHEAD, before: true)
        return operation
    }

    func coderSources(paths: [String], expectedHEAD: String) async throws -> [AgentCoderSourceFile] {
        guard !paths.isEmpty, paths.count <= 64, Set(paths).count == paths.count else {
            throw AgentGitOperationError.invalidChange
        }
        let target = try await remote.target()
        guard target.repository == scope.repository else { throw AgentGitWriteError.targetMismatch }
        try scope.validateWrite(repository: target.repository, branch: scope.branch, defaultBranch: target.defaultBranch,
                                expectedRevision: expectedHEAD, currentRevision: target.head,
                                paths: paths, phase: .implementing)
        var result: [AgentCoderSourceFile] = []
        var bytes = 0
        for path in paths {
            try Task.checkCancellation()
            guard let data = try await remote.file(path: path, revision: expectedHEAD) else {
                result.append(AgentCoderSourceFile(path: path, beforeSHA256: nil, text: nil))
                continue
            }
            guard data.count <= 1_000_000 - bytes, let content = String(data: data, encoding: .utf8) else {
                throw AgentGitOperationError.invalidChange
            }
            bytes += data.count
            result.append(AgentCoderSourceFile(path: path, beforeSHA256: AgentGitOperation.digest(data), text: content))
        }
        return result
    }

    func prepareProposedEdits(taskID: UUID, expectedHEAD: String,
                              edits: [AgentProposedEdit]) async throws -> AgentGitOperation {
        guard (1...100).contains(edits.count), edits.allSatisfy(\.valid),
              Set(edits.map(\.path)).count == edits.count else { throw AgentGitOperationError.invalidChange }
        let size = edits.reduce(0) { $0 + ($1.replacement?.utf8.count ?? 0) }
        guard size <= 2_000_000 else { throw AgentGitOperationError.invalidChange }
        let target = try await remote.target()
        guard target.repository == scope.repository, target.canWrite else { throw AgentGitWriteError.targetMismatch }
        try scope.validateWrite(repository: target.repository, branch: scope.branch, defaultBranch: target.defaultBranch,
                                expectedRevision: expectedHEAD, currentRevision: target.head,
                                paths: edits.map(\.path), phase: .implementing)
        var changes: [AgentGitFileChange] = []
        for edit in edits {
            try Task.checkCancellation()
            let before = try await remote.file(path: edit.path, revision: expectedHEAD)
            guard before.map(AgentGitOperation.digest) == edit.beforeSHA256 else { throw AgentGitWriteError.baseMismatch }
            changes.append(AgentGitFileChange(path: edit.path, before: before,
                                              after: edit.replacement.map { Data($0.utf8) }))
        }
        return try AgentGitOperation(taskID: taskID, scope: scope, defaultBranch: target.defaultBranch,
                                     expectedHEAD: expectedHEAD, observedHEAD: target.head,
                                     phase: .implementing, changes: changes)
    }

    // The coordinator calls this only after the operation has been reserved durably.
    func send(_ operation: AgentGitOperation) async throws -> String {
        try Task.checkCancellation()
        let oid = try await remote.create(operation)
        let verified = try await reconcile(operation)
        guard oid == verified else { throw AgentGitWriteError.unresolved }
        return verified
    }

    func reconcile(_ operation: AgentGitOperation) async throws -> String {
        guard operation.repository == scope.repository, operation.branch == scope.branch else {
            throw AgentGitWriteError.targetMismatch
        }
        _ = try await currentHEAD()
        let matches = try await remote.commits().filter {
            $0.message == operation.marker && $0.parents == [operation.expectedHEAD] &&
            $0.changedFiles == operation.changes.count
        }
        guard matches.count == 1, let match = matches.first else { throw AgentGitWriteError.unresolved }
        try await verify(operation, revision: operation.expectedHEAD, before: true)
        try await verify(operation, revision: match.oid, before: false)
        return match.oid
    }

    private func verify(_ operation: AgentGitOperation, revision: String, before: Bool) async throws {
        for change in operation.changes {
            try Task.checkCancellation()
            let data = try await remote.file(path: change.path, revision: revision)
            let expected = before ? change.before : change.after
            guard data.map(AgentGitOperation.digest) == expected else { throw AgentGitWriteError.baseMismatch }
        }
    }
}

extension AgentGitOperation {
    var marker: String { "AxForge operation \(id.uuidString) \(changeIdentity)" }
}

// Constructed by the host with the token loaded from Keychain and a user-approved scope.
actor AgentGitHubWriteRemote: AgentGitWritingRemote {
    private let scope: AgentGitScope
    private let reader: AgentGitReader
    private let owner: String
    private let name: String

    init(scope: AgentGitScope, token: String,
         transport: (@Sendable (URLRequest) async throws -> Data)? = nil) throws {
        let reader = try AgentGitReader(repository: scope.repository, token: token, transport: transport)
        let parts = scope.repository.split(separator: "/")
        self.reader = reader
        self.scope = scope
        owner = String(parts[0])
        name = String(parts[1])
    }

    private var repositoryVariables: [String: Any] {
        ["owner": owner, "name": name, "ref": "refs/heads/" + scope.branch]
    }

    private struct TargetResult: Decodable {
        struct Repository: Decodable {
            struct Ref: Decodable {
                struct Target: Decodable { let oid: String }
                let target: Target?
            }
            struct Branch: Decodable { let name: String }
            let nameWithOwner: String
            let viewerPermission: String?
            let defaultBranchRef: Branch?
            let ref: Ref?
        }
        let repository: Repository?
    }

    func target() async throws -> AgentGitTarget {
        let result = try await reader.graphQL("""
            query($owner:String!, $name:String!, $ref:String!) {
              repository(owner:$owner,name:$name) {
                nameWithOwner viewerPermission defaultBranchRef { name }
                ref(qualifiedName:$ref) { target { oid } }
              }
            }
            """, variables: repositoryVariables, as: TargetResult.self)
        guard let repo = result.repository, let head = repo.ref?.target?.oid,
              let defaultBranch = repo.defaultBranchRef?.name else { throw AgentGitWriteError.targetMismatch }
        return AgentGitTarget(repository: repo.nameWithOwner, defaultBranch: defaultBranch, head: head,
                              canWrite: ["WRITE", "MAINTAIN", "ADMIN"].contains(repo.viewerPermission ?? ""))
    }

    private struct TreeResult: Decodable {
        struct Repository: Decodable {
            struct Tree: Decodable {
                struct Entry: Decodable { let name: String; let mode: Int; let type: String }
                let entries: [Entry]?
            }
            let object: Tree?
        }
        let repository: Repository?
    }

    func file(path: String, revision: String) async throws -> Data? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard let file = parts.last, !file.isEmpty else { throw AgentGitWriteError.baseMismatch }
        // Verify each parent component so symlinks, submodules and special file modes are rejected.
        var directory = ""
        for (index, component) in parts.enumerated() {
            let result = try await reader.graphQL("""
                query($owner:String!, $name:String!, $expression:String!) {
                  repository(owner:$owner,name:$name) {
                    object(expression:$expression) { ... on Tree { entries { name mode type } } }
                  }
                }
                """, variables: ["owner": owner, "name": name, "expression": revision + ":" + directory],
                as: TreeResult.self)
            guard let entries = result.repository?.object?.entries else { throw AgentGitWriteError.baseMismatch }
            guard let entry = entries.first(where: { $0.name.utf8.elementsEqual(component.utf8) }) else { return nil }
            if index == parts.count - 1 {
                guard entry.type == "blob", entry.mode == 0o100644 else { throw AgentGitWriteError.baseMismatch }
                return try await reader.read(path: path, revision: revision)
            }
            guard entry.type == "tree", entry.mode == 0o040000 else { throw AgentGitWriteError.baseMismatch }
            directory += directory.isEmpty ? String(component) : "/" + component
        }
        throw AgentGitWriteError.baseMismatch
    }

    private struct CreateResult: Decodable {
        struct Mutation: Decodable {
            struct Commit: Decodable { let oid: String }
            let commit: Commit?
        }
        let createCommitOnBranch: Mutation?
    }

    func create(_ operation: AgentGitOperation) async throws -> String {
        guard operation.repository == scope.repository, operation.branch == scope.branch,
              let diff = operation.diff else { throw AgentGitWriteError.targetMismatch }
        let target = try await target()
        guard target.repository == operation.repository, target.canWrite else { throw AgentGitWriteError.targetMismatch }
        try scope.validateWrite(repository: operation.repository, branch: operation.branch, defaultBranch: target.defaultBranch,
                                expectedRevision: operation.expectedHEAD, currentRevision: target.head,
                                paths: diff.map(\.path), phase: .implementing)
        let additions = diff.compactMap { change in
            change.after.map { ["path": change.path, "contents": $0.base64EncodedString()] }
        }
        let deletions = diff.filter { $0.after == nil }.map { ["path": $0.path] }
        let input: [String: Any] = [
            "branch": ["repositoryNameWithOwner": operation.repository, "branchName": operation.branch],
            "expectedHeadOid": operation.expectedHEAD,
            "message": ["headline": operation.marker],
            "fileChanges": ["additions": additions, "deletions": deletions]
        ]
        try Task.checkCancellation()
        let result = try await reader.graphQL("""
            mutation($input:CreateCommitOnBranchInput!) {
              createCommitOnBranch(input:$input) { commit { oid } }
            }
            """, variables: ["input": input], as: CreateResult.self)
        guard let oid = result.createCommitOnBranch?.commit?.oid else { throw AgentGitWriteError.unresolved }
        return oid
    }

    private struct HistoryResult: Decodable {
        struct Repository: Decodable {
            struct Ref: Decodable {
                struct Target: Decodable {
                    struct History: Decodable {
                        struct Commit: Decodable {
                            struct Parents: Decodable {
                                struct Parent: Decodable { let oid: String }
                                let totalCount: Int
                                let nodes: [Parent]
                            }
                            let oid: String
                            let message: String
                            let changedFilesIfAvailable: Int?
                            let parents: Parents
                        }
                        let nodes: [Commit]
                    }
                    let history: History?
                }
                let target: Target?
            }
            let ref: Ref?
        }
        let repository: Repository?
    }

    func commits() async throws -> [AgentGitRemoteCommit] {
        let result = try await reader.graphQL("""
            query($owner:String!, $name:String!, $ref:String!) {
              repository(owner:$owner,name:$name) {
                ref(qualifiedName:$ref) { target { ... on Commit {
                  history(first:50) { nodes {
                    oid message changedFilesIfAvailable parents(first:2) { totalCount nodes { oid } }
                  } }
                } } }
              }
            }
            """, variables: repositoryVariables, as: HistoryResult.self)
        guard let commits = result.repository?.ref?.target?.history?.nodes else {
            throw AgentGitWriteError.unresolved
        }
        return commits.filter { $0.parents.totalCount == 1 }.map {
            AgentGitRemoteCommit(oid: $0.oid, message: $0.message.trimmingCharacters(in: .newlines),
                                 parents: $0.parents.nodes.map(\.oid), changedFiles: $0.changedFilesIfAvailable)
        }
    }
}
