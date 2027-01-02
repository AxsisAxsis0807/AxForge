import Foundation

struct AgentNativeAutonomousPolicy: Sendable {
    let sourcePaths: [String]
    let contextLimit: Int
    let maximumNewTokens: Int
    let maximumOutputBytes: Int
    let workflow: Int
    let retryStartupFailures: Bool
    let checks: [String: AgentActionsReader.Requirement]
    // Trusted host policy. These decisions must not come directly from model text.
    let assessPlan: @Sendable (AgentWorkPlan) -> AgentChangeImpact
    let assessPatch: @Sendable (AgentGitOperation) -> AgentChangeImpact
}

enum AgentAutonomousAdvance: Sendable {
    case advanced
    case waitingForActions
    case actionsFailed
    case requiresUserDecision
    case quiescent(AgentAutonomousStep)
}

/// Advances one bounded step so a host can resume by consulting the checkpoint.
/// Intermediate decisions do not require input from the user.
extension AgentCoordinator {
    func advanceNativeAutonomy(taskID: UUID, writer: AgentGitWriter, actions: AgentActionsReader,
                               policy: AgentNativeAutonomousPolicy) async throws -> AgentAutonomousAdvance {
        try Task.checkCancellation()
        let target = AgentFindingTarget(repository: writer.scope.repository, branch: writer.scope.branch)
        var component = AgentTaskFault.Component.gitHub
        do {
            let revision = try await writer.currentHEAD()
            component = .checkpoint
            let state = try await inspectAutonomousTask(taskID: taskID, revision: revision, target: target)
            switch state.step {
            case .startPlanning, .startImplementation, .claimWork, .startVerification, .finishWork, .nextWork, .resumeAfterDiagnosis:
                try await advanceAutonomousCheckpoint(taskID: taskID, step: state.step, revision: revision, target: target)
            case .proposePlan:
                component = .inference
                try await prepareAutonomousInference()
                component = .planner
                _ = try await proposeNativeWorkPlan(taskID: taskID, writer: writer, contextLimit: policy.contextLimit,
                                                    maximumNewTokens: policy.maximumNewTokens,
                                                    maximumOutputBytes: policy.maximumOutputBytes)
            case .acceptPlan(let id):
                let plan = try await autonomousPlannerCandidate(taskID: taskID, attemptID: id)
                let impact = policy.assessPlan(plan)
                guard impact == .withinApprovedRequirements else { return .requiresUserDecision }
                try await acceptAutonomousPlannerProposal(taskID: taskID, attemptID: id, writer: writer, impact: impact)
            case .diagnose:
                component = .inference
                try await prepareAutonomousInference()
                component = .debugger
                try await executeAutonomousDebugger(taskID: taskID, writer: writer, revision: revision,
                                                    contextLimit: policy.contextLimit,
                                                    maximumNewTokens: policy.maximumNewTokens,
                                                    maximumOutputBytes: policy.maximumOutputBytes)
                await saveRepairObservations(taskID: taskID)
            case .planRepair:
                component = .inference
                try await prepareAutonomousInference()
                component = .planner
                try await executeAutonomousRepairPlanner(taskID: taskID, writer: writer, revision: revision,
                                                         contextLimit: policy.contextLimit,
                                                         maximumNewTokens: policy.maximumNewTokens,
                                                         maximumOutputBytes: policy.maximumOutputBytes)
            case .runRole(let role):
                component = .inference
                try await prepareAutonomousInference()
                component = .init(role: role)
                guard try await executeNextAutonomousRole(taskID: taskID, writer: writer, sourcePaths: policy.sourcePaths,
                                                          contextLimit: policy.contextLimit,
                                                          maximumNewTokens: policy.maximumNewTokens,
                                                          maximumOutputBytes: policy.maximumOutputBytes) != nil else {
                    throw AgentStateError.invalidTransition
                }
            case .stageCoder:
                component = .gitHub
                try await stageCoderProposal(taskID: taskID, writer: writer, expectedHEAD: revision)
            case .write(let patchID):
                component = .gitHub
                let checks = policy.checks.filter { state.requirements.contains($0.key) }
                guard let workID = state.workID, !checks.isEmpty, Set(checks.keys) == state.requirements,
                      await actions.allowsMonitoring(target: target, workflow: policy.workflow) else {
                    throw AgentStateError.missingEvidence
                }
                let patch = try await autonomousPatchCandidate(taskID: taskID, patchID: patchID)
                let impact = policy.assessPatch(patch)
                guard impact == .withinApprovedRequirements else { return .requiresUserDecision }
                if state.independent {
                    guard let changes = patch.diff else { throw AgentStateError.missingEvidence }
                    try await write(taskID: taskID, writer: writer, expectedHEAD: revision, changes: changes,
                                    problem: workID.uuidString, attempt: .repair)
                } else {
                    try await writeAutonomously(taskID: taskID, writer: writer, expectedPatchID: patchID,
                                                problem: workID.uuidString, attempt: .repair, impact: impact)
                }
            case .verify(let operationID):
                component = .actions
                if !state.evidenceReady {
                    let observation = try await refreshActions(taskID: taskID, operationID: operationID,
                                                               workflow: policy.workflow, actions: actions)
                    guard let run = observation.run else {
                        if await actions.automaticDispatchEnabled(workflow: policy.workflow) {
                            do {
                                try await dispatchActionsIfNeeded(taskID: taskID, observationID: observation.id, actions: actions)
                            } catch is URLError {
                                try Task.checkCancellation()
                                // Read the persisted intent on the next iteration; do not resend it.
                            }
                        }
                        return .waitingForActions
                    }
                    guard run.status == "completed" else { return .waitingForActions }
                    let checks = policy.checks.filter { state.requirements.contains($0.key) }
                    guard Set(checks.keys) == state.requirements, !checks.isEmpty else {
                        throw AgentStateError.missingEvidence
                    }
                    if run.conclusion != "success" {
                        if state.independent { return .actionsFailed }
                        if policy.retryStartupFailures, run.conclusion == "startup_failure" {
                            do {
                                try await retryActions(taskID: taskID, observationID: observation.id, actions: actions)
                            } catch is URLError {
                                try Task.checkCancellation()
                                // The intent is durable. Read the same Run attempt on the next iteration.
                            }
                            return .waitingForActions
                        }
                        let failures = await actions.failedChecks(in: observation, requirements: checks)
                        guard !failures.isEmpty else { return .actionsFailed }
                        var diagnostics: [AgentFailureDiagnostic] = []
                        var logFault: AgentTaskFault.Kind?
                        let allowedPaths = Set(policy.sourcePaths)
                        for jobID in Set(failures.map(\.jobID)).sorted().prefix(4) {
                            // Logs are an optional diagnostic aid. Keep verified Run/Step evidence if unavailable.
                            do {
                                let log = try await actions.failureLog(jobID: jobID, runID: run.id,
                                    workflow: policy.workflow, revision: revision, expectedAttempt: run.run_attempt)
                                diagnostics.append(contentsOf: AgentFailureDiagnostic.extract(log, allowedPaths: allowedPaths))
                            } catch is CancellationError {
                                throw CancellationError()
                            } catch AgentActionsError.mismatchedRun {
                                throw AgentActionsError.mismatchedRun
                            } catch {
                                try Task.checkCancellation()
                                let kind = AgentTaskFault.classify(error)
                                logFault = kind == .unknown ? .unavailable : kind
                            }
                        }
                        try await actions.validateFailureAttempt(run, workflow: policy.workflow, revision: revision)
                        component = .gitHub
                        let latest = try await writer.currentHEAD()
                        guard latest == revision else { throw AgentStateError.staleApproval }
                        component = .checkpoint
                        try await replanAfterAutonomousFailure(taskID: taskID, operationID: operationID,
                                                               observationID: observation.id, revision: revision,
                                                               target: target, failures: failures, diagnostics: diagnostics,
                                                               logFault: logFault)
                        await saveRepairObservations(taskID: taskID)
                        return .advanced
                    }
                    component = .tester
                    try await verifyActions(taskID: taskID, actions: actions, runID: run.id, workflow: policy.workflow,
                                            revision: revision, requirements: checks, finalAudit: false)
                }
                component = .gitHub
                let latest = try await writer.currentHEAD()
                guard latest == revision else { throw AgentStateError.staleApproval }
                component = .checkpoint
                try await advanceAfterAutonomousVerification(taskID: taskID, operationID: operationID,
                                                              revision: latest, target: target, required: state.requirements)
            case .waitingForReconciliation, .waitingForReview, .readyForFinalAudit, .inactive:
                return .quiescent(state.step)
            }
            return .advanced
        } catch let failure as AgentRoleCheckpointFailure {
            try? await recordAutonomousFault(taskID: taskID, component: .init(role: failure.role),
                                              kind: failure.roleKind, checkpointKind: failure.checkpointKind)
            throw failure
        } catch {
            // Never replace the original failure or a corrupt checkpoint if recording fails.
            try? await recordAutonomousFault(taskID: taskID, component: component, kind: AgentTaskFault.classify(error))
            throw error
        }
    }

    private func prepareAutonomousInference() async throws {
        let native = NativeInference.shared
        switch await native.status {
        case .ready: return
        case .idle, .failed: try await native.load()
        default: throw AgentCoordinatorError.busy
        }
    }
}
