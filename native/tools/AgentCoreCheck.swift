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
        try task.beginAttempt(.repair, repair: AgentRepairIdentity(problem: "issue", change: "change"))
        rejects { try task.beginAttempt(.audit) }
        rejects { try task.transition(to: .verifying) }
        try task.recordOutcome(AgentHistoryEntry(kind: .repair, attempt: 1, revision: "a", summary: "repair", outcome: "failed", evidence: ["test"]))
        let repeated = AgentRepairIdentity(problem: "issue", change: "change")
        rejects { try task.beginAttempt(.alternativeRepair, repair: repeated) }
        require(task.attempts[.alternativeRepair] == nil)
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
        rejects { try audited.complete(currentRevision: staleRevision) }
        let auditedID = audited.id
        try await store.create(audited)
        do {
            try await coordinator.complete(taskID: auditedID) { staleRevision }
            fatalError("Stale HEAD accepted")
        } catch AgentStateError.missingEvidence {}
        try await coordinator.complete(taskID: auditedID) { revision }
        let completed = try await store.load(auditedID)
        require(completed.phase == .completed)

        var concurrent = try AgentTaskState(requirements: ["R2"], limits: limits)
        try concurrent.transition(to: .planning)
        try concurrent.transition(to: .implementing)
        let concurrentID = concurrent.id
        try await store.create(concurrent)
        let otherStore = AgentTaskStore(directory: directory)
        let identity = AgentRepairIdentity(problem: "R2", change: "candidate")
        let (started, signal) = AsyncStream<Void>.makeStream()
        let running = Task {
            defer { signal.finish() }
            try await coordinator.execute(taskID: concurrentID, role: .git, operation: .writeBranch,
                                          attempt: .repair, repair: identity) {
                signal.yield(())
                try await Task.sleep(nanoseconds: 20_000_000_000)
                fatalError("Operation did not receive cancellation")
            }
        }
        var iterator = started.makeAsyncIterator()
        guard await iterator.next() != nil else {
            try await running.value
            fatalError("Operation did not start")
        }
        do {
            try await otherStore.update(concurrentID) { state in
                try state.beginAttempt(.repair, repair: identity)
            }
            fatalError("Another store started a pending operation")
        } catch AgentStateError.pendingAttempt {}
        try await coordinator.control(taskID: concurrentID, .pause)
        do {
            try await running.value
            fatalError("Cancelled operation succeeded")
        } catch is CancellationError {}
        do {
            try await coordinator.control(taskID: concurrentID, .resume)
            fatalError("Resumed before reconciliation")
        } catch AgentStateError.pendingAttempt {}
        try await coordinator.reconcile(taskID: concurrentID, outcome: AgentHistoryEntry(
            kind: .repair, attempt: 1, revision: revision, summary: "Checked remote state",
            outcome: "cancelled", evidence: ["checked"]))
        try await coordinator.control(taskID: concurrentID, .resume)
        let resumed = try await otherStore.load(concurrentID)
        require(resumed.phase == .implementing && resumed.history.count == 1)
        let scope = AgentGitScope(repository: "owner/repository", branch: "native/phase1",
                                  allowedDirectories: ["native"])
        let change = AgentGitFileChange(path: "native/App.swift", before: nil, after: Data("new".utf8))
        let operation = try AgentGitOperation(taskID: concurrentID, scope: scope, defaultBranch: "main",
                                              expectedHEAD: revision, observedHEAD: revision,
                                              phase: .implementing, changes: [change])
        rejects {
            _ = try AgentGitOperation(taskID: concurrentID, scope: scope, defaultBranch: "main",
                                      expectedHEAD: revision, observedHEAD: staleRevision,
                                      phase: .implementing, changes: [change])
        }
        rejects {
            _ = try AgentGitOperation(taskID: concurrentID, scope: scope, defaultBranch: "main",
                                      expectedHEAD: revision, observedHEAD: revision,
                                      phase: .implementing, changes: [change, change])
        }
        try await store.update(concurrentID) { state in
            try state.reserveGitOperation(operation)
        }
        let pending = try await otherStore.report(concurrentID)
        require(pending.gitOperations?.first?.id == operation.id && pending.gitOperations?.first?.commit == nil)
        do {
            try await otherStore.update(concurrentID) { state in
                try state.reserveGitOperation(operation)
            }
            fatalError("Duplicate Git operation reserved")
        } catch AgentGitOperationError.duplicateOperation {}
        try await otherStore.update(concurrentID) { state in
            try state.confirmGitOperation(operation.id, commit: staleRevision)
        }
        let confirmed = try await store.report(concurrentID)
        require(confirmed.gitOperations?.first?.commit == staleRevision)
        print("Agent core checks passed")
    }
}
