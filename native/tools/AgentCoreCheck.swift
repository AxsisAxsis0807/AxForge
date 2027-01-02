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
        try task.beginAttempt(.audit)
        try task.recordOutcome(AgentHistoryEntry(kind: .audit, attempt: 1, revision: "a",
                                                  summary: "Observed", outcome: "failed", evidence: ["test"]))
        try task.transition(to: .reviewing)
        rejects { try task.transition(to: .completed) }
        try task.transition(to: .investigating)
        require(!AgentPermission.allows(.writeBranch, role: .git, phase: task.phase))
        require(AgentPermission.allows(.read, role: .debugger, phase: task.phase))
        let target = AgentFindingTarget(repository: "owner/repository", branch: "native/phase1")
        let details = AgentFindingDetails(target: target, symptom: "Failure", expected: "Pass", actual: "Fail",
                                          explanation: "Mismatch", reproduction: "Run test",
                                          opposingEvidence: [], directEvidence: ["test"], impact: "Test",
                                          repairOptions: ["Fix mismatch"], unresolved: [])
        let finding = AgentFinding(id: UUID(), revision: "a", path: "src/a.swift", firstLine: 1, lastLine: 2, excerpt: "example", evidence: ["test"], confidence: .high, details: details)
        try task.recordFinding(finding)
        try task.transition(to: .repairApproval)
        let approval = AgentRepairApproval(finding: finding, taskID: task.id)
        let altered = AgentFinding(id: finding.id, revision: finding.revision, path: finding.path,
                                   firstLine: finding.firstLine, lastLine: finding.lastLine,
                                   excerpt: "different code", evidence: finding.evidence, confidence: finding.confidence, details: details)
        rejects { try task.approveRepair(approval, finding: altered, currentRevision: "a", currentTarget: target) }
        let alteredApproval = AgentRepairApproval(finding: altered, taskID: task.id)
        rejects { try task.approveRepair(alteredApproval, finding: altered, currentRevision: "a", currentTarget: target) }
        rejects { try task.approveRepair(approval, finding: finding, currentRevision: "b", currentTarget: target) }
        let wrongTarget = AgentFindingTarget(repository: target.repository, branch: "other")
        rejects { try task.approveRepair(approval, finding: finding, currentRevision: "a", currentTarget: wrongTarget) }
        try task.approveRepair(approval, finding: finding, currentRevision: "a", currentTarget: target)
        try task.beginAttempt(.repair, repair: AgentRepairIdentity(problem: "issue", change: "change"))
        rejects { try task.beginAttempt(.audit) }
        rejects { try task.transition(to: .verifying) }
        try task.recordOutcome(AgentHistoryEntry(kind: .repair, attempt: 1, revision: "a", summary: "repair", outcome: "failed", evidence: ["test"]))
        let repeated = AgentRepairIdentity(problem: "issue", change: "change")
        rejects { try task.beginAttempt(.alternativeRepair, repair: repeated) }
        require(task.attempts[.alternativeRepair] == nil)
        try task.pause()
        let fixtureRoot = ProcessInfo.processInfo.environment["AXFORGE_FIXTURE_ROOT"]
            .map { URL(fileURLWithPath: $0, isDirectory: true) } ?? FileManager.default.temporaryDirectory
        let directory = fixtureRoot.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = AgentTaskStore(directory: directory)
        let failingSave = AgentTaskStore(directory: directory) { stage in
            if stage == .rename { throw POSIXError(.ENOSPC) }
        }
        let failingSaveCoordinator = AgentCoordinator(store: failingSave)
        try await store.create(task)
        let checkpointURL = directory.appendingPathComponent(task.id.uuidString).appendingPathExtension("json")
        let originalCheckpoint = try Data(contentsOf: checkpointURL)
        for stage in AgentCheckpointFile.Stage.allCases {
            do {
                try AgentCheckpointFile.replace(Data("replacement".utf8), at: checkpointURL) { current in
                    if current == stage { throw POSIXError(.ENOSPC) }
                }
                fatalError("Checkpoint write unexpectedly succeeded at \(stage)")
            } catch let error as POSIXError {
                require(error.code == .ENOSPC)
            }
            let preserved = try Data(contentsOf: checkpointURL)
            let names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
            require(preserved == originalCheckpoint)
            require(!names.contains(where: { $0.hasPrefix(".axforge-") }))
        }
        task = try await store.load(task.id)
        require(task.phase == .paused)
        require(task.attempts[.repair] == 1)
        require(task.history.count == 2 && task.findings.count == 1)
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
        try await coordinator.startInvestigation(taskID: id)
        let investigating = try await store.load(id)
        require(investigating.phase == .investigating)
        require(!AgentPermission.allows(.writeBranch, role: .git, phase: investigating.phase))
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
            try await coordinator.execute(taskID: concurrentID, role: .coder, operation: .proposePatch,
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
        for mode: AgentGitTestRemote.Mode in [.lostResponse, .race] {
            var writing = try AgentTaskState(requirements: ["R3"], limits: limits)
            try writing.transition(to: .planning)
            try writing.transition(to: .implementing)
            try await store.create(writing)
            let remote = AgentGitTestRemote(initial: revision, updated: staleRevision, mode: mode)
            let writer = AgentGitWriter(scope: scope, remote: remote)
            do {
                try await coordinator.write(taskID: writing.id, writer: writer, expectedHEAD: staleRevision,
                                            changes: [change], problem: "R3", attempt: .repair)
                fatalError("Stale HEAD allowed")
            } catch AgentGitScopeError.staleRevision {}
            do {
                try await failingSaveCoordinator.write(taskID: writing.id, writer: writer, expectedHEAD: revision,
                                                       changes: [change], problem: "R3", attempt: .repair)
                fatalError("Sent a write before the reservation was durable")
            } catch let error as POSIXError where error.code == .ENOSPC {}
            let writesBefore = await remote.writes
            require(writesBefore == 0)
            let unreserved = try await otherStore.load(writing.id)
            require(unreserved.gitOperations == nil && unreserved.attempts[.repair] == nil)
            do {
                try await coordinator.write(taskID: writing.id, writer: writer, expectedHEAD: revision,
                                            changes: [change], problem: "R3", attempt: .repair)
                fatalError("Expected interrupted write")
            } catch is URLError {} catch AgentGitScopeError.staleRevision {}
            let checkpoint = try await otherStore.load(writing.id)
            guard let operation = checkpoint.gitOperations?.first else { fatalError("Missing reservation") }
            require(operation.diff?.first?.after == change.after && operation.commit == nil)
            if mode == .lostResponse {
                do {
                    try await failingSaveCoordinator.reconcileGit(taskID: writing.id, operationID: operation.id, writer: writer)
                    fatalError("Reconciliation succeeded despite failed persistence")
                } catch let error as POSIXError where error.code == .ENOSPC {}
                let stillUnresolved = try await otherStore.load(writing.id)
                require(stillUnresolved.gitOperations?.first?.commit == nil && stillUnresolved.attempts[.repair] == 1)
                let restarted = AgentCoordinator(store: otherStore)
                try await restarted.reconcileGit(taskID: writing.id, operationID: operation.id, writer: writer)
                let resolved = try await store.load(writing.id)
                require(resolved.history.first?.revision == staleRevision &&
                        resolved.gitOperations?.first?.commit == staleRevision)
            } else {
                do {
                    try await coordinator.reconcileGit(taskID: writing.id, operationID: operation.id, writer: writer)
                    fatalError("Missing commit reconciled")
                } catch AgentGitWriteError.unresolved {}
            }
            do {
                try await coordinator.write(taskID: writing.id, writer: writer, expectedHEAD: revision,
                                            changes: [change], problem: "R3", attempt: .repair)
                fatalError("Repeated write allowed")
            } catch AgentGitScopeError.staleRevision {} catch AgentStateError.pendingAttempt {}
            let writes = await remote.writes
            require(writes == 1)
        }
        let actions = AgentActionsReader(branch: "native/phase1", allowedWorkflows: [8], log: { id in
            precondition(id == 4)
            return "test log"
        }) { path, _ in
            if path.last == "jobs" {
                precondition(path == ["actions", "runs", "3", "attempts", "2", "jobs"])
                return Data("""
                    {"total_count":1,"jobs":[{"id":4,"run_id":3,"name":"check","head_sha":"\(revision)",
                    "status":"completed","conclusion":"timed_out","steps":[]}]}
                    """.utf8)
            }
            precondition(path == ["actions", "runs", "3"])
            return Data("""
                {"id":3,"workflow_id":8,"head_sha":"\(revision)","head_branch":"native/phase1",
                "event":"push","status":"completed","conclusion":"timed_out","run_attempt":2}
                """.utf8)
        }
        let jobs = try await actions.jobs(runID: 3, workflow: 8, revision: revision)
        require(jobs.first?.conclusion == "timed_out")
        let log = try await actions.failureLog(jobID: 4, runID: 3, workflow: 8, revision: revision)
        require(log == "test log")
        do {
            _ = try await actions.failureLog(jobID: 5, runID: 3, workflow: 8, revision: revision)
            fatalError("Accepted a log for a job outside the selected run")
        } catch AgentActionsError.denied {}
        do {
            _ = try await actions.jobs(runID: 3, workflow: 8, revision: staleRevision)
            fatalError("Accepted a run from an old commit")
        } catch AgentActionsError.mismatchedRun {}
        do {
            _ = try await actions.run(id: 3, workflow: 9, revision: revision)
            fatalError("Accepted a workflow outside the allowlist")
        } catch AgentActionsError.denied {}
        let wireRemote = try AgentGitHubWriteRemote(scope: scope, token: "test-only") { request in
            precondition(request.url?.absoluteString == "https://api.github.com/graphql")
            guard let body = request.httpBody,
                  let json = try JSONSerialization.jsonObject(with: body) as? [String: Any],
                  let query = json["query"] as? String else { fatalError("Missing GraphQL body") }
            if query.contains("mutation") {
                guard let variables = json["variables"] as? [String: Any],
                      let input = variables["input"] as? [String: Any],
                      let branch = input["branch"] as? [String: String],
                      let fileChanges = input["fileChanges"] as? [String: Any],
                      let additions = fileChanges["additions"] as? [[String: String]] else {
                    fatalError("Missing GitHub mutation fields")
                }
                precondition(input["expectedHeadOid"] as? String == revision)
                precondition(branch["branchName"] == "native/phase1")
                precondition(branch["repositoryNameWithOwner"] == "owner/repository")
                precondition(additions == [["path": change.path, "contents": change.after!.base64EncodedString()]])
                return Data("""
                    {"data":{"createCommitOnBranch":{"commit":{"oid":"\(staleRevision)"}}}}
                    """.utf8)
            }
            return Data("""
                {"data":{"repository":{"nameWithOwner":"owner/repository","viewerPermission":"WRITE",
                "defaultBranchRef":{"name":"main"},"ref":{"target":{"oid":"\(revision)"}}}}}
                """.utf8)
        }
        let created = try await wireRemote.create(operation)
        require(created == staleRevision)
        let context = String(repeating: "x", count: 48)
        let editA = AgentGitFileChange(path: change.path,
                                       before: Data((context + "old").utf8),
                                       after: Data((context + "new").utf8))
        let editB = AgentGitFileChange(path: change.path,
                                       before: Data(("unrelated" + context + "old").utf8),
                                       after: Data(("unrelated" + context + "new").utf8))
        let diffA = try AgentGitOperation(taskID: concurrentID, scope: scope, defaultBranch: "main",
                                          expectedHEAD: revision, observedHEAD: revision,
                                          phase: .implementing, changes: [editA])
        let diffB = try AgentGitOperation(taskID: concurrentID, scope: scope, defaultBranch: "main",
                                          expectedHEAD: staleRevision, observedHEAD: staleRevision,
                                          phase: .implementing, changes: [editB])
        require(diffA.changeIdentity != diffB.changeIdentity && diffA.editIdentity == diffB.editIdentity)
        let pass = AgentActionsReader(branch: "native/phase1", allowedWorkflows: [8]) { path, _ in
            if path.last == "jobs" {
                return Data("""
                    {"total_count":1,"jobs":[{"id":4,"run_id":3,"name":"check","head_sha":"\(revision)",
                    "status":"completed","conclusion":"success","steps":[
                    {"name":"Verify","number":1,"status":"completed","conclusion":"success"}]}]}
                    """.utf8)
            }
            return Data("""
                {"id":3,"workflow_id":8,"head_sha":"\(revision)","head_branch":"native/phase1",
                "event":"push","status":"completed","conclusion":"success","run_attempt":2}
                """.utf8)
        }
        var verificationLimits = limits
        verificationLimits[.audit] = 2
        var verifying = try AgentTaskState(requirements: ["R4"], limits: verificationLimits)
        try verifying.transition(to: .planning)
        try verifying.transition(to: .implementing)
        try verifying.transition(to: .verifying)
        let verifyingID = verifying.id
        try await store.create(verifying)
        do {
            try await coordinator.verifyActions(taskID: verifyingID, actions: pass, runID: 3, workflow: 8,
                                                revision: revision, requirements: ["R4": .init(job: "check", step: "Missing")],
                                                finalAudit: false)
            fatalError("Missing step accepted as verification evidence")
        } catch AgentActionsError.denied {}
        try await coordinator.verifyActions(taskID: verifyingID, actions: pass, runID: 3, workflow: 8,
                                            revision: revision, requirements: ["R4": .init(job: "check", step: "Verify")],
                                            finalAudit: false)
        let verified = try await store.load(verifyingID)
        require(verified.attempts[.audit] == 2 && verified.history.count == 2)
        require(verified.evidence["R4"] == "actions/run/3/attempt/2/job/4/step/1")
        // The existing Git fixture is confirmed in the store. Discover the push Run only once.
        try await store.update(concurrentID) { state in try state.transition(to: .verifying) }
        let transport = AgentActionsObservationFixture(revision: staleRevision)
        let monitor = AgentActionsReader(branch: "native/phase1", allowedWorkflows: [8]) { path, query in
            try await transport.get(path, query: query)
        }
        let waiting = try await coordinator.refreshActions(taskID: concurrentID, operationID: operation.id,
                                                           workflow: 8, actions: monitor)
        require(waiting.run?.id == 47 && waiting.run?.status == "queued")
        let reopened = AgentCoordinator(store: otherStore)
        let refreshed = try await reopened.refreshActions(taskID: concurrentID, operationID: operation.id,
                                                            workflow: 8, actions: monitor)
        let discoveries = await transport.discoveries
        require(refreshed.id == waiting.id && refreshed.run?.status == "completed" && discoveries == 1)
        let monitoringReport = try await otherStore.report(concurrentID)
        require(monitoringReport.actionsObservations?.first?.artifacts?.first?.id == 6)
        try await checkDocumentAndKnowledge(store: store, otherStore: otherStore, completed: completed,
                                            revision: revision, staleRevision: staleRevision,
                                            limits: limits, directory: directory)
        let retryRemote = AgentRetryFixture(revision: staleRevision)
        let retryReader = AgentActionsReader(branch: "native/phase1", allowedWorkflows: [9], retryWorkflows: [9],
                                             rerun: { id in try await retryRemote.rerun(id: id) }) { path, _ in
            try await retryRemote.get(path)
        }
        let failed = try await reopened.refreshActions(taskID: concurrentID, operationID: operation.id,
                                                        workflow: 9, actions: retryReader)
        require(failed.run?.conclusion == "startup_failure")
        do {
            try await reopened.retryActions(taskID: concurrentID, observationID: failed.id, actions: retryReader)
            fatalError("Expected a lost retry response")
        } catch is URLError {}
        let pendingRetry = try await store.load(concurrentID)
        require(pendingRetry.attempts[.transientCI] == 1)
        require(pendingRetry.actionsObservations?.last?.retries?.first?.observedAttempt == nil)
        await retryRemote.revealAttempt()
        try await reopened.control(taskID: concurrentID, .pause)
        try await coordinator.reconcileActionsRetry(taskID: concurrentID, observationID: failed.id, actions: retryReader)
        try await reopened.control(taskID: concurrentID, .resume)
        let resumedRetry = try await store.load(concurrentID)
        require(resumedRetry.actionsObservations?.last?.retries?.first?.observedAttempt == 2)
        do {
            try await reopened.retryActions(taskID: concurrentID, observationID: failed.id, actions: retryReader)
            fatalError("Queued attempt was retried")
        } catch AgentActionsError.denied {}
        let retryCalls = await retryRemote.calls
        require(retryCalls == 1)
        var planned = try AgentTaskState(requirements: ["A", "B"], limits: limits)
        try planned.configureRoleBudget(1)
        try planned.transition(to: .planning)
        let firstID = UUID()
        let secondID = UUID()
        let first = AgentWorkPlan.Unit(id: firstID, title: "First", requirements: ["A"], dependencies: [])
        let second = AgentWorkPlan.Unit(id: secondID, title: "Second", requirements: ["B"], dependencies: [firstID])
        rejects { try planned.installWorkPlan(AgentWorkPlan(units: [first])) }
        let cycle = AgentWorkPlan.Unit(id: firstID, title: "First", requirements: ["A"], dependencies: [secondID])
        rejects { try planned.installWorkPlan(AgentWorkPlan(units: [cycle, second])) }
        try planned.installWorkPlan(AgentWorkPlan(units: [second, first]))
        try planned.transition(to: .implementing)
        let claimed = try planned.claimWork()
        require(claimed?.id == firstID)
        rejects { _ = try planned.claimWork() }
        try planned.transition(to: .verifying)
        try planned.beginAttempt(.audit)
        try planned.recordOutcome(AgentHistoryEntry(kind: .audit, attempt: 1, revision: revision,
                                                     summary: "Verified", outcome: "passed", evidence: ["run/6"]))
        try planned.recordEvidence(requirement: "A", reference: "run/6", currentRevision: revision)
        try planned.transition(to: .reviewing)
        rejects { try planned.complete(currentRevision: revision) }
        try planned.verifyActiveWork(revision: revision)
        try planned.beginNextWork()
        let plannedID = planned.id
        try await store.create(planned)
        let next = try await otherStore.update(plannedID) { state in try state.claimWork() }
        require(next?.id == secondID)
        let proposed = try await coordinator.executeRole(taskID: plannedID, workID: secondID, role: .coder,
                                                         revision: revision, phase: .implementing, requirements: ["B"]) {
            AgentBoundRoleResponse(role: .coder, taskID: plannedID, workID: secondID, revision: revision,
                                   summary: "Proposal only", requirementIDs: ["B"], evidenceReferences: [],
                                   findings: [], proposedActions: [.proposePatch], unresolved: [])
        }
        require(proposed.workID == secondID)
        let recorded = try await otherStore.report(plannedID)
        require(recorded.roleAttempts?.first?.result == .proposed)
        do {
            _ = try await reopened.executeRole(taskID: plannedID, workID: secondID, role: .coder,
                                               revision: revision, phase: .implementing, requirements: ["B"]) {
                fatalError("Model started after its durable budget was exhausted")
            }
            fatalError("Role budget did not block execution")
        } catch AgentStateError.exhausted {}
        let blockedRole = try await store.report(plannedID)
        require(blockedRole.phase == .blocked && blockedRole.roleAttempts?.count == 1)
        var recovering = try AgentTaskState(requirements: ["A"], limits: limits)
        try recovering.configureRoleBudget(4)
        try recovering.transition(to: .planning)
        try recovering.installWorkPlan(AgentWorkPlan(units: [first]))
        try recovering.transition(to: .implementing)
        _ = try recovering.claimWork()
        let recoveryID = recovering.id
        try await store.create(recovering)
        do {
            let lease = try await store.acquireRoleLease(recoveryID)
            defer { withExtendedLifetime(lease) {} }
            _ = try await store.update(recoveryID) { state in
                try state.reserveRole(.coder, workID: firstID, revision: revision,
                                      expectedPhase: .implementing, requirementIDs: ["A"])
            }
            do {
                _ = try await otherStore.recoverRoleAttempt(recoveryID)
                fatalError("Recovery interrupted a live role")
            } catch AgentCoordinatorError.busy {}
        }
        let didRecover = try await otherStore.recoverRoleAttempt(recoveryID)
        require(didRecover)
        let recovered = try await store.load(recoveryID)
        require(recovered.roleAttempts?.count == 1 && recovered.roleAttempts?.first?.result == .interrupted)
        require(recovered.phase == .paused && recovered.resumePhase == .implementing && recovered.activeWorkID == firstID)
        require(recovered.faults?.last?.component == .coder && recovered.faults?.last?.kind == .interrupted)
        let didRecoverAgain = try await otherStore.recoverRoleAttempt(recoveryID)
        require(!didRecoverAgain)
        try await coordinator.control(taskID: recoveryID, .resume)
        var interruptedAudit = try AgentTaskState(requirements: ["A"], limits: limits)
        try interruptedAudit.transition(to: .planning)
        try interruptedAudit.transition(to: .implementing)
        try interruptedAudit.transition(to: .verifying)
        try interruptedAudit.transition(to: .reviewing)
        try interruptedAudit.reserveReadOnlyActionsAudit(kind: .finalAudit, revision: revision)
        let interruptedID = interruptedAudit.id
        try await store.create(interruptedAudit)
        do {
            let lease = try await store.acquireRoleLease(interruptedID)
            defer { withExtendedLifetime(lease) {} }
            do {
                _ = try await otherStore.recoverReadOnlyActionsAudit(interruptedID)
                fatalError("Recovery interrupted live Actions verification")
            } catch AgentCoordinatorError.busy {}
        }
        do {
            _ = try await failingSave.recoverReadOnlyActionsAudit(interruptedID)
            fatalError("Recovered Actions audit without persisting its outcome")
        } catch let error as POSIXError where error.code == .ENOSPC {}
        let unmodifiedAudit = try await store.load(interruptedID)
        require(unmodifiedAudit.readOnlyActionsAudit != nil && unmodifiedAudit.phase == .reviewing)
        require(unmodifiedAudit.attempts[.finalAudit] == 1 && unmodifiedAudit.history.isEmpty && unmodifiedAudit.evidence.isEmpty)
        let recoveredAudit = try await otherStore.recoverReadOnlyActionsAudit(interruptedID)
        require(recoveredAudit)
        let auditCheckpoint = try await otherStore.load(interruptedID)
        require(auditCheckpoint.phase == .paused && auditCheckpoint.readOnlyActionsAudit == nil)
        require(auditCheckpoint.attempts[.finalAudit] == 1 && auditCheckpoint.history.last?.outcome == "failed")
        require(auditCheckpoint.evidence.isEmpty)
        let duplicateAuditRecovery = try await otherStore.recoverReadOnlyActionsAudit(interruptedID)
        require(!duplicateAuditRecovery)
        try await coordinator.control(taskID: interruptedID, .resume)
        let resumedAudit = try await store.load(interruptedID)
        require(resumedAudit.phase == .reviewing && resumedAudit.attempts[.finalAudit] == 1)
        let nextCoder = try await coordinator.implementationRoleContext(taskID: recoveryID, revision: revision)
        require(nextCoder?.role == .coder)
        _ = try await coordinator.executeRole(taskID: recoveryID, workID: firstID, role: .coder,
                                               revision: revision, phase: .implementing, requirements: ["A"],
                                               followSchedule: true) {
            AgentBoundRoleResponse(role: .coder, taskID: recoveryID, workID: firstID, revision: revision,
                                   summary: "Proposed", requirementIDs: ["A"], evidenceReferences: [],
                                   findings: [], proposedActions: [.proposePatch], unresolved: [])
        }
        let unchecked = try await coordinator.implementationRoleContext(taskID: recoveryID, revision: revision)
        require(unchecked == nil)
        let reviewRemote = AgentGitTestRemote(initial: revision, updated: staleRevision, mode: .lostResponse)
        let reviewWriter = AgentGitWriter(scope: scope, remote: reviewRemote)
        try await coordinator.stagePatchForReview(taskID: recoveryID, writer: reviewWriter,
                                                  expectedHEAD: revision, changes: [change])
        let nextReviewer = try await coordinator.implementationRoleContext(taskID: recoveryID, revision: revision)
        require(nextReviewer?.role == .reviewer && nextReviewer?.proposals.count == 1)
        guard let firstPatch = nextReviewer?.patch else { fatalError("Missing staged patch") }
        _ = try await coordinator.executeRole(taskID: recoveryID, workID: firstID, role: .reviewer,
                                               revision: revision, phase: .implementing, requirements: ["A"],
                                               followSchedule: true, patchID: firstPatch.id) {
            AgentBoundRoleResponse(role: .reviewer, taskID: recoveryID, workID: firstID, revision: revision,
                                   summary: "Rejected", requirementIDs: ["A"], evidenceReferences: [],
                                   findings: ["Missing evidence"], proposedActions: [], unresolved: [],
                                   reviewAccepted: false)
        }
        let rejectedPlan = try await coordinator.implementationRoleContext(taskID: recoveryID, revision: revision)
        require(rejectedPlan == nil)
        let newRevision = try await coordinator.implementationRoleContext(taskID: recoveryID, revision: staleRevision)
        require(newRevision?.role == .coder && newRevision?.proposals.isEmpty == true)
        try await store.update(recoveryID) { try $0.requestReviewRevision(patchID: firstPatch.id) }
        let revisionContext = try await coordinator.implementationRoleContext(taskID: recoveryID, revision: revision)
        require(revisionContext?.role == .coder && revisionContext?.patch?.id == firstPatch.id)
        require(revisionContext?.proposals.contains(where: { $0.reviewAccepted == false }) == true)
        let invalidated = try await store.load(recoveryID)
        rejects { try invalidated.requireReviewedPatch(firstPatch) }
        try await checkAutonomousRepair(store: store, otherStore: otherStore, coordinator: coordinator,
                                        first: first, scope: scope, change: change, revision: revision,
                                        staleRevision: staleRevision, limits: limits, directory: directory)
        let invalidDirectory = directory.appendingPathComponent("file-instead-of-directory")
        let marker = Data("must survive".utf8)
        try marker.write(to: invalidDirectory)
        let refusingStore = AgentTaskStore(directory: invalidDirectory)
        do {
            try await refusingStore.create(try AgentTaskState(requirements: ["A"], limits: limits))
            fatalError("Unexpected write through broken checkpoint storage")
        } catch {}
        let survivingBytes = try Data(contentsOf: invalidDirectory)
        require(survivingBytes == marker)
        let unaffected = try await store.load(recoveryID)
        require(unaffected.id == recoveryID)
        try await checkDispatchRecovery(coordinator: coordinator, reopened: reopened, store: store,
                                        failingSave: failingSaveCoordinator,
                                        taskID: concurrentID, operationID: operation.id, revision: staleRevision)
        let handoff = try await store.report(id).portableHandoff
        require(handoff.contains(id.uuidString) && handoff.contains("R1"))
        require(handoff.contains("src/a.swift:1") && !handoff.contains("example"))
        try await checkIsolatedEvidenceImport()
        print("Agent core checks passed")
    }

    static func checkDocumentAndKnowledge(store: AgentTaskStore, otherStore: AgentTaskStore,
                                          completed: AgentTaskState, revision: String, staleRevision: String,
                                          limits: [AgentAttempt: Int], directory: URL) async throws {
        let reportSource = AgentInstruction.Requirement(id: "R5", page: 1, firstLine: 1, lastLine: 1,
                                                        original: "固定モデルを維持", description: "モデルを固定",
                                                        mandatory: true, constraints: [],
                                                        dependencies: [], paths: [], verification: "固定CPU参照")
        let incompleteDocument = AgentInstruction(id: UUID(), pages: [
            .init(number: 1, text: "固定モデルを維持"), .init(number: 2, text: nil)
        ], requirements: [reportSource])
        do {
            try incompleteDocument.validate(expectedMandatory: ["R5"])
            fatalError("Unreadable page ignored")
        } catch AgentInstruction.ValidationError.unreadablePages(let pages) {
            require(pages == [2])
        }
        let instruction = AgentInstruction(id: UUID(), pages: [.init(number: 1, text: "固定モデルを維持")],
                                           requirements: [reportSource])
        var documented = try AgentTaskState(requirements: ["R5"], limits: limits)
        try documented.bindInstruction(instruction)
        try await store.create(documented)
        let document = try await otherStore.load(documented.id)
        require(document.instruction?.requirements.first?.original == "固定モデルを維持")
        let workID = UUID()
        let roleResponse = AgentBoundRoleResponse(role: .coder, taskID: documented.id, workID: workID,
                                                  revision: revision, summary: "変更案", requirementIDs: ["R5"],
                                                  evidenceReferences: ["test"], findings: [],
                                                  proposedActions: [.proposePatch], unresolved: [],
                                                  edits: [.init(path: "native/App.swift", beforeSHA256: nil, replacement: "text")])
        let roleJSON = String(decoding: try JSONEncoder().encode(roleResponse), as: UTF8.self)
        _ = try AgentRolePrompt.decodeBound(roleJSON, role: .coder, taskID: documented.id, workID: workID,
                                            revision: revision, phase: .implementing, allowedRequirements: ["R5"],
                                            knownEvidence: ["test"], maximumBytes: 8192)
        rejects {
            _ = try AgentRolePrompt.decodeBound(roleJSON, role: .coder, taskID: documented.id, workID: workID,
                                                revision: staleRevision, phase: .implementing,
                                                allowedRequirements: ["R5"], knownEvidence: ["test"], maximumBytes: 8192)
        }
        rejects {
            _ = try AgentRolePrompt.decodeBound(roleJSON, role: .coder, taskID: documented.id, workID: workID,
                                                revision: revision, phase: .investigating,
                                                allowedRequirements: ["R5"], knownEvidence: ["test"], maximumBytes: 8192)
        }
        let knowledge = AgentKnowledgeStore(file: directory.appendingPathComponent("knowledge.json"))
        let entry = AgentKnowledgeEntry(id: "memory-one", namespace: "Patterns", revision: revision, source: "run/1",
                                        text: "分割推論のメモリ使用量を比較", verified: true,
                                        metadata: AgentKnowledgeMetadata(project: "AxForge", roles: [.debugger]))
        try await knowledge.remember(entry, verifiedTask: completed, evidenceRequirement: "R1")
        let index = try await knowledge.index()
        let matches = try index.search(query: "推論メモリ", namespaces: ["Patterns"], maximumBytes: 8192,
                                       maximumResults: 4, project: "AxForge", role: .debugger)
        require(matches.map(\.id) == ["memory-one"])
        let otherProject = try index.search(query: "メモリ", namespaces: ["Patterns"], maximumBytes: 8192,
                                            maximumResults: 4, project: "Other", role: .debugger)
        require(otherProject.isEmpty)
        let archive = try await knowledge.exportArchive()
        let imported = AgentKnowledgeStore(file: directory.appendingPathComponent("imported.json"))
        try await imported.importArchive(archive)
        let hypotheses = try await imported.load()
        require(hypotheses.count == 1 && hypotheses.first?.verified == false)
        try await knowledge.disable(id: "memory-one")
        let disabled = try await knowledge.index()
        let ignored = try disabled.search(query: "メモリ", namespaces: ["Patterns"], maximumBytes: 8192,
                                          maximumResults: 4, project: "AxForge", role: .debugger)
        require(ignored.isEmpty)
        let reportDirectory = directory.appendingPathComponent("task-list")
        let reportStore = AgentTaskStore(directory: reportDirectory)
        try await reportStore.create(documented)
        let corruptID = UUID()
        let corrupt = reportDirectory.appendingPathComponent(corruptID.uuidString + ".json")
        let corruptBytes = Data("{".utf8)
        try corruptBytes.write(to: corrupt)
        do {
            try await reportStore.update(corruptID) { _ -> Void in fatalError("Mutated unreadable checkpoint") }
            fatalError("Updated unreadable checkpoint")
        } catch is DecodingError {}
        let listing = try await reportStore.reports()
        require(listing.reports.map(\.taskID) == [documented.id] && listing.unreadable == 1)
        let preservedCorruption = try Data(contentsOf: corrupt)
        require(preservedCorruption == corruptBytes)
    }

    static func checkAutonomousRepair(store: AgentTaskStore, otherStore: AgentTaskStore, coordinator: AgentCoordinator,
                                      first: AgentWorkPlan.Unit, scope: AgentGitScope, change: AgentGitFileChange,
                                      revision: String, staleRevision: String, limits: [AgentAttempt: Int],
                                      directory: URL) async throws {
        let firstID = first.id
        let reviewRemote = AgentGitTestRemote(initial: revision, updated: staleRevision, mode: .lostResponse)
        let reviewWriter = AgentGitWriter(scope: scope, remote: reviewRemote)
        var repairLimits = limits
        repairLimits[.repair] = 2
        var newPlanTask = try AgentTaskState(requirements: ["A"], limits: repairLimits)
        try newPlanTask.configureRoleBudget(8)
        let sourceRequirement = AgentInstruction.Requirement(id: "A", page: 1, firstLine: 1, lastLine: 1,
                                                              original: "Add the file", description: "Add the file",
                                                              mandatory: true, constraints: [], dependencies: [],
                                                              paths: [change.path], verification: "Verify file")
        try newPlanTask.bindInstruction(AgentInstruction(id: UUID(), pages: [.init(number: 1, text: "Add the file")],
                                                        requirements: [sourceRequirement]))
        let originalAuthorization = AgentAutonomyAuthorization(
            target: AgentFindingTarget(repository: scope.repository, branch: scope.branch),
            directories: [], filePaths: [change.path, AgentRuntimeReproductionRequest.boundaryPath],
            requirements: ["A"])
        require(originalAuthorization.isValid)
        for unsafePath in ["native/../package.json", ".github/workflows/build.yml", "/native", "native//App.swift"] {
            require(!AgentAutonomyAuthorization(target: originalAuthorization.target,
                                                 directories: [], filePaths: [unsafePath], requirements: ["A"]).isValid)
        }
        require(!AgentAutonomyAuthorization(target: .init(repository: "owner/repository", branch: "main"),
                                             directories: ["native"], filePaths: [], requirements: ["A"]).isValid)
        try newPlanTask.authorizeAutonomy(originalAuthorization)
        rejects {
            try newPlanTask.authorizeAutonomy(AgentAutonomyAuthorization(
                target: originalAuthorization.target, directories: ["native"], filePaths: [], requirements: ["A"]))
        }
        let runSettings = AgentExecutionSettings(workflow: 80, job: "build", step: "Check",
                                                 contextLimit: 1024, maximumNewTokens: 256, reproductionWorkflow: 81)
        try newPlanTask.configureExecution(runSettings)
        rejects { try newPlanTask.configureExecution(.init(workflow: 0, job: "", step: "",
                                                           contextLimit: 0, maximumNewTokens: 10)) }
        let exactScope = AgentGitScope(repository: scope.repository, branch: scope.branch,
                                       allowedDirectories: [], allowedFiles: [change.path])
        try exactScope.validateWrite(repository: scope.repository, branch: scope.branch, defaultBranch: "main",
                                     expectedRevision: revision, currentRevision: revision,
                                     paths: [change.path], phase: .implementing)
        rejects {
            try exactScope.validateWrite(repository: scope.repository, branch: scope.branch, defaultBranch: "main",
                                         expectedRevision: revision, currentRevision: revision,
                                         paths: ["native/Unauthorized.swift"], phase: .implementing)
        }
        try newPlanTask.transition(to: .planning)
        try checkClarificationCheckpoint(newPlanTask, revision: revision, target: originalAuthorization.target)
        try await checkRoleGenerationFault(checkpoint: newPlanTask, role: .planner, workID: newPlanTask.id,
                                           revision: revision, directory: directory)
        var independent = newPlanTask
        try independent.stop()
        try independent.startIndependentInvestigation()
        rejects { _ = try independent.validateAutonomousTarget(originalAuthorization.target) }
        let planTaskID = newPlanTask.id
        try await store.create(newPlanTask)
        _ = try await coordinator.executeRole(taskID: planTaskID, workID: planTaskID, role: .planner,
                                               revision: revision, phase: .planning, requirements: ["A"]) {
            AgentBoundRoleResponse(role: .planner, taskID: planTaskID, workID: planTaskID, revision: revision,
                                   summary: "Plan", requirementIDs: ["A"], evidenceReferences: [], findings: [],
                                   proposedActions: [], unresolved: [], workPlan: AgentWorkPlan(units: [first]))
        }
        let planning = try await store.load(planTaskID)
        guard let proposal = planning.roleAttempts?.last else { fatalError("Missing Planner proposal") }
        require(planning.workPlan == nil && planning.executionSettings?.workflow == 80)
        let staleWriter = AgentGitWriter(scope: scope,
            remote: AgentGitTestRemote(initial: staleRevision, updated: revision, mode: .lostResponse))
        do {
            try await coordinator.acceptAutonomousPlannerProposal(taskID: planTaskID, attemptID: proposal.id,
                                                                  writer: staleWriter, impact: .withinApprovedRequirements)
            fatalError("Accepted old Planner proposal")
        } catch AgentStateError.staleApproval {}
        do {
            try await coordinator.acceptAutonomousPlannerProposal(taskID: planTaskID, attemptID: proposal.id,
                                                                  writer: reviewWriter, impact: .majorSpecificationChange)
            fatalError("Major change accepted automatically")
        } catch AgentStateError.staleApproval {}
        try await coordinator.acceptAutonomousPlannerProposal(taskID: planTaskID, attemptID: proposal.id,
                                                              writer: reviewWriter, impact: .withinApprovedRequirements)
        _ = try await store.update(planTaskID) { state in
            try state.transition(to: .implementing)
            return try state.claimWork()
        }
        let sourceFiles = try await coordinator.autonomousRoleInput(taskID: planTaskID, writer: reviewWriter,
                                                                      revision: revision, paths: [change.path])
        require(sourceFiles.source.first?.path == change.path && sourceFiles.source.first?.beforeSHA256 == nil)
        do {
            _ = try await coordinator.autonomousRoleInput(taskID: planTaskID, writer: reviewWriter,
                                                          revision: revision, paths: ["native/Unapproved.swift"])
            fatalError("Read a file outside initial authorization")
        } catch AgentStateError.staleApproval {}
        let coderCheckpoint = try await store.load(planTaskID)
        try await checkRoleGenerationFault(checkpoint: coderCheckpoint, role: .coder, workID: firstID,
                                           revision: revision, directory: directory)
        _ = try await coordinator.executeRole(taskID: planTaskID, workID: firstID, role: .coder,
                                               revision: revision, phase: .implementing, requirements: ["A"]) {
            AgentBoundRoleResponse(role: .coder, taskID: planTaskID, workID: firstID, revision: revision,
                                   summary: "Proposed", requirementIDs: ["A"], evidenceReferences: [], findings: [],
                                   proposedActions: [.proposePatch], unresolved: [],
                                   edits: [.init(path: change.path, beforeSHA256: nil, replacement: "new")])
        }
        let falseBase = AgentProposedEdit(path: change.path, beforeSHA256: String(repeating: "a", count: 64),
                                          replacement: "new")
        do {
            _ = try await reviewWriter.prepareProposedEdits(taskID: planTaskID, expectedHEAD: revision, edits: [falseBase])
            fatalError("Accepted a fabricated before hash")
        } catch AgentGitWriteError.baseMismatch {}
        try await coordinator.stageCoderProposal(taskID: planTaskID, writer: reviewWriter, expectedHEAD: revision)
        let staged = try await store.load(planTaskID)
        guard let reviewed = staged.patchReview?.patch else { fatalError("Missing staged patch") }
        for role: AgentRole in [.reviewer, .guardian] {
            try await checkRoleGenerationFault(checkpoint: try await store.load(planTaskID), role: role,
                                               workID: firstID, revision: revision, directory: directory,
                                               patchID: reviewed.id)
            _ = try await coordinator.executeRole(taskID: planTaskID, workID: firstID, role: role,
                                                   revision: revision, phase: .implementing, requirements: ["A"],
                                                   followSchedule: true, patchID: reviewed.id) {
                AgentBoundRoleResponse(role: role, taskID: planTaskID, workID: firstID, revision: revision,
                                       summary: "Approved", requirementIDs: ["A"], evidenceReferences: [], findings: [],
                                       proposedActions: [], unresolved: [], reviewAccepted: true)
            }
        }
        let changed = AgentGitFileChange(path: change.path, before: nil, after: Data("other".utf8))
        do {
            try await coordinator.write(taskID: planTaskID, writer: reviewWriter, expectedHEAD: revision,
                                        changes: [changed], problem: "A", attempt: .repair)
            fatalError("Unreviewed payload sent")
        } catch AgentStateError.staleApproval {}
        let sendsAfterMismatch = await reviewRemote.writes
        require(sendsAfterMismatch == 0)
        let autonomousTarget = originalAuthorization.target
        let ready = try await coordinator.inspectAutonomousTask(taskID: planTaskID, revision: revision, target: autonomousTarget)
        require(ready.step == .write(reviewed.id) && ready.requirements == ["A"])
        let manualStore = AgentTaskStore(directory: directory.appendingPathComponent("manual"))
        let manualCoordinator = AgentCoordinator(store: manualStore)
        try await manualStore.create(try await store.load(planTaskID))
        let badApproval = AgentSpecificationApproval(id: UUID(), patchID: reviewed.id, changeIdentity: "wrong")
        do {
            try await manualCoordinator.recordUserSpecificationApproval(taskID: planTaskID, approval: badApproval)
            fatalError("Accepted an approval for different bytes")
        } catch AgentStateError.staleApproval {}
        let explicitApproval = AgentSpecificationApproval(id: UUID(), patchID: reviewed.id,
                                                            changeIdentity: reviewed.changeIdentity)
        try await manualCoordinator.recordUserSpecificationApproval(taskID: planTaskID, approval: explicitApproval)
        let manualRemote = AgentGitTestRemote(initial: revision, updated: staleRevision, mode: .lostResponse)
        let manualWriter = AgentGitWriter(scope: scope, remote: manualRemote)
        do {
            try await manualCoordinator.writeWithSpecificationApproval(taskID: planTaskID, writer: manualWriter,
                                                                        approvalID: explicitApproval.id,
                                                                        problem: "A", attempt: .repair)
            fatalError("Expected mock lost response after approved write")
        } catch is URLError {}
        let manualWrites = await manualRemote.writes
        let manualState = try await manualStore.load(planTaskID)
        require(manualWrites == 1 && manualState.specificationApproval == nil)
        do {
            try await coordinator.writeAutonomously(taskID: planTaskID, writer: reviewWriter, expectedPatchID: UUID(),
                                                     problem: "A", attempt: .repair, impact: .withinApprovedRequirements)
            fatalError("Accepted a substituted patch ID")
        } catch AgentStateError.staleApproval {}
        do {
            try await coordinator.writeAutonomously(taskID: planTaskID, writer: reviewWriter, expectedPatchID: reviewed.id, problem: "A",
                                                     attempt: .repair, impact: .scopeExpansion)
            fatalError("Unapproved scope expansion")
        } catch AgentStateError.staleApproval {}
        do {
            try await coordinator.write(taskID: planTaskID, writer: reviewWriter, expectedHEAD: revision,
                                        changes: [change], problem: "A", attempt: .repair)
            fatalError("Legacy path bypassed initial authorization checks")
        } catch AgentStateError.staleApproval {}
        do {
            try await coordinator.writeAutonomously(taskID: planTaskID, writer: reviewWriter, expectedPatchID: reviewed.id, problem: "A",
                                                     attempt: .repair, impact: .withinApprovedRequirements)
            fatalError("Expected mock lost response")
        } catch is URLError {}
        let sendsAfterApproval = await reviewRemote.writes
        require(sendsAfterApproval == 1)
        let pendingState = try await store.load(planTaskID)
        guard let pendingWrite = pendingState.gitOperations?.last else { fatalError("Missing operation ID") }
        require(pendingWrite.workID == firstID)
        let waitingForRemote = try await coordinator.inspectAutonomousTask(taskID: planTaskID, revision: staleRevision,
                                                                           target: autonomousTarget)
        require(waitingForRemote.step == .waitingForReconciliation)
        try await coordinator.reconcileGit(taskID: planTaskID, operationID: pendingWrite.id, writer: reviewWriter)
        let afterRestart = AgentCoordinator(store: otherStore)
        let committedStep = try await afterRestart.inspectAutonomousTask(taskID: planTaskID, revision: staleRevision,
                                                                        target: autonomousTarget).step
        require(committedStep == .startVerification(pendingWrite.id))
        try await afterRestart.advanceAutonomousCheckpoint(taskID: planTaskID, step: committedStep,
                                                            revision: staleRevision, target: autonomousTarget)
        let verifyStep = try await afterRestart.inspectAutonomousTask(taskID: planTaskID, revision: staleRevision,
                                                                     target: autonomousTarget).step
        require(verifyStep == .verify(pendingWrite.id))
        let failedCI = AgentActionsReader(branch: "native/phase1", allowedWorkflows: [80]) { path, _ in
            let run = """
                {"id":71,"workflow_id":80,"head_sha":"\(staleRevision)","head_branch":"native/phase1",
                "event":"push","status":"completed","conclusion":"failure","run_attempt":1}
                """
            switch path.last {
            case "runs": return Data("{\"total_count\":1,\"workflow_runs\":[\(run)]}".utf8)
            case "71": return Data(run.utf8)
            case "jobs": return Data("""
                {"total_count":1,"jobs":[{"id":51,"run_id":71,"head_sha":"\(staleRevision)","name":"build",
                "status":"completed","conclusion":"failure",
                "steps":[{"name":"Check","number":2,"status":"completed","conclusion":"failure"}]}]}
                """.utf8)
            case "artifacts": return Data(#"{"total_count":0,"artifacts":[]}"#.utf8)
            default: fatalError("Unexpected CI test endpoint")
            }
        }
        let failedObservation = try await afterRestart.refreshActions(taskID: planTaskID, operationID: pendingWrite.id,
                                                                     workflow: 80, actions: failedCI)
        let failureChecks = await failedCI.failedChecks(in: failedObservation, requirements: ["A": .init(job: "build", step: "Check")])
        require(failureChecks.count == 1)
        let observedDiagnostic = AgentFailureDiagnostic.extract("\(change.path):1:1: error: fixture error",
                                                                allowedPaths: [change.path])
        try await afterRestart.replanAfterAutonomousFailure(taskID: planTaskID, operationID: pendingWrite.id,
                                                            observationID: failedObservation.id, revision: staleRevision,
                                                            target: autonomousTarget, failures: failureChecks,
                                                            diagnostics: observedDiagnostic)
        let plannedRepair = try await store.load(planTaskID)
        require(plannedRepair.repairContext?.runID == 71 && plannedRepair.repairContext?.failures.first?.step == 2)
        require(plannedRepair.patchReview == nil && plannedRepair.attempts[.repair] == 1)
        let repairStep = try plannedRepair.nextAutonomousStep(revision: staleRevision, target: autonomousTarget)
        require(repairStep == .diagnose)
        try await checkRoleGenerationFault(checkpoint: plannedRepair, role: .debugger, workID: firstID,
                                           revision: staleRevision, directory: directory)
        let diagnosticsA = AgentFailureDiagnostic.extract("2027-01-01T00:00:00Z /home/build/\(change.path):9:2: error: missing input",
                                                         allowedPaths: [change.path])
        let diagnosticsB = AgentFailureDiagnostic.extract("/another/build/\(change.path):9:2: error: invalid output",
                                                         allowedPaths: [change.path])
        require(diagnosticsA.first?.path == change.path && diagnosticsA.first?.line == 9)
        require(diagnosticsA.first?.signature != diagnosticsB.first?.signature)
        let runtimeDiagnostics = AgentFailureDiagnostic.extract(
            "prefix /build/\(change.path):12: Precondition failed: fixture\nOutside.swift:1: Fatal error: unrelated",
            allowedPaths: [change.path])
        require(runtimeDiagnostics.count == 1 && runtimeDiagnostics.first?.line == 12 &&
                runtimeDiagnostics.first?.category == "runtime failure" && runtimeDiagnostics.first?.canReplay == true)
        do {
            _ = try await afterRestart.executeRole(taskID: planTaskID, workID: firstID, role: .debugger,
                                                    revision: staleRevision, phase: .investigating, requirements: ["A"]) {
                AgentBoundRoleResponse(role: .debugger, taskID: planTaskID, workID: firstID, revision: staleRevision,
                                       summary: "Unsupported", requirementIDs: ["A"], evidenceReferences: [], findings: [],
                                       proposedActions: [], unresolved: [])
            }
            fatalError("Accepted a diagnosis without evidence")
        } catch AgentStateError.missingEvidence {}
        let diagnosisRef = "actions/run/71/attempt/1/job/51/step/2"
        _ = try await afterRestart.executeRole(taskID: planTaskID, workID: firstID, role: .debugger,
                                               revision: staleRevision, phase: .investigating, requirements: ["A"]) {
            AgentBoundRoleResponse(role: .debugger, taskID: planTaskID, workID: firstID, revision: staleRevision,
                                   summary: "Investigate input validation", requirementIDs: ["A"],
                                   evidenceReferences: [diagnosisRef], findings: ["Check input handling"],
                                   proposedActions: [.read], unresolved: ["Reproduce"])
        }
        let planningStep = try await afterRestart.inspectAutonomousTask(taskID: planTaskID, revision: staleRevision,
                                                                        target: autonomousTarget).step
        require(planningStep == .planRepair)
        do {
            _ = try await afterRestart.executeRole(taskID: planTaskID, workID: firstID, role: .planner,
                                                  revision: staleRevision, phase: .investigating, requirements: ["A"]) {
                AgentBoundRoleResponse(role: .planner, taskID: planTaskID, workID: firstID, revision: staleRevision,
                                       summary: "Scope expansion", requirementIDs: ["A"], evidenceReferences: [diagnosisRef],
                                       findings: [], proposedActions: [], unresolved: [],
                                       repairPlan: AgentRepairPlan(hypothesis: "Input", approach: "Change build infrastructure",
                                                                  paths: [".github/workflows/build.yml"], checks: ["Check"]))
            }
            fatalError("Accepted a repair plan outside the approved scope")
        } catch AgentStateError.staleApproval {}
        _ = try await afterRestart.executeRole(taskID: planTaskID, workID: firstID, role: .planner,
                                               revision: staleRevision, phase: .investigating, requirements: ["A"]) {
            AgentBoundRoleResponse(role: .planner, taskID: planTaskID, workID: firstID, revision: staleRevision,
                                   summary: "Repair input validation", requirementIDs: ["A"], evidenceReferences: [diagnosisRef],
                                   findings: [], proposedActions: [], unresolved: [],
                                   repairPlan: AgentRepairPlan(hypothesis: "Input", approach: "Validate inputs at the boundary",
                                                              paths: [change.path], checks: ["Check required workflow"]))
        }
        try await afterRestart.advanceAutonomousCheckpoint(taskID: planTaskID, step: .resumeAfterDiagnosis,
                                                            revision: staleRevision, target: autonomousTarget)
        let diagnosedStep = try await afterRestart.inspectAutonomousTask(taskID: planTaskID, revision: staleRevision,
                                                                        target: autonomousTarget).step
        require(diagnosedStep == .runRole(.coder))
        let settingsMapping = AgentExecutionSettings(
            workflow: 80, job: "", step: "", contextLimit: 1024, maximumNewTokens: 256,
            checksByRequirement: ["A": .init(job: "build", step: "Compile"),
                                  "B": .init(job: "test", step: "Run")])
        require(settingsMapping.resolveChecks(for: ["A"]) == nil)
        require(settingsMapping.resolveChecks(for: ["A", "B"])?.values.count == 2)
        require(settingsMapping.resolveChecks(for: ["A", "B"])?["B"]?.step == "Run")

        let fileApproval = AgentAutonomyAuthorization(target: autonomousTarget, directories: ["native"],
            filePaths: [change.path], requirements: ["A"])
        let inferredPaths = try fileApproval.developmentPaths(declared: [])
        require(inferredPaths == [change.path])
        rejects { _ = try fileApproval.developmentPaths(declared: ["outside.swift"]) }
        let directoryOnly = AgentAutonomyAuthorization(target: autonomousTarget, directories: ["native"],
            filePaths: [], requirements: ["A"])
        rejects { _ = try directoryOnly.developmentPaths(declared: []) }

        let timeout = AgentTaskFault.classify(URLError(.timedOut))
        require(timeout == .timedOut)
        try await afterRestart.recordAutonomousFault(taskID: planTaskID, component: .reviewer, kind: timeout)
        let failedReport = try await otherStore.report(planTaskID)
        require(failedReport.faults?.last?.component == .reviewer)
        require(failedReport.faults?.last?.recovery == .resumeFromCheckpoint)
        require(failedReport.phase == .implementing && failedReport.gitOperations?.last?.commit == staleRevision)
        let faultID = try await otherStore.update(planTaskID) { state in state.beginFaultRecovery() }
        guard let faultID else { fatalError("Missing fault recovery record") }
        try await otherStore.update(planTaskID) { state in state.finishFaultRecovery(faultID, outcome: "checkpoint resumed") }
        let recoveredReport = try await store.report(planTaskID)
        require(recoveredReport.faults?.last?.recoveryAttempts == 1)
        require(recoveredReport.faults?.last?.recoveryResult == "checkpoint resumed")

        FileHandle.standardError.write(Data("Core fixture: independent repair transition\n".utf8))
        try await checkIndependentRepair(checkpoint: plannedRepair, scope: scope, revision: staleRevision,
                                         path: change.path, directory: directory.appendingPathComponent("independent"))
        rejects { _ = try AgentRoleKnowledgeContext.mandatoryContext(from: nil, required: ["A"]) }
        let brokenKnowledgeURL = directory.appendingPathComponent("unreadable-knowledge.json")
        let originalKnowledgeBytes = Data("{".utf8)
        try originalKnowledgeBytes.write(to: brokenKnowledgeURL)
        let broken = AgentKnowledgeStore(file: brokenKnowledgeURL)
        let degraded = try await coordinator.nativeRoleKnowledge(taskID: planTaskID, role: .coder,
                                                                  requirementIDs: ["A"], knowledge: broken)
        require(degraded.mandatory.map(\.id) == ["A"] && degraded.optional.isEmpty)
        let afterKnowledgeFault = try await store.report(planTaskID)
        require(afterKnowledgeFault.faults?.last?.component == .knowledge)
        let survivingKnowledge = try Data(contentsOf: brokenKnowledgeURL)
        require(survivingKnowledge == originalKnowledgeBytes)
        let isolated = try AgentKnowledgeIndex(entries: [
            AgentKnowledgeEntry(id: "public", namespace: "Project", revision: revision, source: "verify",
                                text: "Add the file", verified: true, metadata: .init(project: scope.repository, roles: [.coder])),
            AgentKnowledgeEntry(id: "wrong", namespace: "Project", revision: revision, source: "verify",
                                text: "Add the file", verified: true, metadata: .init(project: "other/repo", roles: [.coder])),
            AgentKnowledgeEntry(id: "secret-marker", namespace: "Project", revision: revision, source: "verify",
                                text: "Add the file; contains a Bearer marker", verified: true,
                                metadata: .init(project: scope.repository, roles: [.coder]))
        ])
        let hints = try AgentRoleKnowledgeContext.optionalContext(index: isolated, query: "Add the file",
                                                                  project: scope.repository, role: .coder)
        require(hints.map(\.id) == ["public"])
        let projectID = UUID()
        let folderIndex = try AgentKnowledgeIndex(entries: [
            AgentKnowledgeEntry(id: "matching-folder", namespace: "Project", revision: revision,
                source: "verify", text: "Add the file", verified: true,
                metadata: .init(project: scope.repository, projectID: projectID)),
            AgentKnowledgeEntry(id: "other-folder", namespace: "Project", revision: revision,
                source: "verify", text: "Add the file", verified: true,
                metadata: .init(project: scope.repository, projectID: UUID()))
        ])
        let scoped = try AgentRoleKnowledgeContext.optionalContext(index: folderIndex, query: "Add the file",
            project: scope.repository, role: .coder, projectID: projectID)
        require(scoped.map(\.id) == ["matching-folder"])
        let fitting = try AgentTokenBudget.select(preferred: [11, 12, 13], contextLimit: 4, maximumNewTokens: 2) {
            fatalError("Fitting optional context was unnecessarily decoded again")
        }
        require(fitting == [11, 12, 13])
        let shrunk = try AgentTokenBudget.select(preferred: [11, 12, 13, 14], contextLimit: 4, maximumNewTokens: 2) {
            [11, 12]
        }
        require(shrunk == [11, 12])
        rejects {
            _ = try AgentTokenBudget.select(preferred: [11, 12, 13, 14], contextLimit: 4, maximumNewTokens: 2) {
                [11, 12, 13, 14]
            }
        }
    }
}

private func checkClarificationCheckpoint(_ checkpoint: AgentTaskState, revision: String,
                                          target: AgentFindingTarget) throws {
    var task = checkpoint
    let attempt = try task.reserveRole(.planner, workID: task.id, revision: revision,
                                       expectedPhase: .planning, requirementIDs: task.requirements)
    let proposal = AgentBoundRoleResponse(role: .planner, taskID: task.id, workID: task.id, revision: revision,
        summary: "Clarify the expected result", requirementIDs: task.requirements.sorted(), evidenceReferences: [],
        findings: [], proposedActions: [], unresolved: [], clarifyingQuestions: ["Which existing result must be preserved?"])
    try task.finishRole(attempt.id, result: .proposed, proposal: proposal)
    let waiting = try task.nextAutonomousStep(revision: revision, target: target)
    precondition(waiting == .waitingForClarification)
    var resumed = try JSONDecoder().decode(AgentTaskState.self, from: JSONEncoder().encode(task))
    guard let question = resumed.clarifications?.first else { fatalError("Question was not persisted") }
    try resumed.answerClarification(question.id, answer: " Keep the existing result. ")
    let next = try resumed.nextAutonomousStep(revision: revision, target: target)
    precondition(next == .proposePlan && resumed.clarifications?.first?.answer == " Keep the existing result. " &&
                 resumed.roleAttempts?.first?.id == attempt.id)
}

private func checkRoleGenerationFault(checkpoint: AgentTaskState, role: AgentRole, workID: UUID,
                                      revision: String, directory: URL, patchID: UUID? = nil) async throws {
    let location = directory.appendingPathComponent("role-fault-" + role.rawValue)
    let store = AgentTaskStore(directory: location)
    try await store.create(checkpoint)
    let coordinator = AgentCoordinator(store: store)
    do {
        _ = try await coordinator.executeRole(taskID: checkpoint.id, workID: workID, role: role,
                                               revision: revision, phase: checkpoint.phase, requirements: ["A"],
                                               patchID: patchID) {
            throw URLError(.timedOut)
        }
        fatalError("Timed-out role produced a proposal")
    } catch let error as URLError where error.code == .timedOut {}
    let reopened = AgentTaskStore(directory: location)
    let failed = try await reopened.load(checkpoint.id)
    let attempts = failed.roleAttempts ?? []
    precondition(attempts.count == (checkpoint.roleAttempts?.count ?? 0) + 1)
    precondition(attempts.last?.role == role && attempts.last?.result == .rejected && attempts.last?.proposal == nil)
    precondition(failed.phase == checkpoint.phase && failed.evidence == checkpoint.evidence)
    precondition(failed.patchReview?.patch.id == checkpoint.patchReview?.patch.id)
    precondition(attempts.dropLast().map(\.id) == (checkpoint.roleAttempts ?? []).map(\.id))
    precondition(attempts.dropLast().map(\.result) == (checkpoint.roleAttempts ?? []).map(\.result))
    precondition(failed.gitOperations?.count == checkpoint.gitOperations?.count)
    if role == .reviewer {
        let marker = location.appendingPathComponent("inject-save-failure")
        let failedStore = AgentTaskStore(directory: location) { stage in
            if stage == .rename && FileManager.default.fileExists(atPath: marker.path) {
                throw POSIXError(.ENOSPC)
            }
        }
        do {
            _ = try await AgentCoordinator(store: failedStore).executeRole(taskID: checkpoint.id,
                workID: workID, role: role, revision: revision, phase: checkpoint.phase,
                requirements: ["A"], patchID: patchID) {
                    try Data().write(to: marker)
                    throw URLError(.timedOut)
                }
            fatalError("Accepted a timed-out review without a durable outcome")
        } catch let failure as AgentRoleCheckpointFailure {
            precondition(failure.roleKind == .timedOut && failure.checkpointKind == .unavailable)
        }
        let pending = try await reopened.load(checkpoint.id)
        precondition(pending.roleAttempts?.last?.result == .pending && pending.evidence == failed.evidence)
        try FileManager.default.removeItem(at: marker)
        let recovered = try await reopened.recoverRoleAttempt(checkpoint.id)
        let paused = try await reopened.load(checkpoint.id)
        precondition(recovered && paused.phase == .paused &&
                     paused.roleAttempts?.count == attempts.count + 1 &&
                     paused.roleAttempts?.last?.result == .interrupted)
    }
}

private func checkIndependentRepair(checkpoint: AgentTaskState, scope: AgentGitScope, revision: String,
                                    path: String, directory: URL) async throws {
    func mark(_ checkpoint: String) {
        FileHandle.standardError.write(Data(("Independent repair fixture: " + checkpoint + "\n").utf8))
    }
    mark("starting")
    let store = AgentTaskStore(directory: directory)
    let coordinator = AgentCoordinator(store: store)
    let newRevision = String(repeating: "c", count: 40)
    let remote = AgentIndependentRemote(revision: revision, newRevision: newRevision, path: path)
    let writer = AgentGitWriter(scope: scope, remote: remote)
    let id = checkpoint.id
    try await store.create(checkpoint)
    try await coordinator.control(taskID: id, .stop)
    try await coordinator.startInvestigation(taskID: id)
    guard let context = checkpoint.repairContext, let failed = context.failures.first,
          let failureObservation = checkpoint.actionsObservations?.first(where: { $0.run?.id == context.runID }) else {
        fatalError("Missing isolated diagnostic fixture")
    }
    func replayReader(attempt: Int, message: String) -> AgentActionsReader {
        AgentActionsReader(repository: scope.repository, branch: scope.branch, allowedWorkflows: [failureObservation.workflow],
                           log: { _ in "\(path):1:1: error: \(message)" }) { endpoint, _ in
            if endpoint.last == "jobs" {
                let job = AgentActionsReader.Job(id: failed.jobID, run_id: context.runID, name: failed.jobName,
                    head_sha: revision, status: "completed", conclusion: "failure", steps: [
                        .init(name: failed.stepName, number: failed.step, status: "completed", conclusion: "failure")
                    ])
                let bytes = try JSONEncoder().encode(job)
                return Data("{\"total_count\":1,\"jobs\":[\(String(decoding: bytes, as: UTF8.self))]}".utf8)
            }
            let run = AgentActionsReader.Run(id: context.runID, workflow_id: failureObservation.workflow,
                head_sha: revision, head_branch: scope.branch, event: "push", status: "completed",
                conclusion: "failure", run_attempt: attempt, run_started_at: nil, updated_at: nil, display_title: nil)
            return try JSONEncoder().encode(run)
        }
    }
    mark("replay negative checks")
    let matchingActions = replayReader(attempt: context.runAttempt, message: "fixture error")
    do {
        try await coordinator.saveIndependentCandidate(taskID: id, writer: writer,
            actions: replayReader(attempt: context.runAttempt + 1, message: "fixture error"))
        fatalError("Accepted a different workflow attempt")
    } catch AgentActionsError.mismatchedRun {
        print("AXFORGE_REPRODUCTION wrong-actions-attempt rejected-evidence")
    }
    do {
        try await coordinator.saveIndependentCandidate(taskID: id, writer: writer,
            actions: replayReader(attempt: context.runAttempt, message: "unrelated error"))
        fatalError("Accepted a different compiler diagnostic")
    } catch AgentActionsError.denied {
        print("AXFORGE_REPRODUCTION changed-compiler-diagnostic rejected-evidence")
    }
    mark("branch race check")
    let racingRemote = AgentIndependentRemote(revision: revision, newRevision: newRevision, path: path,
                                              advancesOnRead: true)
    let racingWriter = AgentGitWriter(scope: scope, remote: racingRemote)
    do {
        try await coordinator.saveIndependentCandidate(taskID: id, writer: racingWriter, actions: matchingActions)
        fatalError("Saved a finding after the branch advanced during source retrieval")
    } catch AgentStateError.staleApproval {}
    let stillInvestigating = try await store.load(id)
    precondition(stillInvestigating.phase == .investigating && stillInvestigating.findings == checkpoint.findings)
    print("AXFORGE_REPRODUCTION stale-head-during-source-read preserved-investigation")
    let proposalStore = AgentKnowledgeStore(file: directory.appendingPathComponent("external-proposals.json"))
    let suggestion = "Check the read-only boundary before proposing a patch."
    let importedID = try await proposalStore.importExternalProposal(suggestion, task: stillInvestigating)
    let duplicateID = try await proposalStore.importExternalProposal(suggestion, task: stillInvestigating)
    precondition(importedID == duplicateID)
    do {
        try await proposalStore.importExternalProposal("Authorization: Bearer fixture", task: stillInvestigating)
        fatalError("Stored a credential-like external proposal")
    } catch AgentKnowledgeError.invalidEntry {}
    let suggestions = try await proposalStore.load()
    let proposalMatches = try await proposalStore.index().search(query: "boundary",
        namespaces: [AgentKnowledgeStore.externalProposalsNamespace], maximumBytes: 4096,
        maximumResults: 4, project: scope.repository)
    precondition(suggestions.count == 1 && suggestions.first?.verified == false && proposalMatches.isEmpty)
    let target = AgentFindingTarget(repository: scope.repository, branch: scope.branch)
    let references = context.evidenceReferences.sorted()
    let runtimeFinding = AgentFinding(id: UUID(), revision: revision,
        path: AgentRuntimeReproductionRequest.boundaryPath, firstLine: 78, lastLine: 78,
        excerpt: "static func allows(_ operation: AgentOperation, role: AgentRole, phase: AgentPhase) -> Bool {",
        evidence: references, confidence: .uncertain,
        details: .init(target: target, symptom: "Fixture permission uncertainty", expected: "Reject write",
            actual: "Unknown", explanation: "Check the read-only boundary", reproduction: "Run boundary harness",
            opposingEvidence: [], directEvidence: references, impact: "Investigation",
            repairOptions: [], unresolved: ["No runtime observation yet"]))
    try await store.update(id) { try $0.recordFinding(runtimeFinding) }
    mark("matching evidence")
    try await coordinator.saveIndependentCandidate(taskID: id, writer: writer, actions: matchingActions)
    let investigation = try await store.load(id)
    guard let finding = investigation.findings.last, let work = investigation.activeWorkID else {
        fatalError("Missing reviewed candidate")
    }
    precondition(investigation.phase == .repairApproval && finding.excerpt == "new")
    precondition(finding.details?.diagnosticSHA256 == context.diagnostics?.first?.signature)
    let request = try await store.update(id) { try $0.prepareRuntimeReproduction(findingID: runtimeFinding.id) }
    let sameRequest = try await AgentTaskStore(directory: directory).update(id) {
        try $0.prepareRuntimeReproduction(findingID: runtimeFinding.id)
    }
    precondition(request == sameRequest && request.binding?.taskID == id && request.binding?.findingID == runtimeFinding.id)
    precondition(request.binding?.failureRunID == context.runID && request.binding?.failureRunAttempt == context.runAttempt)
    let runtime = AgentIsolatedEvidence(schema: 1, kind: "isolated-swift-runtime", repository: scope.repository,
        revision: revision, run_id: 92, run_attempt: 1, result: "reproduced", remote: "none",
        scenario: "swift-runtime-observation", runtimeRequest: request, observedExit: 0,
        observedSHA256: request.output_sha256)
    var negative = try await store.load(id)
    AgentCoreCheck.rejects { _ = try negative.prepareRuntimeReproduction(findingID: UUID()) }
    AgentCoreCheck.rejects { try negative.recordIsolatedEvidence(runtime, target: target, workflow: 80) }
    var unbound = runtime
    unbound.runtimeRequest?.binding = nil
    AgentCoreCheck.rejects { try negative.recordIsolatedEvidence(unbound, target: target, workflow: 81) }
    if let binding = request.binding {
        var changedTask = runtime
        changedTask.runtimeRequest?.binding = .init(requestID: binding.requestID, taskID: UUID(),
            investigationID: binding.investigationID, findingID: binding.findingID,
            repository: binding.repository, failureRunID: binding.failureRunID,
            failureRunAttempt: binding.failureRunAttempt)
        AgentCoreCheck.rejects { try negative.recordIsolatedEvidence(changedTask, target: target, workflow: 81) }
    }
    let unmatched = AgentIsolatedEvidence(schema: 1, kind: runtime.kind, repository: scope.repository,
        revision: revision, run_id: 92, run_attempt: 1, result: "not-reproduced", remote: "none",
        scenario: runtime.scenario, runtimeRequest: request, observedExit: 1,
        observedSHA256: request.output_sha256)
    precondition(unmatched.valid)
    AgentCoreCheck.rejects { try negative.recordIsolatedEvidence(unmatched, target: target, workflow: 81) }
    var different = runtime
    different.runtimeRequest = AgentRuntimeReproductionRequest(revision: revision, paths: request.paths,
        harness: "unregistered.swift", exit_code: 0, output_sha256: request.output_sha256, binding: request.binding)
    AgentCoreCheck.rejects { try negative.recordIsolatedEvidence(different, target: target, workflow: 81) }
    try await store.update(id) { try $0.recordIsolatedEvidence(runtime, target: target, workflow: 81) }
    let withRuntime = try await store.load(id)
    precondition(withRuntime.isolatedEvidence == [runtime] && withRuntime.evidence == investigation.evidence &&
                 withRuntime.phase == investigation.phase && withRuntime.findings == investigation.findings)
    let repairedFile = AgentGitFileChange(path: path, before: Data("new".utf8), after: Data("repaired".utf8))
    do {
        try await coordinator.write(taskID: id, writer: writer, expectedHEAD: revision, changes: [repairedFile],
                                    problem: "independent", attempt: .repair)
        fatalError("Wrote before explicit approval")
    } catch AgentCoordinatorError.denied {}
    let approval = AgentRepairApproval(finding: finding, taskID: id)
    let wrongRemote = AgentIndependentRemote(revision: newRevision, newRevision: revision, path: path)
    let wrongWriter = AgentGitWriter(scope: scope, remote: wrongRemote)
    do {
        try await coordinator.approveRepair(taskID: id, finding: finding, approval: approval, writer: wrongWriter)
        fatalError("Accepted a stale finding")
    } catch AgentStateError.staleApproval {}
    mark("explicit approval")
    try await coordinator.approveRepair(taskID: id, finding: finding, approval: approval, writer: writer)
    let afterApproval = try await coordinator.inspectAutonomousTask(taskID: id, revision: revision, target: target)
    precondition(afterApproval.step == .runRole(.coder) && afterApproval.independent)
    _ = try await coordinator.executeRole(taskID: id, workID: work, role: .coder, revision: revision,
                                          phase: .implementing, requirements: ["A"], followSchedule: true) {
        AgentBoundRoleResponse(role: .coder, taskID: id, workID: work, revision: revision,
                               summary: "Focused repair", requirementIDs: ["A"], evidenceReferences: [], findings: [],
                               proposedActions: [.proposePatch], unresolved: [])
    }
    mark("patch review")
    try await coordinator.stagePatchForReview(taskID: id, writer: writer, expectedHEAD: revision, changes: [repairedFile])
    let staged = try await store.load(id)
    guard let patch = staged.patchReview?.patch else { fatalError("Missing patch") }
    for role: AgentRole in [.reviewer, .guardian] {
        _ = try await coordinator.executeRole(taskID: id, workID: work, role: role, revision: revision,
                                              phase: .implementing, requirements: ["A"], followSchedule: true, patchID: patch.id) {
            AgentBoundRoleResponse(role: role, taskID: id, workID: work, revision: revision,
                                   summary: "Reviewed", requirementIDs: ["A"], evidenceReferences: [],
                                   findings: [], proposedActions: [], unresolved: [], reviewAccepted: true)
        }
    }
    try await coordinator.write(taskID: id, writer: writer, expectedHEAD: revision, changes: [repairedFile],
                                problem: "independent", attempt: .repair)
    let repaired = try await store.load(id)
    guard let operation = repaired.gitOperations?.last, operation.commit == newRevision else {
        fatalError("Missing confirmed repair revision")
    }
    let next = try await coordinator.inspectAutonomousTask(taskID: id, revision: newRevision, target: target)
    precondition(next.step == .startVerification(operation.id))
    try await coordinator.advanceAutonomousCheckpoint(taskID: id, step: next.step, revision: newRevision, target: target)
    let verifying = try await coordinator.inspectAutonomousTask(taskID: id, revision: newRevision, target: target)
    precondition(verifying.step == .verify(operation.id) && !verifying.evidenceReady)
    let repairedCI = AgentActionsReader(branch: scope.branch, allowedWorkflows: [80]) { path, _ in
        let run = """
            {"id":72,"workflow_id":80,"head_sha":"\(newRevision)","head_branch":"native/phase1",
            "event":"push","status":"completed","conclusion":"success","run_attempt":1}
            """
        switch path.last {
        case "runs": return Data("{\"total_count\":1,\"workflow_runs\":[\(run)]}".utf8)
        case "72": return Data(run.utf8)
        case "jobs": return Data("""
            {"total_count":1,"jobs":[{"id":52,"run_id":72,"head_sha":"\(newRevision)","name":"build",
            "status":"completed","conclusion":"success",
            "steps":[{"name":"Check","number":2,"status":"completed","conclusion":"success"}]}]}
            """.utf8)
        case "artifacts": return Data(#"{"total_count":0,"artifacts":[]}"#.utf8)
        default: fatalError("Unexpected repair verification endpoint")
        }
    }
    let observation = try await coordinator.refreshActions(taskID: id, operationID: operation.id, workflow: 80, actions: repairedCI)
    precondition(observation.run?.head_sha == newRevision && observation.run?.id == 72)
    try await coordinator.verifyActions(taskID: id, actions: repairedCI, runID: 72, workflow: 80, revision: newRevision,
                                        requirements: ["A": .init(job: "build", step: "Check")], finalAudit: false)
    try await coordinator.advanceAfterAutonomousVerification(taskID: id, operationID: operation.id,
                                                             revision: newRevision, target: target, required: ["A"])
    try await coordinator.advanceAutonomousCheckpoint(taskID: id, step: .finishWork, revision: newRevision, target: target)
    mark("final readiness")
    let audited = try await coordinator.inspectAutonomousTask(taskID: id, revision: newRevision, target: target)
    precondition(audited.step == .readyForFinalAudit)
    let notCompleted = try await store.load(id)
    AgentCoreCheck.rejects { _ = try notCompleted.verifiedPullRequestRevision(target: target) }
    do {
        try await proposalStore.recordVerifiedCompletion(notCompleted)
        fatalError("Recorded knowledge before final CI verification")
    } catch AgentKnowledgeError.invalidEntry {}
    do {
        try await coordinator.complete(taskID: id, writer: writer)
        fatalError("Completed autonomous task with work-unit evidence alone")
    } catch AgentStateError.missingEvidence {}
    mark("final checks")
    try await coordinator.verifyActions(taskID: id, actions: repairedCI, runID: 72, workflow: 80,
        revision: newRevision, requirements: ["A": .init(job: "build", step: "Check")], finalAudit: true)
    try await coordinator.complete(taskID: id, writer: writer)
    let completed = try await store.load(id)
    precondition(completed.phase == .completed)
    guard let finalReference = completed.evidence["A"] else { fatalError("Missing verified reference") }
    try await proposalStore.recordVerifiedCompletion(completed)
    try await proposalStore.recordVerifiedCompletion(completed)
    let verifiedIndex = try await proposalStore.index()
    let learned = try verifiedIndex.search(query: "file", namespaces: ["Project"], maximumBytes: 4096,
        maximumResults: 4, project: scope.repository, requirementIDs: ["A"])
    precondition(learned.count == 1 && learned.first?.source == finalReference && learned.first?.revision == newRevision)
    let filtered = try verifiedIndex.search(query: "file", namespaces: ["Project"], maximumBytes: 4096,
        maximumResults: 4, project: scope.repository, requirementIDs: ["other"])
    precondition(filtered.isEmpty)
    do {
        try await proposalStore.remember(.init(id: importedID, namespace: AgentKnowledgeStore.externalProposalsNamespace,
            revision: newRevision, source: finalReference, text: suggestion, verified: true),
            verifiedTask: completed, evidenceRequirement: "A")
        fatalError("Promoted an external proposal to verified knowledge")
    } catch AgentKnowledgeError.invalidEntry {}
    try await checkPullRequestRecovery(store: store, directory: directory, taskID: id, target: target,
                                       scope: scope, revision: newRevision)
}

private func checkPullRequestRecovery(store: AgentTaskStore, directory: URL, taskID: UUID,
                                      target: AgentFindingTarget, scope: AgentGitScope, revision: String) async throws {
    let fixture = AgentPullRequestFixture(target: target, revision: revision)
    let remote = try AgentGitHubWriteRemote(scope: scope, token: "test-only") { request in
        try await fixture.request(request)
    }
    let coordinator = AgentCoordinator(store: store)
    let preview = try await coordinator.preparePullRequest(taskID: taskID, target: target, remote: remote)
    precondition(preview.base == "main" && preview.revision == revision)
    await fixture.moveHead(String(repeating: "d", count: 40))
    do {
        try await coordinator.submitPullRequest(preview, remote: remote)
        fatalError("Accepted PR approval after HEAD advanced")
    } catch AgentGitWriteError.targetMismatch {}
    let moved = try await store.load(taskID)
    let sendsAfterMovement = await fixture.sends
    precondition(moved.pullRequest == nil && sendsAfterMovement == 0)
    await fixture.moveHead(revision)
    do {
        try await coordinator.submitPullRequest(preview, remote: remote)
        fatalError("Lost response was treated as confirmed")
    } catch let error as URLError where error.code == .networkConnectionLost {}
    let reopenedStore = AgentTaskStore(directory: directory)
    let reopened = AgentCoordinator(store: reopenedStore)
    let pending = try await reopenedStore.load(taskID)
    precondition(pending.pullRequest == preview)
    do {
        try await reopened.submitPullRequest(preview, remote: remote)
        fatalError("Resent an unresolved PR creation")
    } catch AgentStateError.staleApproval {}
    await fixture.showCreatedPullRequest()
    try await reopened.reconcilePullRequest(taskID: taskID, remote: remote)
    let verified = try await reopenedStore.load(taskID)
    let sends = await fixture.sends
    precondition(verified.pullRequest?.number == 42 && sends == 1 && verified.phase == .completed)
}

private actor AgentPullRequestFixture {
    let target: AgentFindingTarget
    var revision: String
    private var created: [String: Any]?
    private var visible = false
    private(set) var sends = 0

    init(target: AgentFindingTarget, revision: String) {
        self.target = target
        self.revision = revision
    }

    func moveHead(_ revision: String) { self.revision = revision }
    func showCreatedPullRequest() { visible = true }

    func request(_ request: URLRequest) throws -> Data {
        if request.url?.path == "/graphql" {
            let repository: [String: Any] = [
                "nameWithOwner": target.repository, "viewerPermission": "WRITE",
                "defaultBranchRef": ["name": "main"], "ref": ["target": ["oid": revision]]
            ]
            return try JSONSerialization.data(withJSONObject: ["data": ["repository": repository]])
        }
        precondition(request.url?.path == "/repos/" + target.repository + "/pulls")
        if request.httpMethod == "POST" {
            guard let bytes = request.httpBody,
                  let body = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                  let text = body["body"] as? String else { throw AgentGitReadError.invalidInput }
            precondition(body["draft"] as? Bool == true && body["head"] as? String == target.branch &&
                         body["base"] as? String == "main")
            sends += 1
            let repository = ["full_name": target.repository]
            created = ["number": 42, "body": text,
                       "head": ["ref": target.branch, "sha": revision, "repo": repository],
                       "base": ["ref": "main", "sha": revision, "repo": repository]]
            throw URLError(.networkConnectionLost)
        }
        let rows = visible ? [created].compactMap { $0 } : []
        return try JSONSerialization.data(withJSONObject: rows)
    }
}

private actor AgentIndependentRemote: AgentGitWritingRemote {
    let revision: String
    let newRevision: String
    let path: String
    private var operation: AgentGitOperation?
    private let advancesOnRead: Bool
    private var didRead = false

    init(revision: String, newRevision: String, path: String, advancesOnRead: Bool = false) {
        self.revision = revision
        self.newRevision = newRevision
        self.path = path
        self.advancesOnRead = advancesOnRead
    }

    func target() -> AgentGitTarget {
        AgentGitTarget(repository: "owner/repository", defaultBranch: "main",
                       head: operation == nil && !(advancesOnRead && didRead) ? revision : newRevision, canWrite: true)
    }

    func file(path: String, revision: String) -> Data? {
        guard path == self.path else { return nil }
        if revision == self.revision {
            didRead = true
            return Data("new".utf8)
        }
        return revision == newRevision ? operation?.diff?.first?.after : nil
    }

    func create(_ operation: AgentGitOperation) -> String {
        self.operation = operation
        return newRevision
    }

    func commits() -> [AgentGitRemoteCommit] {
        guard let operation else { return [] }
        return [AgentGitRemoteCommit(oid: newRevision, message: operation.marker, parents: [revision],
                                     changedFiles: operation.changes.count)]
    }
}

private func checkDispatchRecovery(coordinator: AgentCoordinator, reopened: AgentCoordinator,
                                   store: AgentTaskStore, failingSave: AgentCoordinator,
                                   taskID: UUID, operationID: UUID, revision: String) async throws {
    let fixture = AgentDispatchFixture(revision: revision)
    let dispatchPolicy = AgentActionsDispatchPolicy(workflow: 89, path: ".github/workflows/guarded.yml",
                                                     workflowSHA256: AgentActionsDispatchPolicy.guardedWorkflowSHA256)
    let actions = AgentActionsReader(branch: "native/phase1", allowedWorkflows: [89], dispatchPolicy: dispatchPolicy,
                                     checkDispatch: { _, _ in },
                                     dispatch: { _, intent in try await fixture.send(intent) }) { path, _ in
        try await fixture.get(path)
    }
    let observation = try await coordinator.refreshActions(taskID: taskID, operationID: operationID,
                                                            workflow: 89, actions: actions)
    precondition(observation.run == nil)
    do {
        try await coordinator.dispatchActionsIfNeeded(taskID: taskID, observationID: observation.id, actions: actions)
        fatalError("Expected lost dispatch response")
    } catch is URLError {}
    try await reopened.reconcileActionsDispatch(taskID: taskID, observationID: observation.id, actions: actions)
    let uncertain = try await store.load(taskID).actionsObservations?.first { $0.id == observation.id }
    precondition(uncertain?.run == nil && uncertain?.dispatchIntent != nil)
    do {
        try await reopened.dispatchActionsIfNeeded(taskID: taskID, observationID: observation.id, actions: actions)
        fatalError("Sent a second dispatch")
    } catch AgentActionsError.denied {}
    await fixture.showMatchingRun()
    do {
        try await failingSave.reconcileActionsDispatch(taskID: taskID, observationID: observation.id, actions: actions)
        fatalError("Reconciled a dispatch without persisting its outcome")
    } catch let error as POSIXError where error.code == .ENOSPC {}
    let preserved = try await store.load(taskID).actionsObservations?.first { $0.id == observation.id }
    precondition(preserved?.run == nil && preserved?.dispatchIntent?.id == uncertain?.dispatchIntent?.id)
    try await reopened.reconcileActionsDispatch(taskID: taskID, observationID: observation.id, actions: actions)
    let confirmed = try await store.load(taskID).actionsObservations?.first { $0.id == observation.id }
    let sends = await fixture.sends
    precondition(confirmed?.run?.id == 414 && sends == 1)
}

private actor AgentDispatchFixture {
    let revision: String
    private var label: String?
    private var visible = false
    private(set) var sends = 0

    init(revision: String) { self.revision = revision }

    func send(_ intent: AgentActionsDispatch) throws {
        sends += 1
        label = intent.label
        throw URLError(.networkConnectionLost)
    }

    func showMatchingRun() { visible = true }

    func get(_ path: [String]) throws -> Data {
        precondition(path == ["actions", "workflows", "89", "runs"])
        guard label != nil else { return Data(#"{"total_count":0,"workflow_runs":[]}"#.utf8) }
        let title = visible ? (label ?? "") : "Unrelated dispatch"
        return Data("""
            {"total_count":1,"workflow_runs":[{"id":414,"workflow_id":89,
            "head_sha":"\(revision)","head_branch":"native/phase1","event":"workflow_dispatch",
            "status":"queued","run_attempt":1,"display_title":"\(title)"}]}
            """.utf8)
    }
}

private actor AgentGitTestRemote: AgentGitWritingRemote {
    enum Mode { case lostResponse, race }
    let initial: String
    let updated: String
    let mode: Mode
    private var applied: AgentGitOperation?
    private(set) var writes = 0

    init(initial: String, updated: String, mode: Mode) {
        self.initial = initial
        self.updated = updated
        self.mode = mode
    }

    func target() -> AgentGitTarget {
        AgentGitTarget(repository: "owner/repository", defaultBranch: "main",
                       head: applied == nil ? initial : updated, canWrite: true)
    }

    func file(path: String, revision: String) -> Data? {
        applied?.diff?.first(where: { $0.path == path && revision == updated })?.after
    }

    func create(_ operation: AgentGitOperation) throws -> String {
        writes += 1
        if mode == .race { throw AgentGitScopeError.staleRevision }
        applied = operation
        throw URLError(.networkConnectionLost)
    }

    func commits() -> [AgentGitRemoteCommit] {
        guard let applied else { return [] }
        return [AgentGitRemoteCommit(oid: updated, message: applied.marker,
                                     parents: [initial], changedFiles: applied.changes.count)]
    }
}

private actor AgentActionsObservationFixture {
    let revision: String
    private(set) var discoveries = 0

    init(revision: String) { self.revision = revision }

    func get(_ path: [String], query: [URLQueryItem]) throws -> Data {
        switch path.last {
        case "runs":
            discoveries += 1
            precondition(query.contains { $0.name == "head_sha" && $0.value == revision })
            return Data("""
                {"total_count":1,"workflow_runs":[{"id":47,"workflow_id":8,"head_sha":"\(revision)",
                "head_branch":"native/phase1","event":"push","status":"queued","run_attempt":1}]}
                """.utf8)
        case "47":
            return Data("""
                {"id":47,"workflow_id":8,"head_sha":"\(revision)","head_branch":"native/phase1",
                "event":"push","status":"completed","conclusion":"success","run_attempt":1}
                """.utf8)
        case "jobs":
            return Data(#"{"total_count":0,"jobs":[]}"#.utf8)
        case "artifacts":
            return Data(#"{"total_count":1,"artifacts":[{"id":6,"name":"output","size_in_bytes":8,"expired":false}]}"#.utf8)
        default:
            fatalError("Unexpected Actions endpoint")
        }
    }
}

private actor AgentRetryFixture {
    let revision: String
    private(set) var calls = 0
    private var visible = false

    init(revision: String) { self.revision = revision }

    func rerun(id: Int) throws {
        precondition(id == 89)
        calls += 1
        throw URLError(.networkConnectionLost)
    }

    func revealAttempt() { visible = true }

    func get(_ path: [String]) throws -> Data {
        let status = visible ? "queued" : "completed"
        let conclusion = visible ? "null" : "\"startup_failure\""
        let run = """
            {"id":89,"workflow_id":9,"head_sha":"\(revision)","head_branch":"native/phase1","event":"push",
            "status":"\(status)","conclusion":\(conclusion),"run_attempt":\(visible ? 2 : 1)}
            """
        switch path.last {
        case "runs": return Data("{\"total_count\":1,\"workflow_runs\":[\(run)]}".utf8)
        case "89": return Data(run.utf8)
        case "jobs": return Data(#"{"total_count":0,"jobs":[]}"#.utf8)
        case "artifacts": return Data(#"{"total_count":0,"artifacts":[]}"#.utf8)
        default: fatalError("Unexpected endpoint")
        }
    }
}

private func checkIsolatedEvidenceImport() async throws {
    let sha = String(repeating: "a", count: 40)
    let item = AgentIsolatedEvidence(schema: 1, kind: "isolated-product-core-execution",
        repository: "owner/repository", revision: sha, run_id: 12, run_attempt: 1,
        result: "preserved-investigation", remote: "in-memory-fixture", scenario: "stale-head-during-source-read",
        additionalCases: [
            .init(scenario: "wrong-actions-attempt", result: "rejected-evidence"),
            .init(scenario: "changed-compiler-diagnostic", result: "rejected-evidence")
        ])
    let bytes = try JSONEncoder().encode(item)
    let run = AgentActionsReader.Run(id: 12, workflow_id: 80, head_sha: sha, head_branch: "native/phase1",
        event: "push", status: "completed", conclusion: "success", run_attempt: 1,
        run_started_at: nil, updated_at: nil, display_title: nil)
    let reader = AgentActionsReader(branch: "native/phase1", allowedWorkflows: [80]) { path, _ in
        if path.last == "artifacts" {
            let name = "isolated-core-evidence-a1-" + AgentGitOperation.digest(bytes)
            return Data("""
                {"total_count":1,"artifacts":[{"id":24,"name":"\(name)","size_in_bytes":512,"expired":false}]}
                """.utf8)
        }
        return try JSONEncoder().encode(run)
    }
    let verified = try await reader.verifyIsolatedEvidence(bytes, workflow: 80)
    precondition(verified == item)
    var unsupported = item
    unsupported.additionalCases = [.init(scenario: "unknown", result: "rejected-evidence")]
    precondition(!unsupported.valid)
    let outputHash = AgentGitOperation.digest(Data("observed".utf8))
    let runtime = AgentRuntimeReproductionRequest(revision: sha, paths: ["native/App/AgentPermission.swift"],
        harness: "readOnlyBoundary.swift", exit_code: 0, output_sha256: outputHash)
    var runtimeEvidence = AgentIsolatedEvidence(schema: 1, kind: "isolated-swift-runtime",
        repository: "owner/repository", revision: sha, run_id: 12, run_attempt: 1,
        result: "reproduced", remote: "none", scenario: "swift-runtime-observation",
        runtimeRequest: runtime, observedExit: 0, observedSHA256: outputHash)
    precondition(runtimeEvidence.valid)
    runtimeEvidence.observedExit = 1
    precondition(!runtimeEvidence.valid)
    var changed = bytes
    changed.append(0x20)
    do {
        _ = try await reader.verifyIsolatedEvidence(changed, workflow: 80)
        fatalError("Accepted bytes not bound to the published artifact")
    } catch AgentActionsError.mismatchedRun {}
}
