import Foundation

enum AgentActionsError: Error {
    case denied, mismatchedRun, incompletePage
}

actor AgentActionsReader {
    struct Run: Decodable, Sendable {
        let id: Int
        let workflow_id: Int
        let head_sha: String
        let head_branch: String?
        let event: String
        let status: String
        let conclusion: String?
        let run_attempt: Int
    }

    struct Step: Decodable, Sendable {
        let name: String
        let number: Int
        let status: String
        let conclusion: String?
    }

    struct Job: Decodable, Sendable {
        let id: Int
        let run_id: Int
        let head_sha: String
        let status: String
        let conclusion: String?
        let steps: [Step]?
    }

    struct Artifact: Decodable, Sendable {
        let id: Int
        let name: String
        let size_in_bytes: Int
        let expired: Bool
    }

    private struct Runs: Decodable { let total_count: Int; let workflow_runs: [Run] }
    private struct Jobs: Decodable { let total_count: Int; let jobs: [Job] }
    private struct Artifacts: Decodable { let total_count: Int; let artifacts: [Artifact] }

    typealias Get = @Sendable ([String], [URLQueryItem]) async throws -> Data
    private let get: Get
    private let log: (@Sendable (Int) async throws -> String)?
    private let branch: String
    private let allowedWorkflows: Set<Int>

    init(scope: AgentGitScope, allowedWorkflows: Set<Int>, token: String) throws {
        let reader = try AgentGitReader(repository: scope.repository, token: token)
        self.init(branch: scope.branch, allowedWorkflows: allowedWorkflows, log: { id in
            try await reader.jobLog(id: id)
        }) { path, query in
            try await reader.get(path, query: query)
        }
    }

    init(branch: String, allowedWorkflows: Set<Int>, log: (@Sendable (Int) async throws -> String)? = nil,
         get: @escaping Get) {
        self.get = get
        self.log = log
        self.branch = branch
        self.allowedWorkflows = allowedWorkflows
    }

    func runs(workflow: Int, revision: String) async throws -> [Run] {
        try authorize(workflow: workflow, revision: revision)
        let data = try await get(["actions", "workflows", String(workflow), "runs"], [
            URLQueryItem(name: "branch", value: branch), URLQueryItem(name: "head_sha", value: revision),
            URLQueryItem(name: "per_page", value: "100")
        ])
        let result = try JSONDecoder().decode(Runs.self, from: data)
        guard result.total_count == result.workflow_runs.count else { throw AgentActionsError.incompletePage }
        return try result.workflow_runs.map { try validate($0, workflow: workflow, revision: revision) }
    }

    func run(id: Int, workflow: Int, revision: String) async throws -> Run {
        try authorize(workflow: workflow, revision: revision)
        guard id > 0 else { throw AgentActionsError.denied }
        let data = try await get(["actions", "runs", String(id)], [])
        let result = try JSONDecoder().decode(Run.self, from: data)
        guard result.id == id else { throw AgentActionsError.mismatchedRun }
        return try validate(result, workflow: workflow, revision: revision)
    }

    func jobs(runID: Int, workflow: Int, revision: String) async throws -> [Job] {
        let run = try await run(id: runID, workflow: workflow, revision: revision)
        let data = try await get(["actions", "runs", String(run.id), "attempts", String(run.run_attempt), "jobs"], [URLQueryItem(name: "per_page", value: "100")])
        let result = try JSONDecoder().decode(Jobs.self, from: data)
        guard result.total_count == result.jobs.count else { throw AgentActionsError.incompletePage }
        guard result.jobs.allSatisfy({ $0.run_id == run.id && $0.head_sha == revision }) else {
            throw AgentActionsError.mismatchedRun
        }
        return result.jobs
    }

    func artifacts(runID: Int, workflow: Int, revision: String) async throws -> [Artifact] {
        let run = try await run(id: runID, workflow: workflow, revision: revision)
        let data = try await get(["actions", "runs", String(run.id), "artifacts"], [URLQueryItem(name: "per_page", value: "100")])
        let result = try JSONDecoder().decode(Artifacts.self, from: data)
        guard result.total_count == result.artifacts.count else { throw AgentActionsError.incompletePage }
        return result.artifacts
    }

    func failureLog(jobID: Int, runID: Int, workflow: Int, revision: String) async throws -> String {
        let jobs = try await jobs(runID: runID, workflow: workflow, revision: revision)
        guard let job = jobs.first(where: { $0.id == jobID }),
              job.status == "completed",
              ["failure", "timed_out", "cancelled", "startup_failure"].contains(job.conclusion ?? ""),
              let log else { throw AgentActionsError.denied }
        return try await log(jobID)
    }

    private func authorize(workflow: Int, revision: String) throws {
        guard workflow > 0, allowedWorkflows.contains(workflow), revision.utf8.count == 40,
              revision.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            throw AgentActionsError.denied
        }
    }

    private func validate(_ result: Run, workflow: Int, revision: String) throws -> Run {
        guard result.workflow_id == workflow, result.head_sha == revision, result.head_branch == branch else {
            throw AgentActionsError.mismatchedRun
        }
        return result
    }
}
