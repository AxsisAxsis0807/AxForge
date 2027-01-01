import Foundation

@main struct AgentCoreCheck {
    static func require(_ condition: Bool) {
        precondition(condition)
    }
    static func rejects(_ body: () throws -> Void) {
        do { try body(); fatalError("Expected rejection") } catch {}
    }
    static func main() async throws {
        let limits = Dictionary(uniqueKeysWithValues: AgentAttempt.allCases.map { ($0, 1) })
        var task = try AgentTaskState(requirements: ["R1"], limits: limits)
        rejects { try task.transition(to: .completed) }
        try task.transition(to: .planning)
        try task.transition(to: .implementing)
        try task.transition(to: .verifying)
        try task.transition(to: .reviewing)
        rejects { try task.transition(to: .completed) }
        try task.transition(to: .investigating)
        require(!AgentPermission.allows(.writeBranch, role: .git, phase: task.phase))
        require(AgentPermission.allows(.read, role: .debugger, phase: task.phase))
        let finding = AgentFinding(id: UUID(), revision: "a", path: "src/a.swift", firstLine: 1, lastLine: 2, excerpt: "example", evidence: ["test"], confidence: .high)
        try task.recordFinding(finding)
        try task.transition(to: .repairApproval)
        let approval = AgentRepairApproval(finding: finding, taskID: task.id)
        let altered = AgentFinding(id: finding.id, revision: finding.revision, path: finding.path,
                                   firstLine: finding.firstLine, lastLine: finding.lastLine,
                                   excerpt: "different code", evidence: finding.evidence, confidence: finding.confidence)
        rejects { try task.approveRepair(approval, finding: altered, currentRevision: "a") }
        let alteredApproval = AgentRepairApproval(finding: altered, taskID: task.id)
        rejects { try task.approveRepair(alteredApproval, finding: altered, currentRevision: "a") }
        rejects { try task.approveRepair(approval, finding: finding, currentRevision: "b") }
        try task.approveRepair(approval, finding: finding, currentRevision: "a")
        try task.beginAttempt(.repair)
        rejects { try task.beginAttempt(.audit) }
        rejects { try task.transition(to: .verifying) }
        try task.recordOutcome(AgentHistoryEntry(kind: .repair, attempt: 1, revision: "a", summary: "repair", outcome: "failed", evidence: ["test"]))
        try task.pause()
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = AgentTaskStore(directory: directory)
        try await store.create(task)
        task = try await store.load(task.id)
        require(task.phase == .paused)
        require(task.attempts[.repair] == 1)
        require(task.history.count == 1 && task.findings.count == 1)
        let coordinator = AgentCoordinator(store: store)
        let id = task.id
        try await coordinator.control(taskID: id, .resume)
        do {
            try await store.update(id) { state in try state.beginAttempt(.repair) }
            fatalError("Expected exhausted repair budget")
        } catch AgentStateError.exhausted {}
        let report = try await store.report(id)
        require(report.phase == .blocked)
        require(report.unresolved == ["R1"])
        require(report.reason != nil)
        try await coordinator.control(taskID: id, .stop)
        do {
            try await coordinator.control(taskID: id, .resume)
            fatalError("Stopped task resumed")
        } catch AgentStateError.invalidTransition {}
        let stopped = try await store.load(task.id)
        require(stopped.phase == .stopped)
        var audited = try AgentTaskState(requirements: ["R1"], limits: limits)
        try audited.transition(to: .planning)
        try audited.transition(to: .implementing)
        rejects { try audited.beginAttempt(.transientCI) }
        try audited.transition(to: .verifying)
        let revision = String(repeating: "a", count: 40)
        rejects { try audited.recordEvidence(requirement: "R1", reference: "run/1", currentRevision: revision) }
        try audited.beginAttempt(.audit)
        try audited.recordOutcome(AgentHistoryEntry(kind: .audit, attempt: 1, revision: revision,
                                                     summary: "Audit", outcome: "passed", evidence: ["run/1"]))
        let staleRevision = String(repeating: "b", count: 40)
        rejects { try audited.recordEvidence(requirement: "R1", reference: "run/1", currentRevision: staleRevision) }
        try audited.recordEvidence(requirement: "R1", reference: "run/1", currentRevision: revision)
        try audited.transition(to: .reviewing)
        try audited.transition(to: .completed)
        print("Agent core checks passed")
    }
}
