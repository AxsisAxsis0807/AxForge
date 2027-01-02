@main
struct WriteScopeHeadGuard {
    static func main() throws {
        let scope = AgentGitScope(repository: "owner/repo", branch: "native/phase1",
                                  allowedDirectories: [], allowedFiles: ["native/App/AgentGitScope.swift"])
        let revision = String(repeating: "a", count: 40)
        let path = "native/App/AgentGitScope.swift"
        try scope.validateWrite(repository: scope.repository, branch: scope.branch, defaultBranch: "main",
                                expectedRevision: revision, currentRevision: revision,
                                paths: [path], phase: .implementing)
        do {
            try scope.validateWrite(repository: scope.repository, branch: scope.branch, defaultBranch: "main",
                                    expectedRevision: revision, currentRevision: String(repeating: "b", count: 40),
                                    paths: [path], phase: .implementing)
            fatalError("Accepted a stale branch revision")
        } catch AgentGitScopeError.staleRevision {}
        do {
            try scope.validateWrite(repository: scope.repository, branch: scope.branch, defaultBranch: "main",
                                    expectedRevision: revision, currentRevision: revision,
                                    paths: ["native/App/Unapproved.swift"], phase: .implementing)
            fatalError("Accepted a path outside approval")
        } catch AgentGitScopeError.invalidPath {}
        print("write-scope-head-guard")
    }
}
