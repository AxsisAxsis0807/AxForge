import Foundation

enum AgentAttempt: String, Codable, CaseIterable, Sendable {
    case audit, finalAudit, repair, alternativeRepair, transientCI
}

enum AgentStateError: Error {
    case invalidTransition, invalidBudget, missingEvidence, exhausted, staleApproval, pendingAttempt, duplicateRepair
}

struct AgentRepairIdentity: Codable, Sendable {
    let problem: String
    let change: String
}

struct AgentActionsAuditReservation: Codable, Sendable {
    let kind: AgentAttempt
    let attempt: Int
    let revision: String
}

struct AgentClarification: Codable, Identifiable, Sendable {
    let id: UUID
    let revision: String
    let question: String
    var answer: String?

    static func validQuestions(_ values: [String]) -> Bool {
        (1...8).contains(values.count) && Set(values).count == values.count && values.allSatisfy {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.utf8.count <= 2_048 &&
            !AgentRoleKnowledgeContext.containsCredentialMarker($0)
        }
    }
}

struct AgentTaskState: Codable {
    let id: UUID
    let requirements: Set<String>
    let limits: [AgentAttempt: Int]
    private(set) var phase: AgentPhase = .queued
    private(set) var attempts: [AgentAttempt: Int] = [:]
    private(set) var evidence: [String: String] = [:]
    private(set) var history: [AgentHistoryEntry] = []
    private(set) var findings: [AgentFinding] = []
    // Optional for checkpoints written before revision-bound evidence was introduced.
    private(set) var evidenceRevision: String?
    private var repairs: [AgentRepairIdentity]?
    private(set) var gitOperations: [AgentGitOperation]?
    private(set) var pullRequest: AgentPullRequestIntent?
    private(set) var isolatedEvidence: [AgentIsolatedEvidence]?
    private(set) var readOnlyActionsAudit: AgentActionsAuditReservation?
    private(set) var actionsObservations: [AgentActionsObservation]?
    private(set) var ipaBuildObservation: AgentActionsObservation?
    private(set) var instruction: AgentInstruction?
    private(set) var workPlan: AgentWorkPlan?
    private(set) var clarifications: [AgentClarification]?
    private(set) var repairContext: AgentRepairContext?
    private(set) var previousRepairs: [AgentRepairContext]?
    private(set) var autonomy: AgentAutonomyAuthorization?
    private(set) var executionSettings: AgentExecutionSettings?
    private(set) var faults: [AgentTaskFault]?
    private(set) var specificationApproval: AgentSpecificationApproval?
    private(set) var independentInvestigation: Bool?
    private(set) var independentRoleStart: Int?
    private var independentInvestigationID: UUID?
    private var independentFindingStart: Int?
    private var runtimeReproductionRequests: [AgentRuntimeReproductionRequest]?
    private(set) var patchReview: AgentPatchReview?
    private(set) var reviewRevision: AgentPatchReview?
    private(set) var activeWorkID: UUID?
    private(set) var verifiedWork: [UUID: AgentWorkVerification]?
    private(set) var roleBudget: Int?
    private(set) var roleAttempts: [AgentRoleAttemptRecord]?
    private(set) var approvedRepair: AgentRepairApproval?
    private(set) var approvedRepairTarget: AgentFindingTarget?
    private(set) var stopReason: String?
    private(set) var resumePhase: AgentPhase?

    init(id: UUID = UUID(), requirements: Set<String>, limits: [AgentAttempt: Int]) throws {
        guard !requirements.isEmpty,
              AgentAttempt.allCases.allSatisfy({ (limits[$0] ?? 0) > 0 }) else {
            throw AgentStateError.invalidBudget
        }
        self.id = id
        self.requirements = requirements
        self.limits = limits
    }

    private var hasPendingAttempt: Bool {
        roleAttempts?.contains(where: { $0.result == .pending }) == true ||
        gitOperations?.contains(where: { $0.commit == nil }) == true ||
        actionsObservations?.contains(where: { ($0.dispatchIntent != nil && $0.run == nil) ||
            $0.retries?.contains(where: { $0.observedAttempt == nil }) == true }) == true ||
        attempts.contains { kind, count in
            count > 0 && !history.contains { $0.kind == kind && $0.attempt == count }
        }
    }

    mutating func bindInstruction(_ instruction: AgentInstruction) throws {
        guard phase == .queued || phase == .planning, self.instruction == nil else {
            throw AgentStateError.invalidTransition
        }
        try instruction.validate(expectedMandatory: requirements)
        self.instruction = instruction
    }

    mutating func installWorkPlan(_ plan: AgentWorkPlan) throws {
        guard autonomy == nil else { throw AgentStateError.staleApproval }
        try storeWorkPlan(plan)
    }

    private mutating func storeWorkPlan(_ plan: AgentWorkPlan) throws {
        guard phase == .planning, !hasPendingAttempt, workPlan == nil else {
            throw AgentStateError.invalidTransition
        }
        let known = Set(instruction?.requirements.map(\.id) ?? Array(requirements))
        try plan.validate(required: requirements, known: known)
        workPlan = plan
    }

    mutating func recordFault(component: AgentTaskFault.Component, kind: AgentTaskFault.Kind,
                             checkpointKind: AgentTaskFault.Kind? = nil) {
        let pendingGit = (gitOperations ?? []).filter { $0.commit == nil }.map(\.id)
        let observations = actionsObservations ?? []
        let pendingRetries = observations.flatMap { $0.retries ?? [] }
            .filter { $0.observedAttempt == nil }.map(\.id)
        let pendingDispatches = observations.filter { $0.run == nil }
            .compactMap { $0.dispatchIntent?.id }
        let pendingCI = pendingRetries + pendingDispatches
        let pendingRoles = (roleAttempts ?? []).filter { $0.result == .pending }.map(\.id)
        let recovery: AgentTaskFault.Recovery
        if !pendingGit.isEmpty || !pendingCI.isEmpty { recovery = .reconcileRemote }
        else if component == .actions || component == .tester { recovery = .waitForVerification }
        else if component == .inference { recovery = .inspectModel }
        else if kind == .deniedOrLimited { recovery = .inspectConfiguration }
        else { recovery = .resumeFromCheckpoint }
        let incident = AgentTaskFault(id: UUID(), time: Date(), taskID: id, component: component, phase: phase,
                                      kind: kind, checkpointKind: checkpointKind, candidateCause: nil,
                                      confirmedCause: nil, affectedWorkID: activeWorkID,
                                      relatedFiles: patchReview?.patch.changes.map(\.path) ?? [],
                                      availableFunctions: ["saved task browsing", "diagnostics", "settings"],
                                      lastVerifiedRevision: evidenceRevision,
                                      pendingOperationIDs: pendingGit + pendingCI + pendingRoles, recovery: recovery,
                                      recoveryAttempts: 0,
                                      recoveryResult: nil, resumePhase: resumePhase ?? phase)
        faults = (faults ?? []) + [incident]
    }

    mutating func beginFaultRecovery() -> UUID? {
        guard var records = faults, let index = records.lastIndex(where: { $0.recoveryResult == nil }) else { return nil }
        records[index].recoveryAttempts += 1
        let id = records[index].id
        faults = records
        return id
    }

    mutating func finishFaultRecovery(_ id: UUID, outcome: String) {
        guard var records = faults, let index = records.firstIndex(where: { $0.id == id }) else { return }
        records[index].recoveryResult = outcome
        faults = records
    }

    mutating func configureExecution(_ settings: AgentExecutionSettings) throws {
        guard let autonomy, settings.resolveChecks(for: autonomy.requirements) != nil, phase == .queued,
              !hasPendingAttempt else { throw AgentStateError.invalidTransition }
        executionSettings = settings
    }

    func nextAutonomousStep(revision: String, target: AgentFindingTarget) throws -> AgentAutonomousStep {
        _ = try validateExecutionTarget(target, revision: revision)
        guard [.queued, .planning, .implementing, .verifying, .reviewing, .investigating].contains(phase) else { return .inactive }
        if hasPendingAttempt { return .waitingForReconciliation }
        let currentOperation = gitOperations?.last {
            $0.workID != nil && $0.workID == activeWorkID &&
            $0.repository == target.repository && $0.branch == target.branch && $0.commit == revision
        }
        switch phase {
        case .queued:
            guard instruction != nil, roleBudget != nil else { throw AgentStateError.invalidTransition }
            return .startPlanning
        case .planning:
            if workPlan != nil { return .startImplementation }
            if clarifications?.contains(where: { $0.answer == nil }) == true { return .waitingForClarification }
            let planner = roleAttempts?.last {
                $0.role == .planner && $0.revision == revision && $0.result == .proposed && $0.proposal?.workPlan != nil
            }
            return planner.map { .acceptPlan($0.id) } ?? .proposePlan
        case .implementing:
            guard let workID = activeWorkID else { return .claimWork }
            if let currentOperation, currentOperation.id != repairContext?.operationID {
                return .startVerification(currentOperation.id)
            }
            // During an approved repair cycle the failed commit is the new base revision.
            if repairContext?.revision != revision,
               gitOperations?.contains(where: { $0.workID == workID && $0.commit != nil }) == true {
                return .waitingForReconciliation
            }
            if let role = try nextImplementationRole(revision: revision) { return .runRole(role) }
            if let patch = currentPatchReview(revision: revision)?.patch {
                return (try? requireReviewedPatch(patch)) != nil ? .write(patch.id) : .waitingForReview
            }
            return .stageCoder
        case .verifying:
            guard let currentOperation else { return .waitingForReconciliation }
            return .verify(currentOperation.id)
        case .investigating:
            guard let repairContext, repairContext.revision == revision,
                  repairContext.workID == activeWorkID else { return .inactive }
            guard repairDiagnosis(for: repairContext) != nil else { return .diagnose }
            return repairPlan(for: repairContext) != nil ? .resumeAfterDiagnosis : .planRepair
        case .reviewing:
            if activeWorkID != nil {
                return currentOperation != nil ? .finishWork : .waitingForReconciliation
            }
            if independentInvestigation == true { return .readyForFinalAudit }
            let finished = Set(verifiedWork?.keys.map { $0 } ?? [])
            return workPlan?.next(after: finished) != nil ? .nextWork : .readyForFinalAudit
        default:
            return .inactive
        }
    }

    mutating func replanAfterFailedChecks(operationID: UUID, observationID: UUID, revision: String,
                                          target: AgentFindingTarget, failures: [AgentFailedCheck],
                                          diagnostics: [AgentFailureDiagnostic] = [],
                                          allowAutomaticRepair: Bool = true) throws {
        guard try nextAutonomousStep(revision: revision, target: target) == .verify(operationID),
              let workID = activeWorkID, let unit = workPlan?.units.first(where: { $0.id == workID }),
              let observation = actionsObservations?.first(where: { $0.id == observationID }),
              observation.gitOperationID == operationID, observation.revision == revision,
              let run = observation.run, run.status == "completed", run.conclusion == "failure",
              let jobs = observation.jobs, (!failures.isEmpty || !allowAutomaticRepair),
              Set(failures.map(\.requirement)).isSubset(of: unit.requirements),
              repairContext?.operationID != operationID else { throw AgentStateError.missingEvidence }
        for failure in failures {
            guard let job = jobs.first(where: { $0.id == failure.jobID && $0.name == failure.jobName }),
                  job.head_sha == revision, job.run_id == run.id, job.conclusion == "failure",
                  job.steps?.contains(where: {
                      $0.number == failure.step && $0.name == failure.stepName && $0.conclusion == "failure"
                  }) == true else { throw AgentStateError.missingEvidence }
        }
        guard let applied = gitOperations?.first(where: { $0.id == operationID }),
              let authorization = autonomy,
              diagnostics.allSatisfy({ authorization.allows($0.path) }) else {
            throw AgentStateError.missingEvidence
        }
        let previous = repairContext
        let symptoms = Set(diagnostics.map { "\($0.path):\($0.category):\($0.signature)" })
        let prior = Set(previous?.diagnostics?.map { "\($0.path):\($0.category):\($0.signature)" } ?? [])
        let unchanged: Bool? = symptoms.isEmpty || prior.isEmpty ? nil : symptoms == prior
        let mandatoryJobs = Set(failures.map(\.jobID))
        let additionalJobs = jobs.filter {
            $0.head_sha == revision && $0.run_id == run.id && $0.status == "completed" &&
            $0.conclusion == "failure" && !mandatoryJobs.contains($0.id)
        }.map(\.id).sorted()
        guard !failures.isEmpty || !additionalJobs.isEmpty else { throw AgentStateError.missingEvidence }
        if let previous { previousRepairs = (previousRepairs ?? []) + [previous] }
        repairContext = AgentRepairContext(workID: workID, operationID: operationID, runID: run.id,
                                          runAttempt: run.run_attempt, revision: revision, failures: failures,
                                          additionalFailedJobIDs: additionalJobs,
                                          diagnostics: diagnostics, patchIdentity: applied.changeIdentity,
                                          editIdentity: applied.editIdentity, symptomsUnchanged: unchanged)
        if !allowAutomaticRepair {
            phase = .blocked
            stopReason = "CI failed without a verified mandatory step failure. Review the saved jobs before approving a repair."
            return
        }
        let sameRepair = (previousRepairs ?? []).contains {
            $0.workID == workID && $0.editIdentity != nil && $0.editIdentity == applied.editIdentity &&
            $0.diagnostics?.isEmpty == false &&
            Set(($0.diagnostics ?? []).map { "\($0.path):\($0.category):\($0.signature)" }) == symptoms
        }
        if sameRepair || attempts[.repair, default: 0] >= limits[.repair, default: 0] {
            phase = .blocked
            stopReason = sameRepair ? "Repeated diagnostic evidence and equivalent repair" : "Repair budget exhausted after CI failure"
            return
        }
        evidence.removeAll()
        evidenceRevision = nil
        patchReview = nil
        specificationApproval = nil
        phase = .investigating
    }

    func repairDiagnosis(for context: AgentRepairContext) -> AgentBoundRoleResponse? {
        (roleAttempts ?? []).last {
            $0.role == .debugger && $0.workID == context.workID && $0.revision == context.revision &&
            $0.result == .proposed && $0.proposal?.evidenceReferences.contains(where: context.evidenceReferences.contains) == true &&
            $0.proposal?.findings.contains(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) == true
        }?.proposal
    }

    func repairPlan(for context: AgentRepairContext) -> AgentRepairPlan? {
        (roleAttempts ?? []).last {
            $0.role == .planner && $0.workID == context.workID && $0.revision == context.revision &&
            $0.result == .proposed &&
            $0.proposal?.evidenceReferences.contains(where: context.evidenceReferences.contains) == true
        }?.proposal?.repairPlan
    }

    mutating func resumeAfterRepairDiagnosis(revision: String, target: AgentFindingTarget) throws {
        guard try nextAutonomousStep(revision: revision, target: target) == .resumeAfterDiagnosis else {
            throw AgentStateError.missingEvidence
        }
        phase = .implementing
    }

    mutating func authorizeAutonomy(_ authorization: AgentAutonomyAuthorization) throws {
        let known = Set(instruction?.requirements.map(\.id) ?? Array(requirements))
        guard phase == .queued, autonomy == nil, requirements.isSubset(of: authorization.requirements),
              authorization.requirements.isSubset(of: known),
              authorization.isValid else {
            throw AgentStateError.invalidTransition
        }
        if let project = instruction?.source?.project {
            guard project.repository.caseInsensitiveCompare(authorization.target.repository) == .orderedSame,
                  project.branch == authorization.target.branch else { throw AgentStateError.staleApproval }
        }
        autonomy = authorization
    }

    func validateExecutionTarget(_ target: AgentFindingTarget, revision: String) throws -> AgentAutonomyAuthorization {
        if independentInvestigation != true { return try validateAutonomousTarget(target) }
        guard let autonomy, autonomy.target == target, approvedRepairTarget == target,
              let approval = approvedRepair,
              findings.contains(where: { $0.id == approval.findingID && $0.revision == approval.revision }),
              approval.revision == revision || gitOperations?.contains(where: {
                  $0.repository == target.repository && $0.branch == target.branch &&
                  $0.expectedHEAD == approval.revision && $0.commit == revision
              }) == true else { throw AgentStateError.staleApproval }
        return autonomy
    }

    func validateIndependentWrite(_ patch: AgentGitOperation) throws {
        let target = AgentFindingTarget(repository: patch.repository, branch: patch.branch)
        let scope = try validateExecutionTarget(target, revision: patch.expectedHEAD)
        guard let approval = approvedRepair, approval.revision == patch.expectedHEAD,
              let finding = findings.first(where: { $0.id == approval.findingID }),
              patch.changes.allSatisfy({ $0.path == finding.path && scope.allows($0.path) &&
                  !requiresSpecificationApproval($0.path) }) else { throw AgentStateError.staleApproval }
        try requireReviewedPatch(patch)
    }

    func validateAutonomousTarget(_ target: AgentFindingTarget) throws -> AgentAutonomyAuthorization {
        guard independentInvestigation != true, let autonomy,
              autonomy.target == target, requirements.isSubset(of: autonomy.requirements) else {
            throw AgentStateError.staleApproval
        }
        return autonomy
    }

    mutating func acceptAutonomousPlan(attemptID: UUID, currentRevision: String, target: AgentFindingTarget,
                                      impact: AgentChangeImpact) throws {
        let authorization = try validateAutonomousTarget(target)
        guard impact == .withinApprovedRequirements,
              (instruction?.requirements.filter { authorization.requirements.contains($0.id) }.flatMap(\.paths) ?? [])
                .allSatisfy(authorization.allows) else {
            throw AgentStateError.staleApproval
        }
        try installPlannerProposal(attemptID: attemptID, currentRevision: currentRevision,
                                   authorizedRequirements: authorization.requirements)
    }

    func requireAutonomousWrite(_ patch: AgentGitOperation, impact: AgentChangeImpact) throws {
        let target = AgentFindingTarget(repository: patch.repository, branch: patch.branch)
        let authorization = try validateAutonomousTarget(target)
        guard impact == .withinApprovedRequirements,
              patch.changes.allSatisfy({ authorization.allows($0.path) && !requiresSpecificationApproval($0.path) }),
              let unit = workPlan?.units.first(where: { $0.id == activeWorkID }),
              unit.requirements.isSubset(of: authorization.requirements) else {
            throw AgentStateError.staleApproval
        }
        try requireReviewedPatch(patch)
    }

    func specificationReviewCandidate() -> AgentPatchReview? {
        guard phase == .implementing, !hasPendingAttempt, let review = patchReview,
              (try? validateSpecificationScope(review.patch)) != nil,
              (try? requireReviewedPatch(review.patch)) != nil else { return nil }
        return review
    }

    mutating func recordSpecificationApproval(_ approval: AgentSpecificationApproval) throws {
        guard phase == .implementing, !hasPendingAttempt, let patch = patchReview?.patch,
              patch.id == approval.patchID, patch.changeIdentity == approval.changeIdentity else {
            throw AgentStateError.staleApproval
        }
        try validateSpecificationScope(patch)
        try requireReviewedPatch(patch)
        specificationApproval = approval
    }

    mutating func consumeSpecificationApproval(_ approvalID: UUID, patch: AgentGitOperation) throws {
        guard let approval = specificationApproval, approval.id == approvalID,
              patchReview?.patch.id == approval.patchID, patch.changeIdentity == approval.changeIdentity else {
            throw AgentStateError.staleApproval
        }
        try validateSpecificationScope(patch)
        try requireReviewedPatch(patch)
        specificationApproval = nil
    }

    private func validateSpecificationScope(_ patch: AgentGitOperation) throws {
        let target = AgentFindingTarget(repository: patch.repository, branch: patch.branch)
        let authorization = try validateAutonomousTarget(target)
        guard patch.changes.allSatisfy({ authorization.allows($0.path) }),
              let unit = workPlan?.units.first(where: { $0.id == activeWorkID }),
              unit.requirements.isSubset(of: authorization.requirements) else {
            throw AgentStateError.staleApproval
        }
    }

    private func requiresSpecificationApproval(_ path: String) -> Bool {
        let filename = path.split(separator: "/").last?.uppercased() ?? ""
        // Product constraints and agent authorization policy require a separate user decision.
        if ["AGENTS.MD", "AGENT_EXECUTION_SPEC.MD", "NATIVE_REQUIREMENTS.MD",
            "NATIVE_INFERENCE_CONTRACT.MD"].contains(filename) { return true }
        return ["native/App/AgentPermission.swift", "native/App/AgentGitScope.swift",
                "native/App/AgentGitWriter.swift", "native/App/AgentTaskState.swift",
                "native/App/AgentWorkPlan.swift", "native/App/AgentCoordinator.swift",
                "native/App/ModelStore.swift"].contains(path)
    }

    mutating func approvePlannerProposal(attemptID: UUID, currentRevision: String) throws {
        try installPlannerProposal(attemptID: attemptID, currentRevision: currentRevision)
    }

    private mutating func installPlannerProposal(attemptID: UUID, currentRevision: String,
                                                  authorizedRequirements: Set<String>? = nil) throws {
        guard let attempt = roleAttempts?.first(where: { $0.id == attemptID && $0.role == .planner }),
              attempt.result == .proposed, attempt.revision == currentRevision,
              let plan = attempt.proposal?.workPlan else { throw AgentStateError.staleApproval }
        if let authorizedRequirements,
           !plan.units.allSatisfy({ $0.requirements.isSubset(of: authorizedRequirements) }) {
            throw AgentStateError.staleApproval
        }
        try storeWorkPlan(plan)
    }

    mutating func claimWork() throws -> AgentWorkPlan.Unit? {
        guard phase == .implementing, !hasPendingAttempt, let workPlan, activeWorkID == nil else {
            throw AgentStateError.invalidTransition
        }
        let completed = Set(verifiedWork?.keys.map { $0 } ?? [])
        let unit = workPlan.next(after: completed)
        activeWorkID = unit?.id
        return unit
    }

    mutating func verifyActiveWork(revision: String) throws {
        guard phase == .reviewing, !hasPendingAttempt, let activeWorkID,
              let unit = workPlan?.units.first(where: { $0.id == activeWorkID }),
              evidenceRevision == revision else { throw AgentStateError.invalidTransition }
        var references: [String: String] = [:]
        for requirement in unit.requirements {
            // Optional work requirements count only when they have the same independent evidence as mandatory work.
            guard let reference = evidence[requirement],
                  hasPassingAudit(reference: reference, revision: revision) else {
                throw AgentStateError.missingEvidence
            }
            references[requirement] = reference
        }
        var completed = verifiedWork ?? [:]
        completed[activeWorkID] = AgentWorkVerification(revision: revision, evidence: references)
        verifiedWork = completed
        self.activeWorkID = nil
        patchReview = nil
        reviewRevision = nil
        repairContext = nil
    }

    mutating func beginNextWork() throws {
        guard phase == .reviewing, !hasPendingAttempt, activeWorkID == nil,
              let plan = workPlan, plan.next(after: Set(verifiedWork?.keys.map { $0 } ?? [])) != nil else {
            throw AgentStateError.invalidTransition
        }
        evidence.removeAll()
        evidenceRevision = nil
        phase = .implementing
    }

    func latestCoder(workID: UUID, revision: String) -> AgentRoleAttemptRecord? {
        let attempts = roleAttempts ?? []
        var start = independentInvestigation == true ? (independentRoleStart ?? 0) : 0
        if let previous = reviewRevision, previous.workID == workID, previous.patch.expectedHEAD == revision,
           let index = attempts.firstIndex(where: { $0.id == previous.coderAttemptID }) {
            start = max(start, index + 1)
        }
        return attempts.dropFirst(start).last {
            $0.workID == workID && $0.revision == revision && $0.role == .coder && $0.result == .proposed
        }
    }

    func currentPatchReview(revision: String) -> AgentPatchReview? {
        guard let review = patchReview, review.workID == activeWorkID, review.patch.expectedHEAD == revision,
              latestCoder(workID: review.workID, revision: revision)?.id == review.coderAttemptID else { return nil }
        return review
    }

    mutating func stagePatchForReview(_ patch: AgentGitOperation, coderAttemptID: UUID? = nil) throws {
        guard phase == .implementing, !hasPendingAttempt, patch.taskID == id, patch.commit == nil,
              let workID = activeWorkID, let diff = patch.diff,
              diff.allSatisfy({ change in
                  [change.before, change.after].compactMap { $0 }.allSatisfy { String(data: $0, encoding: .utf8) != nil }
              }),
              let coder = latestCoder(workID: workID, revision: patch.expectedHEAD),
              coderAttemptID == nil || coderAttemptID == coder.id else {
            throw AgentStateError.invalidTransition
        }
        if independentInvestigation != true, let context = repairContext, context.workID == workID, context.revision == patch.expectedHEAD {
            guard let repair = repairPlan(for: context),
                  Set(patch.changes.map(\.path)).isSubset(of: Set(repair.paths)) else {
                throw AgentStateError.staleApproval
            }
        }
        if let review = currentPatchReview(revision: patch.expectedHEAD), review.matches(patch) { return }
        patchReview = AgentPatchReview(workID: workID, coderAttemptID: coder.id, patch: patch)
    }

    private func patchReviews(_ review: AgentPatchReview) -> [AgentRoleAttemptRecord] {
        (roleAttempts ?? []).filter {
            $0.patchID == review.patch.id && $0.workID == review.workID &&
            $0.revision == review.patch.expectedHEAD && $0.result == .proposed
        }
    }

    func rejectedReviewPatch() -> AgentPatchReview? {
        guard phase == .implementing, !hasPendingAttempt,
              let staged = patchReview, let review = currentPatchReview(revision: staged.patch.expectedHEAD),
              let last = patchReviews(review).last,
              last.role == .reviewer || last.role == .guardian,
              last.proposal?.reviewAccepted == false else { return nil }
        return review
    }

    mutating func requestReviewRevision(patchID: UUID) throws {
        guard let rejected = rejectedReviewPatch(), rejected.patch.id == patchID else {
            throw AgentStateError.staleApproval
        }
        reviewRevision = rejected
        patchReview = nil
        specificationApproval = nil
    }

    func requireReviewedPatch(_ patch: AgentGitOperation) throws {
        guard let review = currentPatchReview(revision: patch.expectedHEAD), review.matches(patch) else {
            throw AgentStateError.staleApproval
        }
        let reviews = patchReviews(review)
        guard let reviewer = reviews.lastIndex(where: { $0.role == .reviewer }),
              reviews[reviewer].proposal?.reviewAccepted == true,
              reviews.suffix(from: reviewer + 1).last(where: { $0.role == .guardian })?.proposal?.reviewAccepted == true else {
            throw AgentStateError.staleApproval
        }
    }

    func nextImplementationRole(revision: String) throws -> AgentRole? {
        guard phase == .implementing, !hasPendingAttempt, let activeWorkID else {
            throw AgentStateError.invalidTransition
        }
        guard latestCoder(workID: activeWorkID, revision: revision) != nil else { return .coder }
        guard let patch = currentPatchReview(revision: revision) else { return nil }
        let reviews = patchReviews(patch)
        guard let reviewer = reviews.lastIndex(where: { $0.role == .reviewer }) else { return .reviewer }
        guard reviews[reviewer].proposal?.reviewAccepted == true else { return nil }
        return reviews.suffix(from: reviewer + 1).contains(where: { $0.role == .guardian }) ? nil : .guardian
    }

    mutating func configureRoleBudget(_ limit: Int) throws {
        guard phase == .queued, roleBudget == nil, limit > 0 else {
            throw AgentStateError.invalidBudget
        }
        roleBudget = limit
    }

    mutating func reserveRole(_ role: AgentRole, workID: UUID, revision: String,
                              expectedPhase: AgentPhase, requirementIDs: Set<String>, patchID: UUID? = nil) throws -> AgentRoleAttemptRecord {
        guard !hasPendingAttempt, phase == expectedPhase,
              revision.utf8.count == 40,
              revision.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
            throw AgentStateError.invalidTransition
        }
        if role == .planner && expectedPhase == .planning {
            guard workID == id, workPlan == nil, requirementIDs == requirements, patchID == nil,
                  clarifications?.contains(where: { $0.answer == nil }) != true else {
                throw AgentStateError.invalidTransition
            }
        } else {
            guard activeWorkID == workID,
                  workPlan?.units.first(where: { $0.id == workID })?.requirements == requirementIDs else {
                throw AgentStateError.invalidTransition
            }
        }
        if let patchID {
            guard phase == .implementing, role == .reviewer || role == .guardian,
                  currentPatchReview(revision: revision)?.patch.id == patchID else {
                throw AgentStateError.staleApproval
            }
        }
        let allowed: Set<AgentRole>
        switch phase {
        case .planning: allowed = [.planner]
        case .implementing: allowed = [.coder, .reviewer, .guardian]
        case .verifying: allowed = [.tester]
        case .reviewing: allowed = [.reviewer, .guardian]
        case .investigating:
            if role == .planner {
                guard independentInvestigation != true, let context = repairContext,
                      repairDiagnosis(for: context) != nil, repairPlan(for: context) == nil,
                      context.revision == revision else { throw AgentStateError.invalidTransition }
            }
            allowed = [.debugger, .planner]
        default: allowed = []
        }
        guard allowed.contains(role), let roleBudget else { throw AgentStateError.invalidTransition }
        var records = roleAttempts ?? []
        guard records.count < roleBudget else {
            phase = .blocked
            stopReason = "Task role execution budget exhausted"
            throw AgentStateError.exhausted
        }
        let record = AgentRoleAttemptRecord(id: UUID(), role: role, workID: workID, revision: revision, result: .pending, patchID: patchID)
        records.append(record)
        roleAttempts = records
        return record
    }

    mutating func finishRole(_ attemptID: UUID, result: AgentRoleAttemptRecord.Result,
                             proposal: AgentBoundRoleResponse? = nil) throws {
        guard result != .pending, var records = roleAttempts,
              let index = records.firstIndex(where: { $0.id == attemptID && $0.result == .pending }) else {
            throw AgentStateError.invalidTransition
        }
        let previous = records[index]
        if let proposal {
            guard result == .proposed, proposal.workID == previous.workID,
                  (previous.role == .planner && phase == .planning ? proposal.workID == id : activeWorkID == proposal.workID),
                  proposal.taskID == id, proposal.role == previous.role, proposal.revision == previous.revision,
                  proposal.clarifyingQuestions == nil || (previous.role == .planner && phase == .planning),
                  AgentPermission.allows(.read, role: previous.role, phase: phase) else {
                throw AgentStateError.invalidTransition
            }
            if previous.role == .debugger, independentInvestigation != true, let context = repairContext {
                guard proposal.evidenceReferences.contains(where: context.evidenceReferences.contains),
                      proposal.findings.contains(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else {
                    throw AgentStateError.missingEvidence
                }
            }
            if let patchID = previous.patchID {
                guard currentPatchReview(revision: previous.revision)?.patch.id == patchID,
                      let unit = workPlan?.units.first(where: { $0.id == previous.workID }),
                      Set(proposal.requirementIDs) == unit.requirements,
                      proposal.reviewAccepted != nil else { throw AgentStateError.staleApproval }
            }
            if previous.role == .planner {
                if phase == .planning {
                    if let questions = proposal.clarifyingQuestions {
                        let previous = clarifications ?? []
                        guard proposal.workPlan == nil, proposal.proposedActions.isEmpty,
                              AgentClarification.validQuestions(questions), previous.allSatisfy({ $0.answer != nil }),
                              Set(previous.map(\.question)).isDisjoint(with: questions) else {
                            throw AgentStateError.missingEvidence
                        }
                        clarifications = previous + questions.map {
                            AgentClarification(id: UUID(), revision: proposal.revision, question: $0)
                        }
                    } else {
                        guard let plan = proposal.workPlan else { throw AgentStateError.missingEvidence }
                        let known = Set(instruction?.requirements.map(\.id) ?? Array(requirements))
                        try plan.validate(required: requirements, known: known)
                    }
                } else {
                    guard phase == .investigating, independentInvestigation != true,
                          let context = repairContext, let plan = proposal.repairPlan, plan.isValid,
                          let authorization = autonomy, let unit = workPlan?.units.first(where: { $0.id == context.workID }),
                          Set(proposal.requirementIDs) == unit.requirements,
                          proposal.evidenceReferences.contains(where: context.evidenceReferences.contains),
                          plan.paths.allSatisfy(authorization.allows) else { throw AgentStateError.staleApproval }
                    let required = instruction?.requirements.filter { unit.requirements.contains($0.id) } ?? []
                    let allowed = Set(try authorization.developmentPaths(for: required))
                    guard Set(plan.paths).isSubset(of: allowed) else { throw AgentStateError.staleApproval }
                }
            }
        } else if result == .proposed {
            throw AgentStateError.missingEvidence
        }
        records[index].result = result
        records[index].proposal = proposal
        roleAttempts = records
    }

    mutating func answerClarification(_ id: UUID, answer: String) throws {
        guard workPlan == nil, phase == .planning || (phase == .paused && resumePhase == .planning),
              !hasPendingAttempt, var items = clarifications,
              let index = items.firstIndex(where: { $0.id == id && $0.answer == nil }),
              !answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              answer.utf8.count <= 16_384, !AgentRoleKnowledgeContext.containsCredentialMarker(answer) else {
            throw AgentStateError.invalidTransition
        }
        items[index].answer = answer
        clarifications = items
    }

    mutating func transition(to next: AgentPhase) throws {
        guard !hasPendingAttempt else { throw AgentStateError.pendingAttempt }
        let allowed: [AgentPhase]
        switch phase {
        case .queued: allowed = [.planning]
        case .planning: allowed = [.implementing]
        case .implementing: allowed = [.verifying]
        case .verifying: allowed = [.reviewing, .investigating]
        case .reviewing: allowed = [.investigating, .verifying]
        case .investigating: allowed = [.repairApproval, .blocked]
        case .blocked: allowed = [.investigating]
        case .repairApproval, .paused, .stopped, .completed: allowed = []
        }
        guard allowed.contains(next) else { throw AgentStateError.invalidTransition }
        if next == .verifying || next == .investigating {
            evidence.removeAll()
            evidenceRevision = nil
        }
        phase = next
    }

    mutating func complete(currentRevision: String) throws {
        guard phase == .reviewing, !hasPendingAttempt else { throw AgentStateError.invalidTransition }
        if let workPlan {
            guard activeWorkID == nil, verifiedWork?.count == workPlan.units.count else {
                throw AgentStateError.missingEvidence
            }
        }
        guard evidenceRevision == currentRevision, hasCompletionEvidence(for: currentRevision),
              autonomy == nil || hasFinalActionsEvidence(for: currentRevision) else {
            throw AgentStateError.missingEvidence
        }
        phase = .completed
    }

    func hasFinalActionsEvidence(for revision: String) -> Bool {
        guard evidenceRevision == revision, !requirements.isEmpty else { return false }
        let references = Set(requirements.compactMap { evidence[$0] })
        guard requirements.allSatisfy({ evidence[$0] != nil }) else { return false }
        return history.contains {
            $0.kind == .finalAudit && $0.revision == revision && $0.outcome == "passed" &&
            references.isSubset(of: Set($0.evidence))
        }
    }

    func verifiedCompletionRevision(target: AgentFindingTarget) throws -> String {
        guard phase == .completed, autonomy?.target == target, !hasPendingAttempt,
              let revision = evidenceRevision, hasFinalActionsEvidence(for: revision),
              let latest = gitOperations?.last, latest.repository == target.repository,
              latest.branch == target.branch, latest.commit == revision else {
            throw AgentStateError.missingEvidence
        }
        return revision
    }

    func ipaObservation(target: AgentFindingTarget) throws -> AgentActionsObservation {
        let revision = try verifiedCompletionRevision(target: target)
        guard let workflow = executionSettings?.ipaWorkflow, let operation = gitOperations?.last else {
            throw AgentStateError.missingEvidence
        }
        if let existing = ipaBuildObservation, existing.workflow == workflow, existing.revision == revision {
            return existing
        }
        return AgentActionsObservation(id: UUID(), taskID: id, gitOperationID: operation.id,
            repository: target.repository, branch: target.branch, revision: revision, workflow: workflow)
    }

    mutating func saveIPAObservation(_ updated: AgentActionsObservation) throws {
        let target = AgentFindingTarget(repository: updated.repository, branch: updated.branch)
        let expected = try ipaObservation(target: target)
        guard updated.taskID == id, updated.gitOperationID == expected.gitOperationID,
              updated.workflow == expected.workflow, updated.revision == expected.revision,
              updated.dispatchIntent == nil, updated.retries == nil,
              updated.run.map({ $0.event == "push" && $0.workflow_id == expected.workflow &&
                  $0.head_sha == expected.revision && $0.head_branch == expected.branch }) ?? true else {
            throw AgentStateError.staleApproval
        }
        if let previous = expected.run {
            guard let run = updated.run, run.id == previous.id, run.run_attempt >= previous.run_attempt else {
                throw AgentStateError.staleApproval
            }
        }
        ipaBuildObservation = updated
    }

    mutating func reservePullRequest(_ intent: AgentPullRequestIntent) throws {
        guard pullRequest == nil, intent.taskID == id, intent.number == nil,
              AgentGitScope.validPath(intent.base), intent.base != intent.target.branch,
              try verifiedCompletionRevision(target: intent.target) == intent.revision else {
            throw AgentStateError.staleApproval
        }
        pullRequest = intent
    }

    mutating func confirmPullRequest(_ intent: AgentPullRequestIntent, number: Int) throws {
        guard number > 0, pullRequest == intent, intent.number == nil else {
            throw AgentStateError.staleApproval
        }
        pullRequest?.number = number
    }

    private func hasCompletionEvidence(for revision: String) -> Bool {
        requirements.allSatisfy { requirement in
            guard let reference = evidence[requirement] else { return false }
            return hasPassingAudit(reference: reference, revision: revision)
        }
    }

    private func hasPassingAudit(reference: String, revision: String) -> Bool {
        history.contains {
            ($0.kind == .audit || $0.kind == .finalAudit) && $0.revision == revision &&
            $0.outcome == "passed" && $0.evidence.contains(reference)
        }
    }

    // The host supplies the current revision and records independently verified audit outcomes.
    mutating func recordEvidence(requirement: String, reference: String, currentRevision: String) throws {
        guard phase == .verifying || phase == .reviewing,
              (requirements.contains(requirement) || instruction?.requirements.contains(where: { $0.id == requirement }) == true),
              !reference.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              currentRevision.utf8.count == 40,
              currentRevision.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              hasPassingAudit(reference: reference, revision: currentRevision) else {
            throw AgentStateError.missingEvidence
        }
        if evidenceRevision != currentRevision {
            evidence.removeAll()
            evidenceRevision = currentRevision
        }
        evidence[requirement] = reference
    }

    mutating func reserveReadOnlyActionsAudit(kind: AgentAttempt, revision: String) throws {
        guard kind == .audit || kind == .finalAudit, readOnlyActionsAudit == nil else {
            throw AgentStateError.invalidTransition
        }
        try beginAttempt(kind)
        readOnlyActionsAudit = .init(kind: kind, attempt: attempts[kind, default: 0], revision: revision)
    }

    @discardableResult
    mutating func finishReadOnlyActionsAudit(evidence result: [String: String]?) throws -> Bool {
        guard let reservation = readOnlyActionsAudit else { return false }
        let accepted = result?.isEmpty == false &&
            (phase == .reviewing || (phase == .verifying && reservation.kind == .audit))
        let references = accepted ? Array(result?.values.sorted() ?? []) : ["No successful check evidence accepted"]
        try recordOutcome(.init(kind: reservation.kind, attempt: reservation.attempt, revision: reservation.revision,
                               summary: accepted ? "Verified GitHub Actions checks" : "Read-only Actions verification interrupted or failed",
                               outcome: accepted ? "passed" : "failed", evidence: references))
        if accepted, let result {
            for (requirement, reference) in result {
                try recordEvidence(requirement: requirement, reference: reference, currentRevision: reservation.revision)
            }
        }
        readOnlyActionsAudit = nil
        return accepted
    }

    mutating func beginAttempt(_ kind: AgentAttempt, repair: AgentRepairIdentity? = nil) throws {
        guard !hasPendingAttempt else { throw AgentStateError.pendingAttempt }
        let allowed: [AgentPhase]
        switch kind {
        case .audit: allowed = [.verifying, .reviewing]
        case .finalAudit: allowed = [.reviewing]
        case .repair, .alternativeRepair: allowed = [.implementing]
        case .transientCI: allowed = [.verifying]
        }
        guard allowed.contains(phase) else {
            throw AgentStateError.invalidTransition
        }
        let used = attempts[kind, default: 0]
        guard used < limits[kind, default: 0] else {
            phase = .blocked
            stopReason = "Attempt budget exhausted: \(kind.rawValue)"
            throw AgentStateError.exhausted
        }
        if kind == .repair || kind == .alternativeRepair {
            guard let repair,
                  !repair.problem.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  !repair.change.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw AgentStateError.missingEvidence
            }
            var recorded = repairs ?? []
            if kind == .alternativeRepair && !recorded.contains(where: { $0.problem == repair.problem }) {
                throw AgentStateError.missingEvidence
            }
            guard !recorded.contains(where: { $0.change == repair.change }) else {
                throw AgentStateError.duplicateRepair
            }
            recorded.append(repair)
            repairs = recorded
        }
        attempts[kind] = used + 1
    }

    mutating func startIndependentInvestigation() throws {
        guard phase == .blocked || phase == .stopped else { throw AgentStateError.invalidTransition }
        guard !hasPendingAttempt else { throw AgentStateError.pendingAttempt }
        independentInvestigation = true
        independentRoleStart = roleAttempts?.count ?? 0
        independentInvestigationID = UUID()
        independentFindingStart = findings.count
        runtimeReproductionRequests = nil
        patchReview = nil
        reviewRevision = nil
        specificationApproval = nil
        approvedRepair = nil
        approvedRepairTarget = nil
        evidence.removeAll()
        evidenceRevision = nil
        phase = .investigating
    }

    var independentDiagnostics: [AgentFailureDiagnostic] {
        guard independentInvestigation == true, phase == .investigating,
              let authorization = autonomy, let context = repairContext, context.workID == activeWorkID else { return [] }
        return (context.diagnostics ?? []).filter { $0.canReplay && authorization.allows($0.path) }
    }

    func compilerReproductionRequest(selecting selected: AgentFailureDiagnostic? = nil) throws -> AgentCompilerReproductionRequest {
        guard independentInvestigation == true, phase == .investigating,
              let authorization = autonomy, let workflow = executionSettings?.reproductionWorkflow, workflow > 0,
              let context = repairContext, context.workID == activeWorkID else { throw AgentStateError.missingEvidence }
        let diagnostics = independentDiagnostics.filter { $0.category == "compiler error" }
        guard let diagnostic = selected ?? diagnostics.first, diagnostics.contains(diagnostic) else {
            throw AgentStateError.missingEvidence
        }
        let declared = Set(instruction?.requirements.flatMap(\.paths) ?? [])
        let paths = try authorization.developmentPaths(declared: declared)
        let request = AgentCompilerReproductionRequest(revision: context.revision, paths: paths,
            path: diagnostic.path, line: diagnostic.line, signature: diagnostic.signature)
        guard request.valid else { throw AgentStateError.missingEvidence }
        return request
    }

    private func runtimeReproductionContext(findingID: UUID) throws -> (AgentRepairContext, String) {
        guard independentInvestigation == true, !hasPendingAttempt,
              phase == .investigating || phase == .repairApproval,
              let authorization = autonomy,
              let workflow = executionSettings?.reproductionWorkflow, workflow > 0,
              let first = independentFindingStart, (0...findings.count).contains(first),
              let finding = findings.dropFirst(first).first(where: { $0.id == findingID }),
              authorization.allows(finding.path), finding.details?.target == authorization.target,
              let context = repairContext, context.workID == activeWorkID,
              context.revision == finding.revision,
              Set(finding.evidence).isSubset(of: context.evidenceReferences) else {
            throw AgentStateError.missingEvidence
        }
        return (context, finding.path)
    }

    func runtimeReproductionSource(findingID: UUID) throws -> (revision: String, path: String) {
        let (context, path) = try runtimeReproductionContext(findingID: findingID)
        return (context.revision, path)
    }

    mutating func prepareRuntimeReproduction(findingID: UUID,
        registration: AgentRuntimeReproductionRequest.Registration = .boundary,
        catalogRevision: String? = nil) throws -> AgentRuntimeReproductionRequest {
        let (context, path) = try runtimeReproductionContext(findingID: findingID)
        guard let investigationID = independentInvestigationID, let authorization = autonomy,
              catalogRevision.map({ $0 == context.revision }) ?? true,
              registration.paths.first == path, registration.paths.allSatisfy(authorization.allows) else {
            throw AgentStateError.missingEvidence
        }
        var requests = runtimeReproductionRequests ?? []
        if let existing = requests.first(where: { $0.binding?.findingID == findingID }) { return existing }
        guard requests.count < 32 else { throw AgentStateError.exhausted }
        let request = AgentRuntimeReproductionRequest(revision: context.revision,
            paths: registration.paths, harness: registration.harness, exit_code: registration.exit_code,
            output_sha256: registration.output_sha256,
            binding: .init(requestID: UUID(), taskID: id, investigationID: investigationID,
                findingID: findingID, repository: authorization.target.repository,
                failureRunID: context.runID, failureRunAttempt: context.runAttempt))
        guard request.valid else { throw AgentStateError.missingEvidence }
        requests.append(request)
        runtimeReproductionRequests = requests
        return request
    }

    mutating func recordIsolatedEvidence(_ item: AgentIsolatedEvidence, target: AgentFindingTarget,
                                         workflow: Int) throws {
        guard let settings = executionSettings, autonomy?.target == target,
              (item.usesAuxiliaryWorkflow ? settings.reproductionWorkflow : settings.workflow) == workflow, item.valid,
              item.repository.caseInsensitiveCompare(target.repository) == .orderedSame,
              gitOperations?.contains(where: {
                  $0.commit == item.revision && $0.repository == target.repository && $0.branch == target.branch
              }) == true else { throw AgentStateError.missingEvidence }
        if let request = item.request {
            let diagnostic = AgentFailureDiagnostic(path: request.path, line: request.line,
                category: "compiler error", signature: request.signature)
            guard try compilerReproductionRequest(selecting: diagnostic) == request else { throw AgentStateError.missingEvidence }
        }
        if let runtime = item.runtimeRequest {
            guard item.result == "reproduced", let binding = runtime.binding,
                  binding.taskID == id, binding.investigationID == independentInvestigationID,
                  binding.repository == target.repository,
                  runtimeReproductionRequests?.contains(runtime) == true else {
                throw AgentStateError.missingEvidence
            }
            let (context, path) = try runtimeReproductionContext(findingID: binding.findingID)
            guard context.revision == runtime.revision, context.runID == binding.failureRunID,
                  context.runAttempt == binding.failureRunAttempt, runtime.paths.first == path,
                  let authorization = autonomy,
                  runtime.paths.allSatisfy(authorization.allows) else { throw AgentStateError.missingEvidence }
        }
        var records = isolatedEvidence ?? []
        guard !records.contains(item) else { return }
        guard records.count < 32 else { throw AgentStateError.exhausted }
        records.append(item)
        isolatedEvidence = records
    }

    func independentDiagnosticContext(target: AgentFindingTarget, revision: String) throws -> AgentRepairContext {
        guard phase == .investigating, independentInvestigation == true, !hasPendingAttempt,
              let authorization = autonomy, authorization.target == target,
              let context = repairContext, context.revision == revision, context.workID == activeWorkID else {
            throw AgentStateError.missingEvidence
        }
        return context
    }

    mutating func mergeIndependentDiagnostics(_ diagnostics: [AgentFailureDiagnostic],
        for expected: AgentRepairContext, target: AgentFindingTarget) throws -> Int {
        var context = try independentDiagnosticContext(target: target, revision: expected.revision)
        guard context.operationID == expected.operationID, context.runID == expected.runID,
              context.runAttempt == expected.runAttempt, let authorization = autonomy,
              diagnostics.allSatisfy({ authorization.allows($0.path) }) else {
            throw AgentStateError.staleApproval
        }
        var retained = context.diagnostics ?? []
        for item in diagnostics where !retained.contains(item) {
            if retained.count >= 96 { break }
            retained.append(item)
        }
        context.diagnostics = retained
        repairContext = context
        return retained.filter { $0.canReplay }.count
    }

    mutating func saveIndependentCandidate(target: AgentFindingTarget, revision: String,
                                          diagnostic: AgentFailureDiagnostic, sourceLine: String, replayed: String) throws {
        let context = try independentDiagnosticContext(target: target, revision: revision)
        guard context.diagnostics?.contains(diagnostic) == true, context.evidenceReferences.contains(replayed),
              autonomy?.allows(diagnostic.path) == true,
              diagnostic.canReplay,
              !sourceLine.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw AgentStateError.missingEvidence
        }
        let refs = context.evidenceReferences.sorted()
        let isCompiler = diagnostic.category == "compiler error"
        let details = AgentFindingDetails(
            target: target, symptom: isCompiler ? "Compiler error on the selected revision" : "Swift runtime failure on the selected revision",
            expected: isCompiler ? "The required check compiles the changed source" : "The required check runs without a Swift runtime failure",
            actual: "The required check failed",
            explanation: "The diagnostic location matches the file and line in the pinned source. The root cause is still a hypothesis.",
            reproduction: "Reparsed the pinned Actions attempt log in a read-only replay",
            opposingEvidence: [], directEvidence: [replayed], impact: diagnostic.path,
            repairOptions: ["Propose a focused change at the reported location"],
            unresolved: ["No independent reproduction of the root cause"], diagnosticSHA256: diagnostic.signature)
        let finding = AgentFinding(id: UUID(), revision: revision, path: diagnostic.path,
                                   firstLine: diagnostic.line, lastLine: diagnostic.line, excerpt: sourceLine,
                                   evidence: refs, confidence: .high, details: details)
        try recordFinding(finding)
        try transition(to: .repairApproval)
    }

    mutating func approveRepair(_ approval: AgentRepairApproval, finding: AgentFinding, currentRevision: String,
                               currentTarget: AgentFindingTarget? = nil) throws {
        guard phase == .repairApproval else { throw AgentStateError.invalidTransition }
        guard approval.matches(finding, taskID: id, currentRevision: currentRevision, currentTarget: currentTarget) else {
            throw AgentStateError.staleApproval
        }
        guard findings.contains(finding) else { throw AgentStateError.staleApproval }
        if independentInvestigation == true {
            guard autonomy?.target == currentTarget, autonomy?.allows(finding.path) == true,
                  repairContext?.workID == activeWorkID, activeWorkID != nil else { throw AgentStateError.staleApproval }
        }
        approvedRepair = approval
        approvedRepairTarget = currentTarget
        evidence.removeAll()
        evidenceRevision = nil
        phase = .implementing
    }

    // Persist this within the same checkpoint update that reserves the write attempt.
    mutating func reserveGitOperation(_ operation: AgentGitOperation) throws {
        guard phase == .implementing, operation.taskID == id, operation.commit == nil else {
            throw AgentStateError.invalidTransition
        }
        var records = gitOperations ?? []
        guard !records.contains(where: {
            $0.commit == nil || $0.id == operation.id ||
            ($0.repository == operation.repository && $0.branch == operation.branch &&
             $0.expectedHEAD == operation.expectedHEAD && $0.changeIdentity == operation.changeIdentity)
        }) else { throw AgentGitOperationError.duplicateOperation }
        records.append(operation)
        gitOperations = records
    }

    // Call only with the result of a trusted commit response or remote reconciliation.
    mutating func confirmGitOperation(_ operationID: UUID, commit: String) throws {
        guard var records = gitOperations,
              let index = records.firstIndex(where: { $0.id == operationID }) else {
            throw AgentGitOperationError.unknownOperation
        }
        try records[index].confirm(commit: commit)
        gitOperations = records
    }

    mutating func observeActions(operationID: UUID, workflow: Int) throws -> AgentActionsObservation {
        guard phase == .verifying || phase == .reviewing, workflow > 0,
              let git = gitOperations?.first(where: { $0.id == operationID }),
              let revision = git.commit else { throw AgentStateError.invalidTransition }
        var observations = actionsObservations ?? []
        if let previous = observations.first(where: {
            $0.workflow == workflow && $0.revision == revision &&
            $0.repository == git.repository && $0.branch == git.branch
        }) { return previous }
        let observation = AgentActionsObservation(id: UUID(), taskID: id, gitOperationID: operationID,
                                                  repository: git.repository, branch: git.branch,
                                                  revision: revision, workflow: workflow)
        observations.append(observation)
        actionsObservations = observations
        return observation
    }

    mutating func reserveActionsDispatch(_ observationID: UUID) throws -> AgentActionsObservation {
        guard phase == .verifying, !hasPendingAttempt, var observations = actionsObservations,
              let index = observations.firstIndex(where: { $0.id == observationID }),
              observations[index].run == nil, observations[index].dispatchIntent == nil else {
            throw AgentStateError.invalidTransition
        }
        observations[index].dispatchIntent = AgentActionsDispatch(id: UUID(), createdAt: Date())
        actionsObservations = observations
        return observations[index]
    }

    mutating func reserveActionsRetry(_ observationID: UUID, expectedAttempt: Int) throws -> AgentActionsObservation {
        guard phase == .verifying, var observations = actionsObservations,
              let index = observations.firstIndex(where: { $0.id == observationID }),
              let run = observations[index].run, run.run_attempt == expectedAttempt,
              run.status == "completed", run.conclusion == "startup_failure" else {
            throw AgentStateError.invalidTransition
        }
        try beginAttempt(.transientCI)
        let retry = AgentActionsRetry(id: UUID(), sourceAttempt: expectedAttempt,
                                      budgetAttempt: attempts[.transientCI, default: 0], createdAt: Date())
        observations[index].retries = (observations[index].retries ?? []) + [retry]
        actionsObservations = observations
        return observations[index]
    }

    mutating func saveActions(_ observation: AgentActionsObservation) throws {
        guard var observations = actionsObservations,
              let index = observations.firstIndex(where: { $0.id == observation.id }),
              observation.taskID == id else { throw AgentStateError.invalidTransition }
        let previous = observations[index]
        guard previous.gitOperationID == observation.gitOperationID,
              previous.repository == observation.repository, previous.branch == observation.branch,
              previous.revision == observation.revision, previous.workflow == observation.workflow,
              previous.run == nil || previous.run?.id == observation.run?.id,
              (previous.run?.run_attempt ?? 0) <= (observation.run?.run_attempt ?? 0) else {
            throw AgentStateError.invalidTransition
        }
        if previous.run?.run_attempt == observation.run?.run_attempt, previous.run?.status == "completed",
           observation.run?.status != "completed" { throw AgentStateError.invalidTransition }
        if let intent = previous.dispatchIntent, let run = observation.run {
            guard run.event == "workflow_dispatch", run.display_title == intent.label,
                  run.head_sha == previous.revision, run.workflow_id == previous.workflow,
                  run.head_branch == previous.branch else { throw AgentStateError.invalidTransition }
        }
        var merged = observation
        if previous.run?.run_attempt == observation.run?.run_attempt {
            merged.jobs = observation.jobs ?? previous.jobs
            merged.artifacts = observation.artifacts ?? previous.artifacts
        }
        merged.retries = previous.retries
        merged.dispatchIntent = previous.dispatchIntent
        if let run = observation.run, var retries = previous.retries,
           let pending = retries.firstIndex(where: { $0.observedAttempt == nil }),
           run.run_attempt > retries[pending].sourceAttempt {
            let budget = retries[pending].budgetAttempt
            try recordOutcome(AgentHistoryEntry(kind: .transientCI, attempt: budget,
                                                revision: observation.revision, summary: "New Actions attempt observed",
                                                outcome: "observed", evidence: ["actions/run/\(run.id)/attempt/\(run.run_attempt)"]))
            retries[pending].observedAttempt = run.run_attempt
            merged.retries = retries
        }
        observations[index] = merged
        actionsObservations = observations
    }

    mutating func recordFinding(_ finding: AgentFinding) throws {
        guard phase == .investigating, finding.firstLine > 0,
              finding.lastLine >= finding.firstLine, !finding.evidence.isEmpty,
              !findings.contains(where: { $0.id == finding.id }) else {
            throw AgentStateError.invalidTransition
        }
        guard let details = finding.details else { throw AgentStateError.missingEvidence }
        do {
            let required = [details.target.repository, details.target.branch, details.symptom, details.expected,
                            details.actual, details.explanation, details.reproduction, details.impact]
            var references = Set(history.filter { $0.revision == finding.revision }.flatMap(\.evidence))
            if let repairContext, repairContext.revision == finding.revision {
                references.formUnion(repairContext.evidenceReferences)
            }
            guard required.allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }),
                  Set(finding.evidence + details.directEvidence + details.opposingEvidence).isSubset(of: references),
                  finding.confidence != .confirmed || !details.directEvidence.isEmpty else {
                throw AgentStateError.missingEvidence
            }
        }
        findings.append(finding)
    }

    mutating func recordOutcome(_ entry: AgentHistoryEntry) throws {
        guard [.implementing, .verifying, .reviewing, .investigating, .paused, .stopped].contains(phase),
              !entry.revision.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              entry.evidence.contains(where: { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }),
              entry.attempt > 0, entry.attempt == attempts[entry.kind],
              !history.contains(where: { $0.kind == entry.kind && $0.attempt == entry.attempt }) else {
            throw AgentStateError.invalidTransition
        }
        history.append(entry)
    }

    mutating func pause() throws {
        guard [.planning, .implementing, .verifying, .reviewing, .investigating].contains(phase) else {
            throw AgentStateError.invalidTransition
        }
        resumePhase = phase
        phase = .paused
    }

    mutating func resume() throws {
        guard !hasPendingAttempt else { throw AgentStateError.pendingAttempt }
        guard phase == .paused, let previous = resumePhase else { throw AgentStateError.invalidTransition }
        phase = previous
        resumePhase = nil
    }

    mutating func stop() throws {
        guard phase != .completed && phase != .stopped else { throw AgentStateError.invalidTransition }
        phase = .stopped
        resumePhase = nil
        stopReason = "Stopped by user"
    }
}

struct AgentHistoryEntry: Codable, Sendable {
    let kind: AgentAttempt
    let attempt: Int
    let revision: String
    let summary: String
    let outcome: String
    let evidence: [String]
}
