import Foundation

actor AgentApplicationAutonomy {
    static let shared = AgentApplicationAutonomy()

    private var runningTask: UUID?

    private func investigationWriter(taskID: UUID) async throws -> AgentGitWriter {
        let state = try await AgentTaskStore.application.load(taskID)
        guard let authorization = state.autonomy,
              let token = try await AgentGitCredentials().load(repository: authorization.target.repository) else {
            throw AgentStateError.missingEvidence
        }
        let scope = AgentGitScope(repository: authorization.target.repository, branch: authorization.target.branch,
                                  allowedDirectories: authorization.directories.sorted(),
                                  allowedFiles: authorization.filePaths.sorted())
        return AgentGitWriter(scope: scope, remote: try AgentGitHubWriteRemote(scope: scope, token: token))
    }

    func gatherIndependentCandidate(taskID: UUID, selecting diagnostic: AgentFailureDiagnostic? = nil) async throws {
        guard runningTask == nil else { throw AgentCoordinatorError.busy }
        runningTask = taskID
        defer { runningTask = nil }
        let writer = try await investigationWriter(taskID: taskID)
        let state = try await AgentTaskStore.application.load(taskID)
        guard let settings = state.executionSettings,
              let token = try await AgentGitCredentials().load(repository: writer.scope.repository) else {
            throw AgentStateError.missingEvidence
        }
        let actions = try AgentActionsReader(scope: writer.scope, allowedWorkflows: [settings.workflow], token: token)
        do {
            try await AgentCoordinator.application.saveIndependentCandidate(taskID: taskID, writer: writer,
                                                                           actions: actions, selecting: diagnostic)
        } catch {
            let kind: AgentTaskFault.Kind
            if let actionsError = error as? AgentActionsError {
                switch actionsError {
                case .mismatchedRun, .incompletePage: kind = .invalidOutput
                case .denied: kind = .deniedOrLimited
                }
            } else if let stateError = error as? AgentStateError, case .missingEvidence = stateError {
                kind = .deniedOrLimited
            } else {
                kind = AgentTaskFault.classify(error)
            }
            try await AgentCoordinator.application.recordAutonomousFault(taskID: taskID, component: .debugger, kind: kind)
            throw error
        }
    }

    func approveIndependentRepair(taskID: UUID, finding: AgentFinding) async throws {
        guard runningTask == nil else { throw AgentCoordinatorError.busy }
        runningTask = taskID
        defer { runningTask = nil }
        let writer = try await investigationWriter(taskID: taskID)
        try await AgentCoordinator.application.approveRepair(taskID: taskID, finding: finding,
            approval: AgentRepairApproval(finding: finding, taskID: taskID), writer: writer)
    }

    func refreshIndependentDiagnostics(taskID: UUID) async throws -> Int {
        guard runningTask == nil else { throw AgentCoordinatorError.busy }
        runningTask = taskID
        defer { runningTask = nil }
        let writer = try await investigationWriter(taskID: taskID)
        let state = try await AgentTaskStore.application.load(taskID)
        guard let settings = state.executionSettings,
              let token = try await AgentGitCredentials().load(repository: writer.scope.repository) else {
            throw AgentStateError.missingEvidence
        }
        let actions = try AgentActionsReader(scope: writer.scope, allowedWorkflows: [settings.workflow], token: token)
        return try await AgentCoordinator.application.refreshIndependentDiagnostics(taskID: taskID, writer: writer, actions: actions)
    }

    func exportCompilerReproduction(taskID: UUID, selecting diagnostic: AgentFailureDiagnostic? = nil) async throws -> String {
        let state = try await AgentTaskStore.application.load(taskID)
        let request = try state.compilerReproductionRequest(selecting: diagnostic)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return String(decoding: try encoder.encode(request), as: UTF8.self)
    }

    func exportRuntimeReproduction(taskID: UUID, findingID: UUID) async throws -> String {
        guard runningTask == nil else { throw AgentCoordinatorError.busy }
        runningTask = taskID
        defer { runningTask = nil }
        let state = try await AgentTaskStore.application.load(taskID)
        let source = try state.runtimeReproductionSource(findingID: findingID)
        let writer = try await investigationWriter(taskID: taskID)
        let catalog = try await writer.remote.file(path: AgentRuntimeReproductionRequest.catalogPath, revision: source.revision)
        let registration = try AgentRuntimeReproductionRequest.Registration.select(from: catalog, for: source.path)
        let request = try await AgentTaskStore.application.update(taskID) {
            try $0.prepareRuntimeReproduction(findingID: findingID, registration: registration,
                                              catalogRevision: source.revision)
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return String(decoding: try encoder.encode(request), as: UTF8.self)
    }

    private func pullRequestRemote(taskID: UUID) async throws -> (AgentFindingTarget, AgentGitHubWriteRemote) {
        let writer = try await investigationWriter(taskID: taskID)
        guard let remote = writer.remote as? AgentGitHubWriteRemote else { throw AgentCoordinatorError.denied }
        return (.init(repository: writer.scope.repository, branch: writer.scope.branch), remote)
    }

    func preparePullRequest(taskID: UUID) async throws -> AgentPullRequestIntent {
        let (target, remote) = try await pullRequestRemote(taskID: taskID)
        return try await AgentCoordinator.application.preparePullRequest(taskID: taskID, target: target, remote: remote)
    }

    func submitPullRequest(_ intent: AgentPullRequestIntent) async throws {
        let (_, remote) = try await pullRequestRemote(taskID: intent.taskID)
        try await AgentCoordinator.application.submitPullRequest(intent, remote: remote)
    }

    func reconcilePullRequest(taskID: UUID) async throws {
        let (_, remote) = try await pullRequestRemote(taskID: taskID)
        try await AgentCoordinator.application.reconcilePullRequest(taskID: taskID, remote: remote)
    }

    func refreshIPA(taskID: UUID) async throws {
        guard runningTask == nil else { throw AgentCoordinatorError.busy }
        runningTask = taskID
        defer { runningTask = nil }
        let store = AgentTaskStore.application
        let state = try await store.load(taskID)
        guard let target = state.autonomy?.target else { throw AgentStateError.missingEvidence }
        let previous = try state.ipaObservation(target: target)
        guard let token = try await AgentGitCredentials().load(repository: target.repository) else {
            throw AgentStateError.missingEvidence
        }
        let actions = try AgentActionsReader(scope: .init(repository: target.repository, branch: target.branch,
            allowedDirectories: []), allowedWorkflows: [previous.workflow], token: token)
        let found = try await actions.observe(previous)
        let result = found.run?.status == "completed" ? try await actions.collect(found) : found
        try Task.checkCancellation()
        try await store.update(taskID) { try $0.saveIPAObservation(result) }
    }

    func importIsolatedEvidence(taskID: UUID, data: Data) async throws {
        guard runningTask == nil else { throw AgentCoordinatorError.busy }
        runningTask = taskID
        defer { runningTask = nil }
        let state = try await AgentTaskStore.application.load(taskID)
        guard let authorization = state.autonomy, let settings = state.executionSettings,
              let token = try await AgentGitCredentials().load(repository: authorization.target.repository) else {
            throw AgentStateError.missingEvidence
        }
        let scope = AgentGitScope(repository: authorization.target.repository, branch: authorization.target.branch,
                                  allowedDirectories: authorization.directories.sorted(),
                                  allowedFiles: authorization.filePaths.sorted())
        guard (1...8192).contains(data.count) else { throw AgentActionsError.denied }
        let candidate = try JSONDecoder().decode(AgentIsolatedEvidence.self, from: data)
        if let runtime = candidate.runtimeRequest, runtime.binding?.taskID != taskID {
            throw AgentStateError.missingEvidence
        }
        guard let workflow = candidate.usesAuxiliaryWorkflow ? settings.reproductionWorkflow : settings.workflow else {
            throw AgentStateError.missingEvidence
        }
        let actions = try AgentActionsReader(scope: scope, allowedWorkflows: [workflow], token: token)
        let evidence = try await actions.verifyIsolatedEvidence(data, workflow: workflow)
        try Task.checkCancellation()
        try await AgentTaskStore.application.update(taskID) {
            try $0.recordIsolatedEvidence(evidence, target: authorization.target, workflow: workflow)
        }
    }

    func reconcileExternalOperations(taskID: UUID) async throws -> (remaining: Int, readFailed: Bool) {
        guard runningTask == nil else { throw AgentCoordinatorError.busy }
        runningTask = taskID
        defer { runningTask = nil }
        let store = AgentTaskStore.application
        let coordinator = AgentCoordinator.application
        let state = try await store.load(taskID)
        let writer = try await investigationWriter(taskID: taskID)
        var readFailed = false
        for operation in (state.gitOperations ?? []) where operation.commit == nil {
            try Task.checkCancellation()
            do {
                try await coordinator.reconcileGit(taskID: taskID, operationID: operation.id, writer: writer)
            } catch AgentGitWriteError.unresolved {
                // The marker has not been observed. Keep the durable reservation.
            } catch {
                try Task.checkCancellation()
                readFailed = true
            }
        }
        if let settings = state.executionSettings,
           let token = try await AgentGitCredentials().load(repository: writer.scope.repository) {
            let actions = try AgentActionsReader(scope: writer.scope, allowedWorkflows: [settings.workflow], token: token)
            for observation in state.actionsObservations ?? [] where observation.workflow == settings.workflow {
                try Task.checkCancellation()
                do {
                    if observation.dispatchIntent != nil, observation.run == nil {
                        try await coordinator.reconcileActionsDispatch(taskID: taskID, observationID: observation.id, actions: actions)
                    } else if observation.retries?.contains(where: { $0.observedAttempt == nil }) == true {
                        try await coordinator.reconcileActionsRetry(taskID: taskID, observationID: observation.id, actions: actions)
                    }
                } catch {
                    try Task.checkCancellation()
                    readFailed = true
                }
            }
        }
        let refreshed = try await store.load(taskID)
        let pendingGit = (refreshed.gitOperations ?? []).filter { $0.commit == nil }.count
        let pendingRuns = (refreshed.actionsObservations ?? []).filter {
            ($0.dispatchIntent != nil && $0.run == nil) || $0.retries?.contains { $0.observedAttempt == nil } == true
        }.count
        return (pendingGit + pendingRuns, readFailed)
    }

    func run(taskID: UUID) async throws -> AgentAutonomousAdvance {
        guard runningTask == nil else { throw AgentCoordinatorError.busy }
        runningTask = taskID
        defer { runningTask = nil }
        let state = try await AgentTaskStore.application.load(taskID)
        if state.roleAttempts?.contains(where: { $0.result == .pending }) == true {
            _ = try await AgentTaskStore.application.recoverRoleAttempt(taskID)
            return .quiescent(.inactive)
        }
        if state.readOnlyActionsAudit != nil {
            _ = try await AgentTaskStore.application.recoverReadOnlyActionsAudit(taskID)
            return .quiescent(.inactive)
        }
        guard let authorization = state.autonomy, let settings = state.executionSettings,
              let bindings = settings.resolveChecks(for: authorization.requirements), let instruction = state.instruction,
              let token = try await AgentGitCredentials().load(repository: authorization.target.repository) else {
            throw AgentStateError.missingEvidence
        }
        let scope = AgentGitScope(repository: authorization.target.repository, branch: authorization.target.branch,
                                  allowedDirectories: authorization.directories.sorted(),
                                  allowedFiles: authorization.filePaths.sorted())
        let remote = try AgentGitHubWriteRemote(scope: scope, token: token)
        let writer = AgentGitWriter(scope: scope, remote: remote)
        let actions = try AgentActionsReader(scope: scope, allowedWorkflows: [settings.workflow],
                                            retryWorkflows: settings.retryStartupFailures == true ? [settings.workflow] : [],
                                            dispatchPolicy: settings.dispatchPolicy, token: token)
        let checks = bindings.mapValues { AgentActionsReader.Requirement(job: $0.job, step: $0.step) }
        let paths = try authorization.developmentPaths(for: instruction.requirements.filter {
            authorization.requirements.contains($0.id)
        })
        let policy = AgentNativeAutonomousPolicy(
            sourcePaths: paths, contextLimit: settings.contextLimit,
            maximumNewTokens: settings.maximumNewTokens, maximumOutputBytes: 2_000_000,
            workflow: settings.workflow, retryStartupFailures: settings.retryStartupFailures == true, checks: checks,
            assessPlan: { plan in
                plan.units.allSatisfy { $0.requirements.isSubset(of: authorization.requirements) }
                    ? .withinApprovedRequirements : .scopeExpansion
            },
            assessPatch: { patch in
                patch.changes.allSatisfy { authorization.allows($0.path) && paths.contains($0.path) }
                    ? .withinApprovedRequirements : .scopeExpansion
            }
        )
        var recovery: UUID?
        if state.faults?.contains(where: { $0.recoveryResult == nil }) == true {
            recovery = try await AgentTaskStore.application.update(taskID) { state in state.beginFaultRecovery() }
        }
        var interval: UInt64 = 2_000_000_000
        var reconciliationReads = 0
        var waitingSince: UInt64?
        while !Task.isCancelled {
            let result = try await AgentCoordinator.application.advanceNativeAutonomy(
                taskID: taskID, writer: writer, actions: actions, policy: policy)
            if let id = recovery {
                switch result {
                case .advanced, .waitingForActions:
                    try await AgentTaskStore.application.update(taskID) { state in
                        state.finishFaultRecovery(id, outcome: "checkpoint resumed")
                    }
                    recovery = nil
                default:
                    break
                }
            }
            switch result {
            case .advanced:
                interval = 2_000_000_000
                reconciliationReads = 0
                waitingSince = nil
            case .quiescent(.waitingForReconciliation):
                let latest = try await AgentTaskStore.application.load(taskID)
                if let operation = latest.gitOperations?.first(where: { $0.commit == nil }) {
                    do {
                        try await AgentCoordinator.application.reconcileGit(taskID: taskID, operationID: operation.id,
                                                                            writer: writer)
                    } catch AgentGitWriteError.unresolved {
                        return result
                    }
                } else if let observation = latest.actionsObservations?.first(where: {
                    $0.dispatchIntent != nil && $0.run == nil
                }), reconciliationReads < 12 {
                    reconciliationReads += 1
                    try await AgentCoordinator.application.reconcileActionsDispatch(taskID: taskID,
                                                                                    observationID: observation.id,
                                                                                    actions: actions)
                    try await Task.sleep(nanoseconds: interval)
                    interval = min(interval * 2, 30_000_000_000)
                } else if let observation = latest.actionsObservations?.first(where: {
                    $0.retries?.contains(where: { $0.observedAttempt == nil }) == true
                }), reconciliationReads < 12 {
                    reconciliationReads += 1
                    try await AgentCoordinator.application.reconcileActionsRetry(taskID: taskID,
                                                                                 observationID: observation.id,
                                                                                 actions: actions)
                    try await Task.sleep(nanoseconds: interval)
                    interval = min(interval * 2, 30_000_000_000)
                } else {
                    return result
                }
            case .quiescent(.readyForFinalAudit):
                let current = try await writer.currentHEAD()
                let latest = try await AgentTaskStore.application.load(taskID)
                let target = AgentFindingTarget(repository: scope.repository, branch: scope.branch)
                guard try latest.nextAutonomousStep(revision: current, target: target) == .readyForFinalAudit else {
                    throw AgentStateError.missingEvidence
                }
                if !latest.hasFinalActionsEvidence(for: current) {
                    guard let finalRun = latest.actionsObservations?.last(where: {
                        $0.revision == current && $0.workflow == settings.workflow &&
                        $0.run?.status == "completed" && $0.run?.conclusion == "success"
                    })?.run else { return result }
                    let requiredChecks = checks.filter { latest.requirements.contains($0.key) }
                    guard Set(requiredChecks.keys) == latest.requirements else { throw AgentStateError.missingEvidence }
                    try await AgentCoordinator.application.verifyActions(taskID: taskID, actions: actions,
                        runID: finalRun.id, workflow: settings.workflow, revision: current,
                        requirements: requiredChecks, finalAudit: true)
                }
                try await AgentCoordinator.application.complete(taskID: taskID, writer: writer)
                do {
                    try await saveVerifiedKnowledge(taskID: taskID)
                } catch {
                    try await AgentCoordinator.application.recordAutonomousFault(taskID: taskID,
                                                                                component: .knowledge, kind: .unavailable)
                }
                return .quiescent(.inactive)
            case .waitingForActions:
                let now = DispatchTime.now().uptimeNanoseconds
                let started = waitingSince ?? now
                waitingSince = started
                if now - started >= 600_000_000_000 {
                    try await AgentCoordinator.application.recordAutonomousFault(taskID: taskID, component: .actions,
                                                                                 kind: .timedOut)
                    return result
                }
                try await Task.sleep(nanoseconds: interval)
                interval = min(interval * 2, 30_000_000_000)
            default:
                return result
            }
        }
        throw CancellationError()
    }

    func saveVerifiedKnowledge(taskID: UUID) async throws {
        let completed = try await AgentTaskStore.application.load(taskID)
        try await AgentKnowledgeStore.application.recordVerifiedCompletion(completed)
    }
}
