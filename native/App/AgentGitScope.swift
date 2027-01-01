import Foundation

enum AgentGitScopeError: Error {
    case denied, staleRevision, invalidPath
}

struct AgentGitScope: Codable {
    let repository: String
    let branch: String
    let allowedDirectories: [String]
    var allowedFiles: [String]? = nil

    static func validPath(_ path: String) -> Bool {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        return !parts.isEmpty && parts.allSatisfy {
            !$0.isEmpty && $0 != "." && $0 != ".." && $0.lowercased() != ".git"
        } && !path.contains("\\") && !path.contains("%") &&
        !path.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) })
    }

    func validateWrite(repository: String, branch: String, defaultBranch: String,
                       expectedRevision: String, currentRevision: String,
                       paths: [String], phase: AgentPhase) throws {
        guard AgentPermission.allows(.writeBranch, role: .git, phase: phase),
              repository == self.repository, branch == self.branch,
              !branch.isEmpty, !defaultBranch.isEmpty, branch != defaultBranch,
              branch != "main", branch != "master", !paths.isEmpty else {
            throw AgentGitScopeError.denied
        }
        guard !expectedRevision.isEmpty, expectedRevision == currentRevision else {
            throw AgentGitScopeError.staleRevision
        }
        guard allowedDirectories.allSatisfy(Self.validPath),
              (allowedFiles ?? []).allSatisfy(Self.validPath),
              paths.allSatisfy({ path in
                  Self.validPath(path) &&
                  !path.lowercased().hasPrefix(".github/") &&
                  ((allowedFiles ?? []).contains(path) || allowedDirectories.contains(where: { path.hasPrefix($0 + "/") }))
              }) else { throw AgentGitScopeError.invalidPath }
    }
}
