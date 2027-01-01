import Foundation

enum AgentCoordinatorError: Error {
    case busy, denied, reconciliationRequired
}

// Adapter must validate actual operation scope and remote revision independently.
actor AgentCoordinator {
    private let store: AgentTaskStore
    private var busy = false

    init(store: AgentTaskStore) { self.store = store }

    // Trusted host supplies an independently verified outcome; never retries a pending write.
    func reconcile(taskID: UUID, outcome: AgentHistoryEntry) async throws {
        guard !busy else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        var state = try await store.load(taskID)
        guard outcome.attempt > 0, state.attempts[outcome.kind] == outcome.attempt,
              !state.history.contains(where: { $0.kind == outcome.kind && $0.attempt == outcome.attempt }),
              !outcome.evidence.isEmpty, !outcome.revision.isEmpty else {
            throw AgentCoordinatorError.reconciliationRequired
        }
        try state.recordOutcome(outcome)
        try await store.save(state)
    }

    func execute(taskID: UUID, role: AgentRole, operation: AgentOperation,
                 attempt: AgentAttempt,
                 perform: @Sendable () async throws -> AgentHistoryEntry) async throws {
        guard !busy else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        var state = try await store.load(taskID)
        guard AgentPermission.allows(operation, role: role, phase: state.phase) else {
            throw AgentCoordinatorError.denied
        }
        // An unfinished attempt must be reconciled explicitly before any retry.
        for (kind, count) in state.attempts where count > 0 {
            guard state.history.contains(where: { $0.kind == kind && $0.attempt == count }) else {
                throw AgentCoordinatorError.reconciliationRequired
            }
        }
        do {
            try state.beginAttempt(attempt)
        } catch {
            try await store.save(state)
            throw error
        }
        try await store.save(state)
        // No external action occurs before the durable attempt checkpoint.
        let outcome = try await perform()
        guard outcome.kind == attempt else { throw AgentCoordinatorError.reconciliationRequired }
        try state.recordOutcome(outcome)
        try await store.save(state)
    }
}
