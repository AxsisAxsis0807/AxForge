import Foundation

enum AgentCoordinatorError: Error {
    case busy, denied, reconciliationRequired
}

// Adapter must validate actual operation scope and remote revision independently.
actor AgentCoordinator {
    static let application = AgentCoordinator(store: .application)
    private let store: AgentTaskStore
    private var busy = false
    private var controlledTask: UUID?
    private var controlInProgress = false
    private var interruptionRequested = false
    private var operationTask: Task<AgentHistoryEntry, Error>?
    private var observationTask: Task<AgentActionsObservation, Error>?
    private var roleTask: Task<AgentBoundRoleResponse, Error>?

    init(store: AgentTaskStore) { self.store = store }

    // Trusted host supplies an independently verified outcome; never retries a pending write.
    func reconcile(taskID: UUID, outcome: AgentHistoryEntry) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        try await store.update(taskID) { state in
            guard state.gitOperations?.contains(where: { $0.commit == nil }) != true,
                  state.actionsObservations?.contains(where: {
                      $0.retries?.contains(where: { $0.observedAttempt == nil }) == true
                  }) != true else {
                throw AgentCoordinatorError.reconciliationRequired
            }
            try state.recordOutcome(outcome)
        }
    }

    enum Control: Sendable, Equatable {
        case pause, resume, stop
    }

    func control(taskID: UUID, _ control: Control) async throws {
        guard !controlInProgress else { throw AgentCoordinatorError.busy }
        if busy {
            guard controlledTask == taskID, control != .resume else { throw AgentCoordinatorError.busy }
            interruptionRequested = true
            operationTask?.cancel()
            observationTask?.cancel()
            roleTask?.cancel()
        }
        controlInProgress = true
        defer { controlInProgress = false }
        try await store.update(taskID) { state in
            switch control {
            case .pause: try state.pause()
            case .resume: try state.resume()
            case .stop: try state.stop()
            }
        }
    }

    // The resolver is supplied by the trusted host for the task's approved repository and branch.
    func complete(taskID: UUID, resolveHEAD: @Sendable () async throws -> String) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        let revision = try await resolveHEAD()
        try Task.checkCancellation()
        try await store.update(taskID) { state in
            try state.complete(currentRevision: revision)
        }
    }

    func complete(taskID: UUID, writer: AgentGitWriter) async throws {
        try await complete(taskID: taskID) { try await writer.currentHEAD() }
    }

    // One refresh. The host can repeat while the task is active without dispatching another Run.
    func refreshActions(taskID: UUID, operationID: UUID, workflow: Int,
                        actions: AgentActionsReader) async throws -> AgentActionsObservation {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        controlledTask = taskID
        defer {
            observationTask = nil
            controlledTask = nil
            interruptionRequested = false
            busy = false
        }
        let checkpoint = try await store.update(taskID) { state in
            try state.observeActions(operationID: operationID, workflow: workflow)
        }
        try Task.checkCancellation()
        guard !interruptionRequested else { throw CancellationError() }
        let work = Task {
            try Task.checkCancellation()
            let observation = try await actions.observe(checkpoint)
            try await store.update(taskID) { state in try state.saveActions(observation) }
            try Task.checkCancellation()
            if observation.run?.status == "completed" {
                let final = try await actions.collect(observation)
                try await store.update(taskID) { state in try state.saveActions(final) }
                return final
            }
            return observation
        }
        observationTask = work
        return try await withTaskCancellationHandler {
            try await work.value
        } onCancel: {
            work.cancel()
        }
    }

    func retryActions(taskID: UUID, observationID: UUID, actions: AgentActionsReader) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        controlledTask = taskID
        defer {
            observationTask = nil
            controlledTask = nil
            interruptionRequested = false
            busy = false
        }
        let state = try await store.load(taskID)
        guard state.phase == .verifying,
              let old = state.actionsObservations?.first(where: { $0.id == observationID }),
              let attempt = old.run?.run_attempt else { throw AgentActionsError.denied }
        try await actions.authorizeRetry(old)
        try Task.checkCancellation()
        guard !interruptionRequested else { throw CancellationError() }
        let reservation = try await store.update(taskID) { state in
            try state.reserveActionsRetry(observationID, expectedAttempt: attempt)
        }
        try Task.checkCancellation()
        guard !interruptionRequested else { throw CancellationError() }
        let work = Task {
            try await actions.sendRetry(reservation)
            let observed = try await actions.observe(reservation)
            try await store.update(taskID) { state in try state.saveActions(observed) }
            return observed
        }
        observationTask = work
        _ = try await withTaskCancellationHandler {
            try await work.value
        } onCancel: {
            work.cancel()
        }
    }

    // Read-only reconciliation also works with a paused or stopped checkpoint.
    func reconcileActionsRetry(taskID: UUID, observationID: UUID, actions: AgentActionsReader) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        let state = try await store.load(taskID)
        guard let previous = state.actionsObservations?.first(where: { $0.id == observationID }),
              previous.retries?.contains(where: { $0.observedAttempt == nil }) == true else {
            throw AgentCoordinatorError.reconciliationRequired
        }
        let observed = try await actions.observe(previous)
        try Task.checkCancellation()
        try await store.update(taskID) { state in try state.saveActions(observed) }
    }

    func planningInput(taskID: UUID) async throws
        -> (instruction: AgentInstruction, requirements: Set<String>, sourcePaths: [String]) {
        let state = try await store.load(taskID)
        guard state.phase == .planning, state.workPlan == nil,
              let instruction = state.instruction, let authorization = state.autonomy else {
            throw AgentStateError.invalidTransition
        }
        let paths = try authorization.developmentPaths(for: instruction.requirements.filter {
            authorization.requirements.contains($0.id)
        })
        return (instruction, state.requirements, paths)
    }

    func roleTimeout(taskID: UUID) async throws -> Int? {
        try await store.load(taskID).executionSettings?.roleTimeoutSeconds
    }

    func answeredClarifications(taskID: UUID) async throws -> [AgentClarification] {
        let state = try await store.load(taskID)
        return (state.clarifications ?? []).filter { $0.answer != nil }
    }

    func saveRepairObservations(taskID: UUID, knowledge: AgentKnowledgeStore = .application) async {
        do {
            let task = try await store.load(taskID)
            try await knowledge.archiveRepairObservations(task)
        } catch {
            try? await store.update(taskID) {
                $0.recordFault(component: .knowledge, kind: .unavailable)
                if let fault = $0.faults?.last {
                    $0.finishFaultRecovery(fault.id, outcome: "Repair checkpoint retained without optional history")
                }
            }
        }
    }

    func acceptPlannerProposal(taskID: UUID, attemptID: UUID, writer: AgentGitWriter) async throws {
        let revision = try await writer.currentHEAD()
        try Task.checkCancellation()
        try await store.update(taskID) { state in
            try state.approvePlannerProposal(attemptID: attemptID, currentRevision: revision)
        }
    }

    // Called by the deterministic host policy after initial user authorization.
    func configureTaskExecution(taskID: UUID, settings: AgentExecutionSettings) async throws {
        try await store.update(taskID) { state in try state.configureExecution(settings) }
    }

    func authorizeTaskAutonomy(taskID: UUID, userAuthorization: AgentAutonomyAuthorization,
                               roleBudget: Int? = nil) async throws {
        try await store.update(taskID) { state in
            if let roleBudget { try state.configureRoleBudget(roleBudget) }
            try state.authorizeAutonomy(userAuthorization)
        }
    }

    func inspectAutonomousTask(taskID: UUID, revision: String, target: AgentFindingTarget) async throws
        -> (step: AgentAutonomousStep, workID: UUID?, requirements: Set<String>, evidenceReady: Bool, independent: Bool) {
        let state = try await store.load(taskID)
        let requirements = state.workPlan?.units.first { $0.id == state.activeWorkID }?.requirements ?? []
        let evidenceReady = !requirements.isEmpty && state.evidenceRevision == revision &&
            requirements.isSubset(of: Set(state.evidence.keys))
        return (try state.nextAutonomousStep(revision: revision, target: target), state.activeWorkID, requirements, evidenceReady, state.independentInvestigation == true)
    }

    func autonomousPlannerCandidate(taskID: UUID, attemptID: UUID) async throws -> AgentWorkPlan {
        let state = try await store.load(taskID)
        guard let plan = state.roleAttempts?.first(where: { $0.id == attemptID && $0.role == .planner })?.proposal?.workPlan else {
            throw AgentStateError.missingEvidence
        }
        return plan
    }

    func autonomousPatchCandidate(taskID: UUID, patchID: UUID) async throws -> AgentGitOperation {
        let state = try await store.load(taskID)
        guard let patch = state.patchReview?.patch, patch.id == patchID else {
            throw AgentStateError.staleApproval
        }
        return patch
    }

    func advanceAutonomousCheckpoint(taskID: UUID, step: AgentAutonomousStep, revision: String,
                                     target: AgentFindingTarget) async throws {
        try await store.update(taskID) { state in
            guard try state.nextAutonomousStep(revision: revision, target: target) == step else {
                throw AgentStateError.invalidTransition
            }
            switch step {
            case .startPlanning: try state.transition(to: .planning)
            case .startImplementation: try state.transition(to: .implementing)
            case .claimWork:
                guard try state.claimWork() != nil else { throw AgentStateError.invalidTransition }
            case .startVerification: try state.transition(to: .verifying)
            case .finishWork: try state.verifyActiveWork(revision: revision)
            case .nextWork: try state.beginNextWork()
            case .resumeAfterDiagnosis: try state.resumeAfterRepairDiagnosis(revision: revision, target: target)
            default: throw AgentStateError.invalidTransition
            }
        }
    }

    func recordAutonomousFault(taskID: UUID, component: AgentTaskFault.Component,
                               kind: AgentTaskFault.Kind, checkpointKind: AgentTaskFault.Kind? = nil) async throws {
        try await store.update(taskID) {
            $0.recordFault(component: component, kind: kind, checkpointKind: checkpointKind)
        }
    }

    func replanAfterAutonomousFailure(taskID: UUID, operationID: UUID, observationID: UUID,
                                      revision: String, target: AgentFindingTarget, failures: [AgentFailedCheck],
                                      diagnostics: [AgentFailureDiagnostic] = [],
                                      logFault: AgentTaskFault.Kind? = nil,
                                      allowAutomaticRepair: Bool = true) async throws {
        try await store.update(taskID) { state in
            try state.replanAfterFailedChecks(operationID: operationID, observationID: observationID,
                revision: revision, target: target, failures: failures, diagnostics: diagnostics,
                allowAutomaticRepair: allowAutomaticRepair)
            if let logFault {
                state.recordFault(component: .actions, kind: logFault)
                if let id = state.faults?.last?.id {
                    state.finishFaultRecovery(id, outcome: "Kept verified failure evidence without unavailable logs")
                }
            }
        }
    }

    func advanceAfterAutonomousVerification(taskID: UUID, operationID: UUID, revision: String,
                                           target: AgentFindingTarget, required: Set<String>) async throws {
        try await store.update(taskID) { state in
            guard try state.nextAutonomousStep(revision: revision, target: target) == .verify(operationID),
                  state.evidenceRevision == revision, !required.isEmpty,
                  required.isSubset(of: Set(state.evidence.keys)),
                  state.workPlan?.units.first(where: { $0.id == state.activeWorkID })?.requirements == required else {
                throw AgentStateError.missingEvidence
            }
            try state.transition(to: .reviewing)
        }
    }

    func acceptAutonomousPlannerProposal(taskID: UUID, attemptID: UUID, writer: AgentGitWriter,
                                         impact: AgentChangeImpact) async throws {
        let target = AgentFindingTarget(repository: writer.scope.repository, branch: writer.scope.branch)
        let revision = try await writer.currentHEAD()
        try Task.checkCancellation()
        try await store.update(taskID) { state in
            try state.acceptAutonomousPlan(attemptID: attemptID, currentRevision: revision, target: target, impact: impact)
        }
    }

    func writeAutonomously(taskID: UUID, writer: AgentGitWriter, expectedPatchID: UUID, problem: String,
                           attempt: AgentAttempt, impact: AgentChangeImpact) async throws {
        guard attempt == .repair || attempt == .alternativeRepair else { throw AgentCoordinatorError.denied }
        let state = try await store.load(taskID)
        guard let staged = state.patchReview?.patch, staged.id == expectedPatchID, let changes = staged.diff,
              writer.scope.repository == staged.repository, writer.scope.branch == staged.branch else {
            throw AgentStateError.staleApproval
        }
        // Reject an out-of-scope candidate before talking to GitHub.
        try state.requireAutonomousWrite(staged, impact: impact)
        let plan = try await writer.prepare(taskID: taskID, expectedHEAD: staged.expectedHEAD, changes: changes)
        let repair = AgentRepairIdentity(problem: problem, change: plan.editIdentity ?? plan.changeIdentity)
        try await run(taskID: taskID, role: .git, operation: .writeBranch, attempt: attempt,
                      repair: repair, plan: plan, automaticImpact: impact, expectedReviewID: expectedPatchID) { count in
            let oid = try await writer.send(plan)
            return Self.gitOutcome(plan, kind: attempt, count: count, commit: oid)
        }
    }

    func recordUserSpecificationApproval(taskID: UUID, approval: AgentSpecificationApproval) async throws {
        try await store.update(taskID) { state in try state.recordSpecificationApproval(approval) }
    }

    func writeWithSpecificationApproval(taskID: UUID, writer: AgentGitWriter, approvalID: UUID,
                                        problem: String, attempt: AgentAttempt) async throws {
        guard attempt == .repair || attempt == .alternativeRepair else { throw AgentCoordinatorError.denied }
        let state = try await store.load(taskID)
        guard let approval = state.specificationApproval, approval.id == approvalID,
              let staged = state.patchReview?.patch, staged.id == approval.patchID, let changes = staged.diff,
              writer.scope.repository == staged.repository, writer.scope.branch == staged.branch else {
            throw AgentStateError.staleApproval
        }
        let plan = try await writer.prepare(taskID: taskID, expectedHEAD: staged.expectedHEAD, changes: changes)
        let repair = AgentRepairIdentity(problem: problem, change: plan.editIdentity ?? plan.changeIdentity)
        try await run(taskID: taskID, role: .git, operation: .writeBranch, attempt: attempt,
                      repair: repair, plan: plan, specificationApprovalID: approvalID) { count in
            let oid = try await writer.send(plan)
            return Self.gitOutcome(plan, kind: attempt, count: count, commit: oid)
        }
    }

    func stagePatchForReview(taskID: UUID, writer: AgentGitWriter, expectedHEAD: String,
                             changes: [AgentGitFileChange]) async throws {
        let patch = try await writer.prepare(taskID: taskID, expectedHEAD: expectedHEAD, changes: changes)
        try Task.checkCancellation()
        try await store.update(taskID) { state in
            try state.stagePatchForReview(patch)
        }
    }

    func stageCoderProposal(taskID: UUID, writer: AgentGitWriter, expectedHEAD: String) async throws {
        let state = try await store.load(taskID)
        guard state.phase == .implementing, let workID = state.activeWorkID,
              let coder = state.latestCoder(workID: workID, revision: expectedHEAD),
              let edits = coder.proposal?.edits else { throw AgentStateError.missingEvidence }
        if state.independentInvestigation == true {
            guard let approval = state.approvedRepair, approval.revision == expectedHEAD,
                  let finding = state.findings.first(where: { $0.id == approval.findingID }),
                  edits.allSatisfy({ $0.path == finding.path }) else { throw AgentStateError.staleApproval }
        } else if let context = state.repairContext, context.workID == workID, context.revision == expectedHEAD {
            guard let plan = state.repairPlan(for: context), Set(edits.map(\.path)).isSubset(of: Set(plan.paths)) else {
                throw AgentStateError.staleApproval
            }
        }
        let patch = try await writer.prepareProposedEdits(taskID: taskID, expectedHEAD: expectedHEAD, edits: edits)
        try Task.checkCancellation()
        try await store.update(taskID) { state in
            try state.stagePatchForReview(patch, coderAttemptID: coder.id)
        }
    }

    func nativeRoleKnowledge(taskID: UUID, role: AgentRole, requirementIDs: Set<String>,
                             knowledge: AgentKnowledgeStore = .application) async throws -> AgentRoleKnowledgeContext {
        let state = try await store.load(taskID)
        guard let project = state.autonomy?.target.repository else { throw AgentKnowledgeError.invalidEntry }
        let mandatory = try AgentRoleKnowledgeContext.mandatoryContext(from: state.instruction, required: state.requirements)
        let query = (state.instruction?.requirements ?? []).filter { requirementIDs.contains($0.id) }
            .map(\.description).joined(separator: "\n")
        let optional: [AgentRoleKnowledgeContext.Reference]
        do {
            let index = try await knowledge.index()
            optional = try AgentRoleKnowledgeContext.optionalContext(index: index, query: query, project: project,
                role: role, projectID: state.instruction?.source?.project?.id)
        } catch {
            try Task.checkCancellation()
            // The mandatory source is already validated. Record optional-search degradation and keep it.
            try await store.update(taskID) { state in
                state.recordFault(component: .knowledge, kind: .unavailable)
                if let id = state.faults?.last?.id {
                    state.finishFaultRecovery(id, outcome: "continued with mandatory requirements")
                }
            }
            optional = []
        }
        return AgentRoleKnowledgeContext(mandatory: mandatory, optional: optional)
    }

    func autonomousRepairPlannerInput(taskID: UUID, target: AgentFindingTarget, revision: String) async throws
        -> (AgentRepairContext, AgentBoundRoleResponse, [AgentInstruction.Requirement], [String]) {
        let state = try await store.load(taskID)
        guard try state.nextAutonomousStep(revision: revision, target: target) == .planRepair,
              let repair = state.repairContext, let diagnosis = state.repairDiagnosis(for: repair),
              let instruction = state.instruction, let unit = state.workPlan?.units.first(where: { $0.id == repair.workID }) else {
            throw AgentStateError.missingEvidence
        }
        let authorization = try state.validateAutonomousTarget(target)
        let requirements = instruction.requirements.filter { unit.requirements.contains($0.id) }
        let paths = try authorization.developmentPaths(for: requirements)
        return (repair, diagnosis, requirements, paths)
    }

    func autonomousDebuggerInput(taskID: UUID, writer: AgentGitWriter, revision: String) async throws
        -> (AgentRepairContext, [AgentRepairContext], [AgentInstruction.Requirement], [AgentCoderSourceFile]) {
        let state = try await store.load(taskID)
        let target = AgentFindingTarget(repository: writer.scope.repository, branch: writer.scope.branch)
        let authorization = try state.validateAutonomousTarget(target)
        guard try state.nextAutonomousStep(revision: revision, target: target) == .diagnose,
              let context = state.repairContext, let instruction = state.instruction,
              let unit = state.workPlan?.units.first(where: { $0.id == context.workID }) else {
            throw AgentStateError.missingEvidence
        }
        let requirements = instruction.requirements.filter { unit.requirements.contains($0.id) }
        let paths = try authorization.developmentPaths(for: requirements)
        let files = try await writer.coderSources(paths: paths, expectedHEAD: revision)
        let history = (state.previousRepairs ?? []).filter { $0.workID == context.workID }
        return (context, history, requirements, files)
    }

    func autonomousRoleInput(taskID: UUID, writer: AgentGitWriter, revision: String,
                             paths: [String]) async throws -> (source: [AgentCoderSourceFile], requirements: [AgentInstruction.Requirement], repair: AgentRepairContext?, diagnosis: AgentBoundRoleResponse?, plan: AgentRepairPlan?) {
        let state = try await store.load(taskID)
        guard let role = try state.nextImplementationRole(revision: revision),
              let unit = state.workPlan?.units.first(where: { $0.id == state.activeWorkID }) else {
            throw AgentStateError.invalidTransition
        }
        let target = AgentFindingTarget(repository: writer.scope.repository, branch: writer.scope.branch)
        let authorization = try state.validateExecutionTarget(target, revision: revision)
        guard unit.requirements.isSubset(of: authorization.requirements), let instruction = state.instruction else {
            throw AgentStateError.staleApproval
        }
        let required = instruction.requirements.filter { unit.requirements.contains($0.id) }
        guard Set(required.map(\.id)) == unit.requirements else { throw AgentStateError.missingEvidence }
        let diagnosis = state.repairContext.flatMap(state.repairDiagnosis(for:))
        let plan = state.repairContext.flatMap(state.repairPlan(for:))
        if role != .coder { return ([], required, state.repairContext, diagnosis, plan) }
        // Caller-selected paths are restricted by both the original instruction and initial authorization.
        let approvedPath = state.approvedRepair.flatMap { approval in
            state.findings.first(where: { $0.id == approval.findingID })?.path
        }
        let unitPaths = Set(try authorization.developmentPaths(for: required))
        let selected = paths.filter {
            unitPaths.contains($0) &&
                (state.independentInvestigation == true ? $0 == approvedPath : (plan?.paths.contains($0) ?? true))
        }
        guard !selected.isEmpty, selected.allSatisfy(authorization.allows) else {
            throw AgentStateError.staleApproval
        }
        let source = try await writer.coderSources(paths: selected, expectedHEAD: revision)
        return (source, required, state.repairContext, diagnosis, plan)
    }

    func implementationRoleContext(taskID: UUID, revision: String) async throws
        -> (role: AgentRole, unit: AgentWorkPlan.Unit, proposals: [AgentBoundRoleResponse],
            evidence: Set<String>, patch: AgentGitOperation?)? {
        let state = try await store.load(taskID)
        guard let role = try state.nextImplementationRole(revision: revision),
              let unit = state.workPlan?.units.first(where: { $0.id == state.activeWorkID }) else { return nil }
        let staged = role == .coder ? state.reviewRevision.flatMap {
            $0.workID == unit.id && $0.patch.expectedHEAD == revision ? $0 : nil
        } : state.currentPatchReview(revision: revision)
        let proposals = (state.roleAttempts ?? []).filter {
            $0.workID == unit.id && $0.revision == revision && $0.result == .proposed &&
            ($0.id == staged?.coderAttemptID || ($0.patchID != nil && $0.patchID == staged?.patch.id))
        }.compactMap(\.proposal)
        let current = state.evidenceRevision == revision ? Array(state.evidence.values) : []
        let evidence = Set(current + state.history.filter { $0.revision == revision }.flatMap(\.evidence))
            .union(state.repairContext?.evidenceReferences ?? [])
        return (role, unit, proposals, evidence, staged?.patch)
    }

    // Only a trusted host supplies the local model adapter and the already verified revision.
    func executeRole(taskID: UUID, workID: UUID, role: AgentRole, revision: String, phase: AgentPhase,
                     requirements: Set<String>, followSchedule: Bool = false, patchID: UUID? = nil,
                     generate: @escaping @Sendable () async throws -> AgentBoundRoleResponse) async throws -> AgentBoundRoleResponse {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        controlledTask = taskID
        defer {
            roleTask = nil
            controlledTask = nil
            interruptionRequested = false
            busy = false
        }
        let lease = try await store.acquireRoleLease(taskID)
        defer { withExtendedLifetime(lease) {} }
        try Task.checkCancellation()
        let reservation = try await store.update(taskID) { state in
            if followSchedule, try state.nextImplementationRole(revision: revision) != role {
                throw AgentStateError.invalidTransition
            }
            if followSchedule, role == .reviewer || role == .guardian, patchID == nil {
                throw AgentStateError.staleApproval
            }
            return try state.reserveRole(role, workID: workID, revision: revision, expectedPhase: phase,
                                         requirementIDs: requirements, patchID: patchID)
        }
        do {
            try Task.checkCancellation()
            guard !interruptionRequested else { throw CancellationError() }
            let work = Task { try await generate() }
            roleTask = work
            let proposal = try await withTaskCancellationHandler {
                try await work.value
            } onCancel: {
                work.cancel()
            }
            try Task.checkCancellation()
            guard !interruptionRequested else { throw CancellationError() }
            try await store.update(taskID) { state in
                try state.finishRole(reservation.id, result: .proposed, proposal: proposal)
            }
            return proposal
        } catch {
            let result: AgentRoleAttemptRecord.Result = error is CancellationError ? .interrupted : .rejected
            let roleKind = AgentTaskFault.classify(error)
            do {
                try await store.update(taskID) { state in
                    try state.finishRole(reservation.id, result: result)
                }
            } catch {
                throw AgentRoleCheckpointFailure(role: role, roleKind: roleKind,
                                                 checkpointKind: AgentTaskFault.classify(error))
            }
            throw error
        }
    }

    // Discovery is repeated immediately before reservation. Once reserved, even an
    // unknown network outcome is reconciled without submitting a second request.
    func dispatchActionsIfNeeded(taskID: UUID, observationID: UUID, actions: AgentActionsReader) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        controlledTask = taskID
        defer {
            observationTask = nil
            controlledTask = nil
            interruptionRequested = false
            busy = false
        }
        let state = try await store.load(taskID)
        guard state.phase == .verifying,
              let prior = state.actionsObservations?.first(where: { $0.id == observationID }),
              prior.dispatchIntent == nil else { throw AgentActionsError.denied }
        let current = try await actions.observe(prior)
        if current.run != nil {
            try await store.update(taskID) { state in try state.saveActions(current) }
            return
        }
        try await actions.authorizeDispatch(current)
        try Task.checkCancellation()
        guard !interruptionRequested else { throw CancellationError() }
        let intent = try await store.update(taskID) { state in try state.reserveActionsDispatch(observationID) }
        try Task.checkCancellation()
        guard !interruptionRequested else { throw CancellationError() }
        let work = Task {
            try await actions.sendDispatch(intent)
            return intent
        }
        observationTask = work
        _ = try await withTaskCancellationHandler {
            try await work.value
        } onCancel: {
            work.cancel()
        }
    }

    func reconcileActionsDispatch(taskID: UUID, observationID: UUID, actions: AgentActionsReader) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        let state = try await store.load(taskID)
        guard let prior = state.actionsObservations?.first(where: { $0.id == observationID }),
              prior.dispatchIntent != nil, prior.run == nil else { throw AgentCoordinatorError.reconciliationRequired }
        let observed = try await actions.observe(prior)
        try Task.checkCancellation()
        try await store.update(taskID) { state in try state.saveActions(observed) }
    }

    func verifyActions(taskID: UUID, actions: AgentActionsReader, runID: Int, workflow: Int,
                       revision: String, requirements: [String: AgentActionsReader.Requirement],
                       finalAudit: Bool) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        controlledTask = taskID
        interruptionRequested = false
        defer {
            controlledTask = nil
            interruptionRequested = false
            busy = false
        }
        guard revision.utf8.count == 40,
              revision.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            throw AgentCoordinatorError.denied
        }
        let lease = try await store.acquireRoleLease(taskID)
        defer { withExtendedLifetime(lease) {} }
        let kind: AgentAttempt = finalAudit ? .finalAudit : .audit
        try await store.update(taskID) { state in
            guard Set(requirements.keys).isSubset(of: state.requirements.union(state.instruction?.requirements.map(\.id) ?? [])) else {
                throw AgentCoordinatorError.denied
            }
            try state.reserveReadOnlyActionsAudit(kind: kind, revision: revision)
        }
        let evidence: [String: String]
        do {
            evidence = try await actions.evidence(runID: runID, workflow: workflow, revision: revision,
                                                  requirements: requirements)
            try Task.checkCancellation()
            guard !interruptionRequested else { throw CancellationError() }
        } catch {
            _ = try await store.update(taskID) { try $0.finishReadOnlyActionsAudit(evidence: nil) }
            throw error
        }
        let accepted = try await store.update(taskID) { try $0.finishReadOnlyActionsAudit(evidence: evidence) }
        guard accepted else { throw CancellationError() }
    }

    func execute(taskID: UUID, role: AgentRole, operation: AgentOperation,
                 attempt: AgentAttempt, repair: AgentRepairIdentity? = nil,
                 perform: @escaping @Sendable () async throws -> AgentHistoryEntry) async throws {
        guard operation != .writeBranch, operation != .triggerCI else { throw AgentCoordinatorError.denied }
        try await run(taskID: taskID, role: role, operation: operation, attempt: attempt, repair: repair) { _ in
            try await perform()
        }
    }

    func startInvestigation(taskID: UUID) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        try await store.update(taskID) { state in
            try state.startIndependentInvestigation()
        }
    }

    func refreshIndependentDiagnostics(taskID: UUID, writer: AgentGitWriter, actions: AgentActionsReader) async throws -> Int {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        let state = try await store.load(taskID)
        let revision = try await writer.currentHEAD()
        let target = AgentFindingTarget(repository: writer.scope.repository, branch: writer.scope.branch)
        let context = try state.independentDiagnosticContext(target: target, revision: revision)
        guard let authorization = state.autonomy,
              let observation = state.actionsObservations?.first(where: {
                  $0.gitOperationID == context.operationID && $0.revision == revision &&
                  $0.run?.id == context.runID && $0.run?.run_attempt == context.runAttempt
              }),
              let run = observation.run, await actions.allowsMonitoring(target: target, workflow: observation.workflow) else {
            throw AgentStateError.missingEvidence
        }
        let approved = try authorization.developmentPaths(declared: Set(state.instruction?.requirements.flatMap(\.paths) ?? []))
        let logs = try await actions.collectFailureDiagnostics(failures: context.failures, run: run,
            workflow: observation.workflow, revision: revision, allowedPaths: Set(approved),
            observedJobs: observation.jobs ?? [])
        guard logs.logsRead > 0 else { throw AgentActionsError.denied }
        guard try await writer.currentHEAD() == revision else { throw AgentStateError.staleApproval }
        try Task.checkCancellation()
        return try await store.update(taskID) {
            try $0.mergeIndependentDiagnostics(logs.diagnostics, for: context, target: target)
        }
    }

    func saveIndependentCandidate(taskID: UUID, writer: AgentGitWriter, actions: AgentActionsReader,
                                  selecting selected: AgentFailureDiagnostic? = nil) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        controlledTask = taskID
        interruptionRequested = false
        defer {
            controlledTask = nil
            interruptionRequested = false
            busy = false
        }
        let state = try await store.load(taskID)
        let revision = try await writer.currentHEAD()
        let target = AgentFindingTarget(repository: writer.scope.repository, branch: writer.scope.branch)
        let context = try state.independentDiagnosticContext(target: target, revision: revision)
        guard let observation = state.actionsObservations?.first(where: {
            $0.gitOperationID == context.operationID && $0.run?.id == context.runID && $0.revision == revision
        }), await actions.allowsMonitoring(target: target, workflow: observation.workflow) else {
            throw AgentStateError.missingEvidence
        }
        let diagnostics = state.independentDiagnostics
        guard let diagnostic = selected ?? diagnostics.first, diagnostics.contains(diagnostic),
              let file = try await writer.coderSources(paths: [diagnostic.path], expectedHEAD: revision).first,
              let text = file.text else { throw AgentStateError.missingEvidence }
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        guard (1...lines.count).contains(diagnostic.line) else { throw AgentStateError.missingEvidence }
        let line = lines[diagnostic.line - 1]
        guard !AgentRoleKnowledgeContext.containsCredentialMarker(line) else {
            throw AgentStateError.missingEvidence
        }
        let replayed = try await actions.replayFailureDiagnostic(diagnostic, context: context, workflow: observation.workflow)
        guard try await writer.currentHEAD() == revision else { throw AgentStateError.staleApproval }
        try Task.checkCancellation()
        guard !interruptionRequested else { throw CancellationError() }
        try await store.update(taskID) { state in
            try state.saveIndependentCandidate(target: target, revision: revision, diagnostic: diagnostic, sourceLine: line, replayed: replayed)
        }
    }

    func approveRepair(taskID: UUID, finding: AgentFinding, approval: AgentRepairApproval,
                       writer: AgentGitWriter) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        let revision = try await writer.currentHEAD()
        let target = AgentFindingTarget(repository: writer.scope.repository, branch: writer.scope.branch)
        try Task.checkCancellation()
        try await store.update(taskID) { state in
            try state.approveRepair(approval, finding: finding, currentRevision: revision, currentTarget: target)
        }
    }

    func write(taskID: UUID, writer: AgentGitWriter, expectedHEAD: String, changes: [AgentGitFileChange],
               problem: String, attempt: AgentAttempt) async throws {
        guard attempt == .repair || attempt == .alternativeRepair else { throw AgentCoordinatorError.denied }
        let plan = try await writer.prepare(taskID: taskID, expectedHEAD: expectedHEAD, changes: changes)
        let repair = AgentRepairIdentity(problem: problem, change: plan.editIdentity ?? plan.changeIdentity)
        try await run(taskID: taskID, role: .git, operation: .writeBranch, attempt: attempt,
                      repair: repair, plan: plan) { count in
            let oid = try await writer.send(plan)
            return Self.gitOutcome(plan, kind: attempt, count: count, commit: oid)
        }
    }

    func reconcileGit(taskID: UUID, operationID: UUID, writer: AgentGitWriter) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        let state = try await store.load(taskID)
        guard let plan = state.gitOperations?.first(where: { $0.id == operationID && $0.commit == nil }),
              let kind = plan.attemptKind, let count = plan.attemptNumber else {
            throw AgentCoordinatorError.reconciliationRequired
        }
        let oid = try await writer.reconcile(plan)
        try await store.update(taskID) { state in
            try state.confirmGitOperation(plan.id, commit: oid)
            try state.recordOutcome(Self.gitOutcome(plan, kind: kind, count: count, commit: oid))
        }
    }

    func preparePullRequest(taskID: UUID, target: AgentFindingTarget,
                            remote: AgentGitHubWriteRemote) async throws -> AgentPullRequestIntent {
        let state = try await store.load(taskID)
        guard state.pullRequest == nil else { throw AgentStateError.pendingAttempt }
        let revision = try state.verifiedCompletionRevision(target: target)
        let current = try await remote.target()
        guard current.repository == target.repository, current.head == revision, current.canWrite,
              AgentGitScope.validPath(current.defaultBranch), current.defaultBranch != target.branch else {
            throw AgentGitWriteError.targetMismatch
        }
        return AgentPullRequestIntent(id: UUID(), taskID: taskID, target: target,
                                      base: current.defaultBranch, revision: revision)
    }

    func submitPullRequest(_ intent: AgentPullRequestIntent, remote: AgentGitHubWriteRemote) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        var checkpoint = try await store.load(intent.taskID)
        try checkpoint.reservePullRequest(intent)
        try await remote.validatePullRequestTarget(intent)
        guard try await remote.pullRequests(intent, state: "open").isEmpty else {
            throw AgentGitWriteError.unresolved
        }
        try Task.checkCancellation()
        try await store.update(intent.taskID) { try $0.reservePullRequest(intent) }
        let number = try await remote.sendPullRequest(intent)
        try await store.update(intent.taskID) { try $0.confirmPullRequest(intent, number: number) }
    }

    func reconcilePullRequest(taskID: UUID, remote: AgentGitHubWriteRemote) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        guard let intent = try await store.load(taskID).pullRequest, intent.number == nil else {
            throw AgentCoordinatorError.reconciliationRequired
        }
        let number = try await remote.reconcilePullRequest(intent)
        try await store.update(taskID) { try $0.confirmPullRequest(intent, number: number) }
    }

    private static func gitOutcome(_ plan: AgentGitOperation, kind: AgentAttempt, count: Int,
                                   commit: String) -> AgentHistoryEntry {
        AgentHistoryEntry(kind: kind, attempt: count, revision: commit, summary: "GitHub commit verified",
                          outcome: "committed", evidence: [plan.marker])
    }

    private func run(taskID: UUID, role: AgentRole, operation: AgentOperation,
                     attempt: AgentAttempt, repair: AgentRepairIdentity?, plan: AgentGitOperation? = nil,
                     automaticImpact: AgentChangeImpact? = nil, expectedReviewID: UUID? = nil,
                     specificationApprovalID: UUID? = nil, perform: @escaping @Sendable (Int) async throws -> AgentHistoryEntry) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        controlledTask = taskID
        defer {
            operationTask = nil
            controlledTask = nil
            interruptionRequested = false
            busy = false
        }
        try Task.checkCancellation()
        let count = try await store.update(taskID) { state in
            guard AgentPermission.allows(operation, role: role, phase: state.phase) else {
                throw AgentCoordinatorError.denied
            }
            if state.workPlan != nil, operation == .writeBranch || operation == .proposePatch,
               state.activeWorkID == nil { throw AgentCoordinatorError.denied }
            if let plan {
                if state.independentInvestigation == true {
                    try state.validateIndependentWrite(plan)
                } else if let specificationApprovalID {
                    try state.consumeSpecificationApproval(specificationApprovalID, patch: plan)
                } else if let automaticImpact {
                    guard let expectedReviewID, state.currentPatchReview(revision: plan.expectedHEAD)?.patch.id == expectedReviewID else {
                        throw AgentStateError.staleApproval
                    }
                    try state.requireAutonomousWrite(plan, impact: automaticImpact)
                } else if state.workPlan != nil {
                    try state.requireReviewedPatch(plan)
                }
                if state.independentInvestigation == true, state.approvedRepairTarget == nil {
                    throw AgentStateError.staleApproval
                }
                // A task with initial automatic authorization cannot bypass that boundary by
                // using the legacy write path. Independent repair uses its scoped approval.
                if state.autonomy != nil, automaticImpact == nil, specificationApprovalID == nil,
                   state.independentInvestigation != true {
                    throw AgentStateError.staleApproval
                }
            }
            if let plan, let target = state.approvedRepairTarget {
                guard target.repository == plan.repository, target.branch == plan.branch,
                      state.approvedRepair?.revision == plan.expectedHEAD else {
                    throw AgentStateError.staleApproval
                }
            }
            try state.beginAttempt(attempt, repair: repair)
            let count = state.attempts[attempt, default: 0]
            if var plan {
                try plan.bindAttempt(attempt, count: count, workID: state.activeWorkID)
                try state.reserveGitOperation(plan)
            }
            return count
        }
        // A cancellation after this checkpoint leaves a pending attempt for reconciliation.
        try Task.checkCancellation()
        guard !interruptionRequested else { throw CancellationError() }
        let work = Task {
            try Task.checkCancellation()
            return try await perform(count)
        }
        operationTask = work
        let outcome = try await withTaskCancellationHandler {
            try await work.value
        } onCancel: {
            work.cancel()
        }
        guard outcome.kind == attempt, outcome.attempt == count else { throw AgentCoordinatorError.reconciliationRequired }
        try await store.update(taskID) { state in
            if let plan { try state.confirmGitOperation(plan.id, commit: outcome.revision) }
            try state.recordOutcome(outcome)
        }
    }
}
