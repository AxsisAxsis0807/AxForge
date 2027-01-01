import Foundation

enum AgentPhase: String, Codable, Sendable {
    case queued, planning, implementing, verifying, reviewing, investigating
    case repairApproval, blocked, paused, stopped, completed
}

enum AgentAttempt: String, Codable, CaseIterable, Sendable {
    case audit, finalAudit, repair, alternativeRepair, transientCI
}

enum AgentStateError: Error {
    case invalidTransition, invalidBudget, missingEvidence, exhausted, staleApproval, pendingAttempt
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
        attempts.contains { kind, count in
            count > 0 && !history.contains { $0.kind == kind && $0.attempt == count }
        }
    }

    mutating func transition(to next: AgentPhase) throws {
        guard !hasPendingAttempt else { throw AgentStateError.pendingAttempt }
        let allowed: [AgentPhase]
        switch phase {
        case .queued: allowed = [.planning]
        case .planning: allowed = [.implementing]
        case .implementing: allowed = [.verifying]
        case .verifying: allowed = [.reviewing, .investigating]
        case .reviewing: allowed = [.completed, .investigating, .verifying]
        case .investigating: allowed = [.repairApproval, .blocked]
        case .blocked: allowed = [.investigating]
        case .repairApproval, .paused, .stopped, .completed: allowed = []
        }
        guard allowed.contains(next) else { throw AgentStateError.invalidTransition }
        if next == .completed {
            guard requirements.allSatisfy({ evidence[$0]?.isEmpty == false }) else {
                throw AgentStateError.missingEvidence
            }
        }
        if next == .verifying || next == .investigating {
            evidence.removeAll()
        }
        phase = next
    }

    mutating func recordEvidence(requirement: String, reference: String) throws {
        guard phase == .verifying || phase == .reviewing,
              requirements.contains(requirement), !reference.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw AgentStateError.missingEvidence
        }
        evidence[requirement] = reference
    }

    mutating func beginAttempt(_ kind: AgentAttempt) throws {
        guard !hasPendingAttempt else { throw AgentStateError.pendingAttempt }
        guard [.implementing, .verifying, .reviewing, .investigating].contains(phase) else {
            throw AgentStateError.invalidTransition
        }
        let used = attempts[kind, default: 0]
        guard used < limits[kind, default: 0] else {
            phase = .blocked
            stopReason = "Attempt budget exhausted: \(kind.rawValue)"
            throw AgentStateError.exhausted
        }
        attempts[kind] = used + 1
    }

    mutating func approveRepair(_ approval: AgentRepairApproval, finding: AgentFinding, currentRevision: String) throws {
        guard phase == .repairApproval else { throw AgentStateError.invalidTransition }
        guard approval.matches(finding, taskID: id, currentRevision: currentRevision) else {
            throw AgentStateError.staleApproval
        }
        guard findings.contains(finding) else { throw AgentStateError.staleApproval }
        evidence.removeAll()
        phase = .implementing
    }

    mutating func recordFinding(_ finding: AgentFinding) throws {
        guard phase == .investigating, finding.firstLine > 0,
              finding.lastLine >= finding.firstLine, !finding.evidence.isEmpty,
              !findings.contains(where: { $0.id == finding.id }) else {
            throw AgentStateError.invalidTransition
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
