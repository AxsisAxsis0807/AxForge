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
        try await store.update(taskID) { state in
            try state.recordOutcome(outcome)
        }
    }

    enum Control: Sendable {
        case pause, resume, stop
    }

    func control(taskID: UUID, _ control: Control) async throws {
        guard !busy else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        try await store.update(taskID) { state in
            switch control {
            case .pause: try state.pause()
            case .resume: try state.resume()
            case .stop: try state.stop()
            }
        }
    }

    func execute(taskID: UUID, role: AgentRole, operation: AgentOperation,
                 attempt: AgentAttempt,
                 perform: @Sendable () async throws -> AgentHistoryEntry) async throws {
        guard !busy else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        try Task.checkCancellation()
        try await store.update(taskID) { state in
            guard AgentPermission.allows(operation, role: role, phase: state.phase) else {
                throw AgentCoordinatorError.denied
            }
            try state.beginAttempt(attempt)
        }
        // A cancellation after this checkpoint leaves a pending attempt for reconciliation.
        try Task.checkCancellation()
        let outcome = try await perform()
        guard outcome.kind == attempt else { throw AgentCoordinatorError.reconciliationRequired }
        try await store.update(taskID) { state in
            try state.recordOutcome(outcome)
        }
    }
}
