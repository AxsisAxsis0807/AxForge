import Foundation

struct AgentStopReport: Codable {
    let taskID: UUID
    let phase: AgentPhase
    let reason: String?
    let verifiedEvidence: [String: String]
    let unresolved: [String]
    let attempts: [AgentAttempt: Int]
    let limits: [AgentAttempt: Int]
    let resumePhase: AgentPhase?
    let history: [AgentHistoryEntry]
    let findings: [AgentFinding]

    init(state: AgentTaskState) {
        taskID = state.id
        phase = state.phase
        reason = state.stopReason
        verifiedEvidence = state.evidence
        unresolved = state.requirements.subtracting(state.evidence.keys).sorted()
        attempts = state.attempts
        limits = state.limits
        resumePhase = state.resumePhase
        history = state.history
        findings = state.findings
    }
}

// Local checkpoint primitive. The orchestrator must await save before any side effect.
actor AgentTaskStore {
    private let directory: URL
    init(directory: URL) { self.directory = directory }

    private func location(_ id: UUID) -> URL {
        directory.appendingPathComponent(id.uuidString).appendingPathExtension("json")
    }

    func save(_ state: AgentTaskState) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(state)
        try data.write(to: location(state.id), options: .atomic)
    }

    func load(_ id: UUID) throws -> AgentTaskState {
        let state = try JSONDecoder().decode(AgentTaskState.self, from: Data(contentsOf: location(id)))
        guard state.id == id, !state.requirements.isEmpty,
              AgentAttempt.allCases.allSatisfy({
                  let limit = state.limits[$0, default: 0]
                  let used = state.attempts[$0, default: 0]
                  return limit > 0 && used >= 0 && used <= limit
              }),
              Set(state.evidence.keys).isSubset(of: state.requirements),
              state.phase != .completed || state.requirements.isSubset(of: Set(state.evidence.keys))
        else { throw AgentStateError.invalidBudget }
        return state
    }

    func report(_ id: UUID) throws -> AgentStopReport {
        AgentStopReport(state: try load(id))
    }
}
