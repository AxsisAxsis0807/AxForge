import Foundation
import Darwin

enum AgentCheckpointFile {
    enum Stage: CaseIterable, Sendable {
        case create, write, synchronize, rename
    }

    static func replace(_ data: Data, at destination: URL,
                        before: (Stage) throws -> Void = { _ in }) throws {
        // Foundation's atomic write can use an OS replacement directory outside the
        // allowed scratch directory. A same-directory rename provides atomic visibility.
        let temporary = destination.deletingLastPathComponent()
            .appendingPathComponent(".axforge-" + UUID().uuidString)
        try before(.create)
        let descriptor = open(temporary.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
        defer { try? FileManager.default.removeItem(at: temporary) }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        do {
            try before(.write)
            try handle.write(contentsOf: data)
            try before(.synchronize)
            try handle.synchronize()
            try handle.close()
        } catch {
            try? handle.close()
            throw error
        }
        try before(.rename)
        let result = temporary.withUnsafeFileSystemRepresentation { source in
            destination.withUnsafeFileSystemRepresentation { target in
                guard let source, let target else { return EINVAL }
                return Darwin.rename(source, target) == 0 ? 0 : errno
            }
        }
        guard result == 0 else { throw POSIXError(POSIXErrorCode(rawValue: result) ?? .EIO) }
    }
}

struct AgentStopReport: Codable {
    let taskID: UUID
    let source: AgentInstruction.Source?
    let originalRequirements: [AgentInstruction.Requirement]?
    let originalPages: [AgentInstruction.Page]?
    let clarifications: [AgentClarification]?
    let workPlan: AgentWorkPlan?
    let lastVerifiedRevision: String?
    let savedPatch: AgentGitOperation?
    let isolatedEvidence: [AgentIsolatedEvidence]?
    let readOnlyActionsAudit: AgentActionsAuditReservation?
    let phase: AgentPhase
    let reason: String?
    let verifiedEvidence: [String: String]
    let unresolved: [String]
    let attempts: [AgentAttempt: Int]
    let limits: [AgentAttempt: Int]
    let resumePhase: AgentPhase?
    let history: [AgentHistoryEntry]
    let findings: [AgentFinding]
    let independentDiagnostics: [AgentFailureDiagnostic]?
    let gitOperations: [AgentGitOperation]?
    let pullRequest: AgentPullRequestIntent?
    let actionsObservations: [AgentActionsObservation]?
    let ipaBuildObservation: AgentActionsObservation?
    let activeWorkID: UUID?
    let activeWorkTitle: String?
    let mandatoryRequirements: Set<String>?
    let verifiedWork: [UUID: AgentWorkVerification]?
    let roleAttempts: [AgentRoleAttemptRecord]?
    let autonomy: AgentAutonomyAuthorization?
    let executionSettings: AgentExecutionSettings?
    let independentInvestigation: Bool?
    let faults: [AgentTaskFault]?
    let reviewForSpecificationApproval: AgentPatchReview?
    let specificationApproval: AgentSpecificationApproval?
    let rejectedPatchID: UUID?

    init(state: AgentTaskState, includeOriginalPages: Bool = true) {
        taskID = state.id
        source = state.instruction?.source
        originalRequirements = state.instruction?.requirements
        originalPages = includeOriginalPages ? state.instruction?.pages : nil
        clarifications = state.clarifications
        workPlan = state.workPlan
        lastVerifiedRevision = state.evidenceRevision ?? state.history.last {
            ($0.kind == .audit || $0.kind == .finalAudit) && $0.outcome == "passed"
        }?.revision
        savedPatch = state.patchReview?.patch
        isolatedEvidence = state.isolatedEvidence
        readOnlyActionsAudit = state.readOnlyActionsAudit
        phase = state.phase
        reason = state.stopReason
        verifiedEvidence = state.evidence
        unresolved = state.requirements.subtracting(state.evidence.keys).sorted()
        attempts = state.attempts
        limits = state.limits
        resumePhase = state.resumePhase
        history = state.history
        findings = state.findings
        independentDiagnostics = state.independentDiagnostics
        gitOperations = state.gitOperations
        pullRequest = state.pullRequest
        actionsObservations = state.actionsObservations
        ipaBuildObservation = state.ipaBuildObservation
        activeWorkID = state.activeWorkID
        activeWorkTitle = state.workPlan?.units.first { $0.id == state.activeWorkID }?.title
        mandatoryRequirements = state.requirements
        verifiedWork = state.verifiedWork
        roleAttempts = state.roleAttempts
        autonomy = state.autonomy
        executionSettings = state.executionSettings
        independentInvestigation = state.independentInvestigation
        faults = state.faults
        specificationApproval = state.specificationApproval
        rejectedPatchID = state.rejectedReviewPatch()?.patch.id
        reviewForSpecificationApproval = state.specificationReviewCandidate()
    }
}


extension AgentStopReport {
    var portableHandoff: String { handoff(includeSource: false) }

    func handoff(includeSource: Bool) -> String {
        func safe(_ value: String) -> String {
            let lower = value.lowercased()
            if AgentRoleKnowledgeContext.containsCredentialMarker(value) ||
                ["x-amz-signature=", "sig=", "password=", "api_key="].contains(where: lower.contains) {
                return "機密の可能性があるため省略"
            }
            return value
        }
        var lines = ["# AxForge タスク引き継ぎ", "", "- タスク: " + taskID.uuidString,
                     "- 工程: " + phase.rawValue, "- 再開地点: " + (resumePhase ?? phase).rawValue]
        if let reason { lines.append("- 停止理由: " + safe(reason)) }
        if let scope = autonomy {
            lines.append("- 対象: " + scope.target.repository + " @ " + scope.target.branch)
        }
        let revisions = (gitOperations ?? []).compactMap(\.commit)
        if let revision = revisions.last { lines.append("- 最後の確定コミット: " + revision) }
        if let lastVerifiedRevision { lines.append("- 最後の検証済みコミット: " + lastVerifiedRevision) }
        lines.append(contentsOf: ["", "## 要件と試行"])
        lines.append("- 検証済み: " + verifiedEvidence.keys.sorted().joined(separator: ", "))
        lines.append("- 未解決: " + unresolved.joined(separator: ", "))
        if includeSource, let originalPages {
            for page in originalPages {
                lines.append("- 原文 p.\(page.number)")
                if let text = page.text { lines.append(safe(text)) }
            }
        }
        for requirement in originalRequirements ?? [] where includeSource {
            lines.append("- " + safe(requirement.id) + " / p.\(requirement.page) L\(requirement.firstLine)–\(requirement.lastLine)")
            if originalPages == nil { lines.append(safe(requirement.original)) }
        }
        if includeSource, let clarifications, !clarifications.isEmpty {
            lines.append(contentsOf: ["", "## 確認事項"])
            for item in clarifications {
                lines.append("- 質問: " + safe(item.question))
                lines.append("  回答: " + (item.answer.map(safe) ?? "未回答"))
            }
        }
        for attempt in AgentAttempt.allCases {
            lines.append("- " + attempt.rawValue + ": " + String(attempts[attempt, default: 0]) +
                         "/" + String(limits[attempt, default: 0]))
        }
        lines.append(contentsOf: ["", "## 検証参照"])
        for item in actionsObservations ?? [] {
            if let run = item.run {
                lines.append("- Run " + String(run.id) + " / 試行 " + String(run.run_attempt) + " / " + item.revision)
                for job in item.jobs ?? [] {
                    lines.append("  - Job \(job.id) " + safe(job.name) + " / " + (job.conclusion ?? job.status))
                    for step in job.steps ?? [] {
                        lines.append("    - Step \(step.number) " + safe(step.name) + " / " + (step.conclusion ?? step.status))
                    }
                }
            } else if let intent = item.dispatchIntent {
                lines.append("- 起動結果未確定: " + intent.id.uuidString)
            }
        }
        lines.append(contentsOf: ["", "## 未確定の変更"])
        for item in gitOperations ?? [] where item.commit == nil {
            lines.append("- 操作 " + item.id.uuidString + " / " + item.expectedHEAD)
        }
        if let pullRequest {
            if let number = pullRequest.number {
                lines.append("- PR #" + String(number) + " / " + pullRequest.revision)
            } else {
                lines.append("- PR作成操作 " + pullRequest.id.uuidString + " / " + pullRequest.revision)
            }
        }
        lines.append(contentsOf: ["", "## 原因候補の参照"])
        for item in findings {
            lines.append("- " + safe(item.path) + ":\(item.firstLine)–\(item.lastLine)" + " @ " + item.revision +
                         " / " + item.confidence.rawValue)
            if includeSource {
                lines.append(safe(item.excerpt))
                if let details = item.details {
                    lines.append("  - 症状: " + safe(details.symptom))
                    lines.append("  - 期待: " + safe(details.expected))
                    lines.append("  - 実際: " + safe(details.actual))
                    lines.append("  - 支持証拠: " + safe(details.directEvidence.joined(separator: ", ")))
                    lines.append("  - 反証: " + safe(details.opposingEvidence.joined(separator: ", ")))
                }
            }
        }
        if !history.isEmpty {
            lines.append(contentsOf: ["", "## 試行履歴"])
            for entry in history {
                lines.append("- \(entry.kind.rawValue) #\(entry.attempt) / \(entry.revision) / " + safe(entry.outcome))
                lines.append("  " + safe(entry.summary))
            }
        }
        if let fault = faults?.last {
            lines.append(contentsOf: ["", "## 最新の障害",
                                     "- " + fault.component.rawValue + " / " + fault.kind.rawValue,
                                     "- 復旧: " + fault.recovery.rawValue])
        }
        return lines.joined(separator: "\n")
    }
}

enum AgentTaskStoreError: Error {
    case alreadyExists, lockFailed(Int32)
}

final class AgentRoleLease: @unchecked Sendable {
    private let descriptor: Int32
    fileprivate init(descriptor: Int32) { self.descriptor = descriptor }
    deinit { close(descriptor) }
}

// The file lock serializes writers across store instances and processes.
actor AgentTaskStore {
    static let application = AgentTaskStore(directory: URL.applicationSupportDirectory
        .appendingPathComponent("AxForge", isDirectory: true)
        .appendingPathComponent("AgentTasks", isDirectory: true))

    private let directory: URL
    private let beforeCheckpointStage: @Sendable (AgentCheckpointFile.Stage) throws -> Void

    init(directory: URL, beforeCheckpointStage: @escaping @Sendable (AgentCheckpointFile.Stage) throws -> Void = { _ in }) {
        self.directory = directory
        self.beforeCheckpointStage = beforeCheckpointStage
    }

    private func location(_ id: UUID) -> URL {
        directory.appendingPathComponent(id.uuidString).appendingPathExtension("json")
    }

    func create(_ state: AgentTaskState) throws {
        try withLock(state.id) {
            guard !FileManager.default.fileExists(atPath: location(state.id).path) else {
                throw AgentTaskStoreError.alreadyExists
            }
            try persist(state)
        }
    }

    func update<T: Sendable>(_ id: UUID,
                             _ mutate: @Sendable (inout AgentTaskState) throws -> T) throws -> T {
        try withLock(id) {
            var state = try load(id)
            do {
                let result = try mutate(&state)
                try persist(state)
                return result
            } catch AgentStateError.exhausted {
                try persist(state)
                throw AgentStateError.exhausted
            }
        }
    }

    func acquireRoleLease(_ id: UUID) throws -> AgentRoleLease {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let path = directory.appendingPathComponent(id.uuidString + ".role.lock").path
        let descriptor = open(path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard descriptor >= 0 else { throw AgentTaskStoreError.lockFailed(errno) }
        while flock(descriptor, LOCK_EX | LOCK_NB) != 0 {
            let failure = errno
            if failure == EINTR { continue }
            close(descriptor)
            if failure == EWOULDBLOCK { throw AgentCoordinatorError.busy }
            throw AgentTaskStoreError.lockFailed(failure)
        }
        return AgentRoleLease(descriptor: descriptor)
    }

    func recoverRoleAttempt(_ id: UUID) throws -> Bool {
        let lease = try acquireRoleLease(id)
        defer { withExtendedLifetime(lease) {} }
        let state = try load(id)
        guard let attempt = state.roleAttempts?.first(where: { $0.result == .pending }) else { return false }
        return try update(id) { state in
            state.recordFault(component: .init(role: attempt.role), kind: .interrupted)
            try state.finishRole(attempt.id, result: .interrupted)
            if [.planning, .implementing, .verifying, .reviewing, .investigating].contains(state.phase) {
                try state.pause()
            }
            return true
        }
    }

    @discardableResult
    func recoverReadOnlyActionsAudit(_ id: UUID) throws -> Bool {
        let lease = try acquireRoleLease(id)
        defer { withExtendedLifetime(lease) {} }
        guard try load(id).readOnlyActionsAudit != nil else { return false }
        return try update(id) { state in
            guard state.readOnlyActionsAudit != nil else { return false }
            try state.finishReadOnlyActionsAudit(evidence: nil)
            if state.phase == .verifying || state.phase == .reviewing {
                try state.pause()
            }
            return true
        }
    }

    private func withLock<T>(_ id: UUID, _ body: () throws -> T) throws -> T {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        // The lock inode is separate from the checkpoint replaced by atomic writes.
        let path = directory.appendingPathComponent(id.uuidString + ".lock").path
        let descriptor = open(path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard descriptor >= 0 else { throw AgentTaskStoreError.lockFailed(errno) }
        defer { close(descriptor) }
        while flock(descriptor, LOCK_EX) != 0 {
            let failure = errno
            if failure != EINTR { throw AgentTaskStoreError.lockFailed(failure) }
        }
        return try body()
    }

    private func persist(_ state: AgentTaskState) throws {
        let data = try JSONEncoder().encode(state)
        try AgentCheckpointFile.replace(data, at: location(state.id), before: beforeCheckpointStage)
    }

    func load(_ id: UUID) throws -> AgentTaskState {
        let state = try JSONDecoder().decode(AgentTaskState.self, from: Data(contentsOf: location(id)))
        guard state.id == id, !state.requirements.isEmpty,
              AgentAttempt.allCases.allSatisfy({
                  let limit = state.limits[$0, default: 0]
                  let used = state.attempts[$0, default: 0]
                  return limit > 0 && used >= 0 && used <= limit
              }),
              Set(state.evidence.keys).isSubset(of: state.requirements.union(state.instruction?.requirements.map(\.id) ?? [])),
              state.phase != .completed || state.requirements.isSubset(of: Set(state.evidence.keys))
        else { throw AgentStateError.invalidBudget }
        return state
    }

    func recoverUnfinishedRoles() throws -> Int {
        let listing = try reports()
        var failures = listing.unreadable
        for report in listing.reports where report.roleAttempts?.contains(where: { $0.result == .pending }) == true {
            do {
                _ = try recoverRoleAttempt(report.taskID)
            } catch AgentCoordinatorError.busy {
                // Another coordinator or process still owns the invocation.
            } catch {
                failures += 1
            }
        }
        for report in listing.reports where report.readOnlyActionsAudit != nil {
            do {
                try recoverReadOnlyActionsAudit(report.taskID)
            } catch AgentCoordinatorError.busy {
                // An active reader still owns the task.
            } catch {
                failures += 1
            }
        }
        return failures
    }

    func reports() throws -> (reports: [AgentStopReport], unreadable: Int) {
        guard FileManager.default.fileExists(atPath: directory.path) else { return ([], 0) }
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        var reports: [AgentStopReport] = []
        var unreadable = 0
        for file in files where file.pathExtension == "json" {
            guard let id = UUID(uuidString: file.deletingPathExtension().lastPathComponent),
                  let state = try? load(id) else {
                unreadable += 1
                continue
            }
            reports.append(AgentStopReport(state: state, includeOriginalPages: false))
        }
        return (reports.sorted { $0.taskID.uuidString < $1.taskID.uuidString }, unreadable)
    }

    func report(_ id: UUID) throws -> AgentStopReport {
        AgentStopReport(state: try load(id))
    }
}
