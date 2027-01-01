import Foundation

enum AgentActionsError: Error {
    case denied, mismatchedRun, incompletePage
}

actor AgentActionsReader {
    struct Run: Codable, Sendable {
        let id: Int
        let workflow_id: Int
        let head_sha: String
        let head_branch: String?
        let event: String
        let status: String
        let conclusion: String?
        let run_attempt: Int
        let run_started_at: String?
        let updated_at: String?
    }

    struct Step: Codable, Sendable {
        let name: String
        let number: Int
        let status: String
        let conclusion: String?
    }

    struct Job: Codable, Sendable {
        let id: Int
        let run_id: Int
        let name: String
        let head_sha: String
        let status: String
        let conclusion: String?
        let steps: [Step]?
    }

    struct Artifact: Codable, Sendable {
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
    private let repository: String
    private let allowedWorkflows: Set<Int>
    private let retryWorkflows: Set<Int>
    private let rerun: (@Sendable (Int) async throws -> Void)?

    init(scope: AgentGitScope, allowedWorkflows: Set<Int>, retryWorkflows: Set<Int> = [], token: String) throws {
        let reader = try AgentGitReader(repository: scope.repository, token: token)
        self.init(repository: scope.repository, branch: scope.branch, allowedWorkflows: allowedWorkflows,
                  retryWorkflows: retryWorkflows, rerun: { id in try await reader.rerunActions(id: id) },
                  log: { id in try await reader.jobLog(id: id) }) { path, query in
            try await reader.get(path, query: query)
        }
    }

    init(repository: String = "owner/repository", branch: String, allowedWorkflows: Set<Int>,
         retryWorkflows: Set<Int> = [], rerun: (@Sendable (Int) async throws -> Void)? = nil,
         log: (@Sendable (Int) async throws -> String)? = nil, get: @escaping Get) {
        self.get = get
        self.log = log
        self.branch = branch
        self.repository = repository
        self.allowedWorkflows = allowedWorkflows
        self.retryWorkflows = retryWorkflows
        self.rerun = rerun
    }

    func authorizeRetry(_ observation: AgentActionsObservation) async throws {
        guard observation.repository == repository, observation.branch == branch,
              retryWorkflows.contains(observation.workflow), rerun != nil,
              let last = observation.run else { throw AgentActionsError.denied }
        let current = try await run(id: last.id, workflow: observation.workflow, revision: observation.revision)
        guard current.run_attempt == last.run_attempt, current.status == "completed",
              current.conclusion == "startup_failure" else { throw AgentActionsError.denied }
    }

    func sendRetry(_ observation: AgentActionsObservation) async throws {
        try await authorizeRetry(observation)
        guard let id = observation.run?.id, let rerun else { throw AgentActionsError.denied }
        try Task.checkCancellation()
        try await rerun(id)
    }

    func observe(_ observation: AgentActionsObservation) async throws -> AgentActionsObservation {
        guard observation.repository == repository, observation.branch == branch else {
            throw AgentActionsError.denied
        }
        var updated = observation
        let selected: Run
        if let id = observation.run?.id {
            selected = try await run(id: id, workflow: observation.workflow, revision: observation.revision)
        } else {
            let candidates = try await runs(workflow: observation.workflow, revision: observation.revision)
                .filter { $0.event == "push" }
            guard !candidates.isEmpty else { return updated }
            guard candidates.count == 1, let first = candidates.first else {
                throw AgentActionsError.mismatchedRun
            }
            selected = first
        }
        updated.run = selected
        if selected.run_attempt != observation.run?.run_attempt {
            updated.jobs = nil
            updated.artifacts = nil
        }
        return updated
    }

    func collect(_ observation: AgentActionsObservation) async throws -> AgentActionsObservation {
        guard observation.repository == repository, observation.branch == branch,
              let selected = observation.run, selected.status == "completed" else {
            throw AgentActionsError.denied
        }
        var updated = observation
        updated.jobs = try await jobs(for: selected, revision: observation.revision)
        updated.artifacts = try await artifacts(runID: selected.id, workflow: observation.workflow,
                                                revision: observation.revision)
        let final = try await run(id: selected.id, workflow: observation.workflow, revision: observation.revision)
        guard final.run_attempt == selected.run_attempt, final.status == "completed" else {
            throw AgentActionsError.mismatchedRun
        }
        return updated
    }

    func allowsMonitoring(target: AgentFindingTarget, workflow: Int) -> Bool {
        repository == target.repository && branch == target.branch &&
        workflow > 0 && allowedWorkflows.contains(workflow)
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
        return try await jobs(for: run, revision: revision)
    }

    private func jobs(for run: Run, revision: String) async throws -> [Job] {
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

    struct Requirement: Sendable {
        let job: String
        let step: String
    }

    // A trusted host maps each mandatory requirement to a named check.
    func failedChecks(in observation: AgentActionsObservation,
                      requirements: [String: Requirement]) -> [AgentFailedCheck] {
        guard observation.repository == repository, observation.branch == branch,
              let run = observation.run, run.status == "completed", run.conclusion == "failure",
              let jobs = observation.jobs else { return [] }
        return requirements.sorted { $0.key < $1.key }.compactMap { id, check in
            let matching = jobs.filter { $0.name == check.job && $0.status == "completed" && $0.conclusion == "failure" }
            guard matching.count == 1, let job = matching.first else { return nil }
            let steps = (job.steps ?? []).filter { $0.name == check.step && $0.status == "completed" && $0.conclusion == "failure" }
            guard steps.count == 1, let step = steps.first else { return nil }
            return AgentFailedCheck(requirement: id, jobID: job.id, step: step.number, jobName: job.name, stepName: step.name)
        }
    }

    func evidence(runID: Int, workflow: Int, revision: String,
                  requirements: [String: Requirement]) async throws -> [String: String] {
        guard !requirements.isEmpty else { throw AgentActionsError.denied }
        let selected = try await run(id: runID, workflow: workflow, revision: revision)
        guard selected.status == "completed", selected.conclusion == "success" else {
            throw AgentActionsError.denied
        }
        let jobs = try await jobs(for: selected, revision: revision)
        return try requirements.mapValues { requirement in
            let matchingJobs = jobs.filter { $0.name == requirement.job }
            guard matchingJobs.count == 1, let job = matchingJobs.first, job.status == "completed",
                  job.conclusion == "success", let steps = job.steps else { throw AgentActionsError.denied }
            let matchingSteps = steps.filter { $0.name == requirement.step }
            guard matchingSteps.count == 1, let step = matchingSteps.first,
                  step.status == "completed", step.conclusion == "success" else {
                throw AgentActionsError.denied
            }
            return "actions/run/\(runID)/attempt/\(selected.run_attempt)/job/\(job.id)/step/\(step.number)"
        }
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
        guard result.id > 0, result.run_attempt > 0, result.workflow_id == workflow,
              result.head_sha == revision, result.head_branch == branch else {
            throw AgentActionsError.mismatchedRun
        }
        return result
    }
}

struct AgentActionsObservation: Codable, Sendable {
    let id: UUID
    let taskID: UUID
    let gitOperationID: UUID
    let repository: String
    let branch: String
    let revision: String
    let workflow: Int
    var run: AgentActionsReader.Run?
    var jobs: [AgentActionsReader.Job]?
    var artifacts: [AgentActionsReader.Artifact]?
    var retries: [AgentActionsRetry]?
}

struct AgentActionsRetry: Codable, Sendable {
    let id: UUID
    let sourceAttempt: Int
    let budgetAttempt: Int
    let createdAt: Date
    var observedAttempt: Int?
}
