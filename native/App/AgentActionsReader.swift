import Foundation

enum AgentActionsError: Error {
    case denied, mismatchedRun, incompletePage
}

struct AgentCompilerReproductionRequest: Codable, Equatable, Sendable {
    let revision: String
    let paths: [String]
    let path: String
    let line: Int
    let signature: String

    var valid: Bool {
        (1...32).contains(paths.count) && Set(paths).count == paths.count &&
        paths.contains(path) && (1...1_000_000).contains(line) &&
        revision.range(of: "^[0-9a-f]{40}$", options: .regularExpression) != nil &&
        signature.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil &&
        paths.allSatisfy { $0.range(of: "^native/App/[A-Za-z][A-Za-z0-9_]*[.]swift$", options: .regularExpression) != nil }
    }
}

struct AgentRuntimeReproductionRequest: Codable, Equatable, Sendable {
    struct Binding: Codable, Equatable, Sendable {
        let requestID: UUID
        let taskID: UUID
        let investigationID: UUID
        let findingID: UUID
        let repository: String
        let failureRunID: Int
        let failureRunAttempt: Int
    }

    static let boundaryHarness = "readOnlyBoundary.swift"
    static let boundaryPath = "native/App/AgentPermission.swift"
    static let boundaryOutput = "646489215d70991724002ea91e0bcf283d40a99ad952d8d6d112d0930acd862e"
    static let catalogPath = ".github/axforge/reproduction-host/catalog.json"

    struct Registration: Decodable, Sendable {
        let paths: [String]
        let harness: String
        let exit_code: Int
        let output_sha256: String

        static let boundary = Self(paths: [AgentRuntimeReproductionRequest.boundaryPath],
                                   harness: AgentRuntimeReproductionRequest.boundaryHarness,
                                   exit_code: 0, output_sha256: AgentRuntimeReproductionRequest.boundaryOutput)

        static func select(from data: Data?, for path: String) throws -> Self {
            if data == nil, path == AgentRuntimeReproductionRequest.boundaryPath { return .boundary }
            guard let data, (1...32_768).contains(data.count) else { throw AgentStateError.missingEvidence }
            let cases = try JSONDecoder().decode([Self].self, from: data)
            guard (1...64).contains(cases.count) else { throw AgentStateError.missingEvidence }
            let matching = cases.filter { $0.paths.first == path }
            guard matching.count == 1, let selected = matching.first else { throw AgentStateError.missingEvidence }
            return selected
        }
    }

    let revision: String
    let paths: [String]
    let harness: String
    let exit_code: Int
    let output_sha256: String
    var binding: Binding? = nil

    var valid: Bool {
        (1...32).contains(paths.count) && Set(paths).count == paths.count &&
        (0...125).contains(exit_code) &&
        revision.range(of: "^[0-9a-f]{40}$", options: .regularExpression) != nil &&
        output_sha256.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil &&
        harness.range(of: "^[A-Za-z][A-Za-z0-9_]*[.]swift$", options: .regularExpression) != nil &&
        paths.allSatisfy {
            $0.range(of: "^native/App/[A-Za-z][A-Za-z0-9_]*[.]swift$", options: .regularExpression) != nil
        } && (binding.map {
            $0.failureRunID > 0 && $0.failureRunAttempt > 0 &&
            $0.repository.range(of: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", options: .regularExpression) != nil
        } ?? true)
    }
}

struct AgentIsolatedEvidence: Codable, Equatable, Sendable {
    struct CaseResult: Codable, Equatable, Sendable {
        let scenario: String
        let result: String

        enum CodingKeys: String, CodingKey {
            case scenario = "case"
            case result
        }
    }

    let schema: Int
    let kind: String
    let repository: String
    let revision: String
    let run_id: Int
    let run_attempt: Int
    let result: String
    let remote: String
    let scenario: String
    var additionalCases: [CaseResult]? = nil
    var request: AgentCompilerReproductionRequest? = nil
    var runtimeRequest: AgentRuntimeReproductionRequest? = nil
    var observedExit: Int? = nil
    var observedSHA256: String? = nil

    var usesAuxiliaryWorkflow: Bool { request != nil || runtimeRequest != nil }

    enum CodingKeys: String, CodingKey {
        case schema, kind, repository, revision, run_id, run_attempt, result, remote
        case scenario = "case"
        case additionalCases = "additional_cases"
        case request
        case runtimeRequest = "runtime_request"
        case observedExit = "observed_exit"
        case observedSHA256 = "observed_sha256"
    }

    var recordKey: String { "\(run_id)/\(run_attempt)/" + scenario }

    var valid: Bool {
        guard schema == 1, run_id > 0, run_attempt > 0 else { return false }
        if kind == "isolated-swift-runtime" {
            guard scenario == "swift-runtime-observation", remote == "none", request == nil, additionalCases == nil,
                  let runtimeRequest, runtimeRequest.valid, runtimeRequest.revision == revision,
                  runtimeRequest.binding.map({ $0.repository.caseInsensitiveCompare(repository) == .orderedSame }) ?? true,
                  let observedExit, (0...125).contains(observedExit),
                  let observedSHA256, observedSHA256.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else {
                return false
            }
            let matched = observedExit == runtimeRequest.exit_code && observedSHA256 == runtimeRequest.output_sha256
            return result == (matched ? "reproduced" : "not-reproduced")
        }
        guard runtimeRequest == nil, observedExit == nil, observedSHA256 == nil else { return false }
        if kind == "isolated-swift-typecheck" {
            return scenario == "swift-compiler-diagnostic" && remote == "none" &&
                ["reproduced", "not-reproduced"].contains(result) && additionalCases == nil &&
                request?.valid == true && request?.revision == revision
        }
        guard request == nil else { return false }
        let others = additionalCases ?? []
        let allowed: Set<String> = ["wrong-actions-attempt", "changed-compiler-diagnostic"]
        return others.count == Set(others.map(\.scenario)).count &&
        others.allSatisfy { allowed.contains($0.scenario) && $0.result == "rejected-evidence" } &&
        schema == 1 && kind == "isolated-product-core-execution" &&
        scenario == "stale-head-during-source-read" && result == "preserved-investigation" &&
        remote == "in-memory-fixture" && run_id > 0 && run_attempt > 0
    }
}

actor AgentActionsReader {
    static let auxiliaryCompilerJob = "Auxiliary Swift diagnostic reproduction"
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
        let display_title: String?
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
    private let dispatchPolicy: AgentActionsDispatchPolicy?
    private let checkDispatch: (@Sendable (AgentActionsObservation, AgentActionsDispatchPolicy) async throws -> Void)?
    private let dispatch: (@Sendable (AgentActionsObservation, AgentActionsDispatch) async throws -> Void)?
    private let rerun: (@Sendable (Int) async throws -> Void)?

    init(scope: AgentGitScope, allowedWorkflows: Set<Int>, retryWorkflows: Set<Int> = [], dispatchPolicy: AgentActionsDispatchPolicy? = nil, token: String) throws {
        let reader = try AgentGitReader(repository: scope.repository, token: token)
        self.init(repository: scope.repository, branch: scope.branch, allowedWorkflows: allowedWorkflows,
                  retryWorkflows: retryWorkflows, rerun: { id in try await reader.rerunActions(id: id) },
                  dispatchPolicy: dispatchPolicy,
                  checkDispatch: { observation, policy in
                      try await Self.checkGitHubDispatch(observation, policy: policy, reader: reader)
                  }, dispatch: { observation, intent in
                      try await reader.dispatchActions(workflow: observation.workflow, branch: observation.branch,
                                                       revision: observation.revision, operation: intent.label)
                  }, log: { id in try await reader.jobLog(id: id) }) { path, query in
            try await reader.get(path, query: query)
        }
    }

    init(repository: String = "owner/repository", branch: String, allowedWorkflows: Set<Int>,
         retryWorkflows: Set<Int> = [], rerun: (@Sendable (Int) async throws -> Void)? = nil,
         dispatchPolicy: AgentActionsDispatchPolicy? = nil,
         checkDispatch: (@Sendable (AgentActionsObservation, AgentActionsDispatchPolicy) async throws -> Void)? = nil,
         dispatch: (@Sendable (AgentActionsObservation, AgentActionsDispatch) async throws -> Void)? = nil,
         log: (@Sendable (Int) async throws -> String)? = nil, get: @escaping Get) {
        self.get = get
        self.log = log
        self.branch = branch
        self.repository = repository
        self.allowedWorkflows = allowedWorkflows
        self.retryWorkflows = retryWorkflows
        self.rerun = rerun
        self.dispatchPolicy = dispatchPolicy
        self.checkDispatch = checkDispatch
        self.dispatch = dispatch
    }

    private struct DispatchWorkflow: Decodable {
        let id: Int
        let path: String
        let state: String
    }
    private struct DispatchRepository: Decodable {
        let full_name: String
        let default_branch: String
    }

    private static func checkGitHubDispatch(_ observation: AgentActionsObservation, policy: AgentActionsDispatchPolicy,
                                            reader: AgentGitReader) async throws {
        let repo = try JSONDecoder().decode(DispatchRepository.self, from: await reader.repositoryMetadata())
        let workflow = try JSONDecoder().decode(DispatchWorkflow.self, from: await reader.get(
            ["actions", "workflows", String(observation.workflow)]))
        guard repo.full_name == observation.repository, repo.default_branch != observation.branch,
              !["main", "master"].contains(observation.branch), workflow.id == observation.workflow,
              workflow.path == policy.path, workflow.state == "active",
              try await reader.head(branch: observation.branch) == observation.revision else {
            throw AgentActionsError.denied
        }
        let current = try await reader.read(path: policy.path, revision: observation.revision)
        let defaultHEAD = try await reader.head(branch: repo.default_branch)
        let registered = try await reader.read(path: policy.path, revision: defaultHEAD)
        guard AgentGitOperation.digest(current) == policy.workflowSHA256,
              AgentGitOperation.digest(registered) == policy.workflowSHA256 else { throw AgentActionsError.denied }
    }

    func automaticDispatchEnabled(workflow: Int) -> Bool {
        dispatchPolicy?.workflow == workflow && dispatch != nil
    }

    func authorizeDispatch(_ observation: AgentActionsObservation) async throws {
        guard observation.repository == repository, observation.branch == branch,
              let policy = dispatchPolicy, policy.workflow == observation.workflow,
              policy.isValid, let checkDispatch, dispatch != nil,
              observation.run == nil else { throw AgentActionsError.denied }
        try authorize(workflow: observation.workflow, revision: observation.revision)
        try await checkDispatch(observation, policy)
    }

    func sendDispatch(_ observation: AgentActionsObservation) async throws {
        try await authorizeDispatch(observation)
        guard let intent = observation.dispatchIntent, let dispatch else { throw AgentActionsError.denied }
        try Task.checkCancellation()
        try await dispatch(observation, intent)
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
            let runs = try await runs(workflow: observation.workflow, revision: observation.revision)
            let candidates: [Run]
            if let intent = observation.dispatchIntent {
                candidates = runs.filter { $0.event == "workflow_dispatch" && $0.display_title == intent.label }
            } else {
                candidates = runs.filter { $0.event == "push" }
            }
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

    func verifyIsolatedEvidence(_ data: Data, workflow: Int) async throws -> AgentIsolatedEvidence {
        guard (1...8192).contains(data.count) else { throw AgentActionsError.denied }
        let evidence = try JSONDecoder().decode(AgentIsolatedEvidence.self, from: data)
        guard evidence.valid, evidence.repository.caseInsensitiveCompare(repository) == .orderedSame else {
            throw AgentActionsError.denied
        }
        let selected = try await run(id: evidence.run_id, workflow: workflow, revision: evidence.revision)
        guard (!evidence.usesAuxiliaryWorkflow || selected.event == "workflow_dispatch"),
              selected.run_attempt == evidence.run_attempt, selected.status == "completed",
              selected.conclusion == "success" else { throw AgentActionsError.mismatchedRun }
        if evidence.usesAuxiliaryWorkflow {
            let jobs = try await jobs(for: selected, revision: evidence.revision)
            guard jobs.count == 1, let job = jobs.first, job.name == Self.auxiliaryCompilerJob,
                  job.status == "completed", job.conclusion == "success",
                  job.steps?.contains(where: {
                      $0.name == "Typecheck in the isolated runner" && $0.status == "completed" && $0.conclusion == "success"
                  }) == true else { throw AgentActionsError.denied }
        }
        let name = "isolated-core-evidence-a\(evidence.run_attempt)-" + AgentGitOperation.digest(data)
        let listed = try await artifacts(runID: selected.id, workflow: workflow, revision: selected.head_sha)
        let current = try await run(id: selected.id, workflow: workflow, revision: selected.head_sha)
        guard current.run_attempt == selected.run_attempt, current.status == "completed", current.conclusion == "success",
              listed.filter({ $0.name == name && !$0.expired && $0.id > 0 && $0.size_in_bytes > 0 }).count == 1 else {
            throw AgentActionsError.mismatchedRun
        }
        return evidence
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
        guard !jobs.contains(where: { $0.name == Self.auxiliaryCompilerJob }) else { throw AgentActionsError.denied }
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

    func failureLog(jobID: Int, runID: Int, workflow: Int, revision: String, expectedAttempt: Int? = nil) async throws -> String {
        let selected = try await run(id: runID, workflow: workflow, revision: revision)
        if let expectedAttempt, selected.run_attempt != expectedAttempt {
            throw AgentActionsError.mismatchedRun
        }
        let jobs = try await jobs(for: selected, revision: revision)
        guard let job = jobs.first(where: { $0.id == jobID }),
              job.status == "completed",
              ["failure", "timed_out", "cancelled", "startup_failure"].contains(job.conclusion ?? ""),
              let log else { throw AgentActionsError.denied }
        return try await log(jobID)
    }

    func validateFailureAttempt(_ expected: Run, workflow: Int, revision: String) async throws {
        let latest = try await run(id: expected.id, workflow: workflow, revision: revision)
        guard latest.run_attempt == expected.run_attempt, latest.status == "completed",
              latest.conclusion == "failure" else { throw AgentActionsError.mismatchedRun }
    }

    func collectFailureDiagnostics(failures: [AgentFailedCheck], run: Run, workflow: Int,
                                   revision: String, allowedPaths: Set<String>, observedJobs: [Job] = []) async throws
        -> (diagnostics: [AgentFailureDiagnostic], fault: AgentTaskFault.Kind?, logsRead: Int) {
        var diagnostics: [AgentFailureDiagnostic] = []
        var fault: AgentTaskFault.Kind?
        var logsRead = 0
        let failedJobs = observedJobs.filter {
            $0.run_id == run.id && $0.head_sha == revision && $0.status == "completed" &&
            ["failure", "timed_out", "cancelled", "startup_failure"].contains($0.conclusion ?? "")
        }
        let jobIDs = Set(failures.map(\.jobID) + failedJobs.map(\.id)).sorted()
        var identities = Set<String>()
        for jobID in jobIDs {
            do {
                let log = try await failureLog(jobID: jobID, runID: run.id, workflow: workflow,
                                               revision: revision, expectedAttempt: run.run_attempt)
                for diagnostic in AgentFailureDiagnostic.extract(log, allowedPaths: allowedPaths) {
                    let identity = "\(diagnostic.path):\(diagnostic.line):\(diagnostic.category):\(diagnostic.signature)"
                    if identities.insert(identity).inserted && diagnostics.count < 96 { diagnostics.append(diagnostic) }
                }
                logsRead += 1
            } catch is CancellationError {
                throw CancellationError()
            } catch AgentActionsError.mismatchedRun {
                throw AgentActionsError.mismatchedRun
            } catch {
                try Task.checkCancellation()
                let kind = AgentTaskFault.classify(error)
                fault = kind == .unknown ? .unavailable : kind
            }
        }
        try await validateFailureAttempt(run, workflow: workflow, revision: revision)
        return (diagnostics, fault, logsRead)
    }

    func replayFailureDiagnostic(_ diagnostic: AgentFailureDiagnostic,
                                 context: AgentRepairContext, workflow: Int) async throws -> String {
        let run = try await run(id: context.runID, workflow: workflow, revision: context.revision)
        guard run.run_attempt == context.runAttempt, run.status == "completed", run.conclusion == "failure",
              let log else { throw AgentActionsError.mismatchedRun }
        let jobs = try await jobs(for: run, revision: context.revision)
        let jobIDs = Set(context.failures.map(\.jobID) + (context.additionalFailedJobIDs ?? [])).sorted()
        for jobID in jobIDs {
            try Task.checkCancellation()
            guard let job = jobs.first(where: { $0.id == jobID && $0.status == "completed" && $0.conclusion == "failure" }) else { continue }
            let failed = context.failures.first(where: { failure in
                      failure.jobID == jobID && failure.jobName == job.name &&
                      job.steps?.contains(where: {
                          $0.number == failure.step && $0.name == failure.stepName && $0.conclusion == "failure"
                      }) == true
            })
            guard failed != nil || context.additionalFailedJobIDs?.contains(jobID) == true else { continue }
            let base = "actions/run/\(run.id)/attempt/\(run.run_attempt)/job/\(jobID)"
            let replayed = AgentFailureDiagnostic.extract(try await log(jobID), allowedPaths: [diagnostic.path])
            if replayed.contains(diagnostic) {
                let latest = try await self.run(id: run.id, workflow: workflow, revision: context.revision)
                guard latest.run_attempt == run.run_attempt, latest.status == "completed",
                      latest.conclusion == "failure" else { throw AgentActionsError.mismatchedRun }
                return failed.map { base + "/step/\($0.step)" } ?? base
            }
        }
        throw AgentActionsError.denied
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
    var dispatchIntent: AgentActionsDispatch?
}

struct AgentActionsRetry: Codable, Sendable {
    let id: UUID
    let sourceAttempt: Int
    let budgetAttempt: Int
    let createdAt: Date
    var observedAttempt: Int?
}

struct AgentActionsDispatch: Codable, Sendable {
    let id: UUID
    let createdAt: Date
    var label: String { "AxForge " + id.uuidString.lowercased() }
}

// An explicit host approval for a dispatch-only, SHA-guarded workflow definition.
// The host must establish that untrusted actors cannot replace this workflow on the branch.
struct AgentActionsDispatchPolicy: Codable, Sendable {
    static let guardedWorkflowSHA256 = "4ab9b2255aff1d996772586375e963564d79466920884a03ba94be13bad63530"
    let workflow: Int
    let path: String
    let workflowSHA256: String

    var isValid: Bool {
        workflow > 0 && path.hasPrefix(".github/workflows/") &&
        path.split(separator: "/").count == 3 && AgentGitScope.validPath(path) &&
        workflowSHA256 == Self.guardedWorkflowSHA256
    }
}
