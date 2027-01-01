import Foundation

enum AgentCoordinatorError: Error {
    case busy, denied, reconciliationRequired
}

// Adapter must validate actual operation scope and remote revision independently.
actor AgentCoordinator {
    private let store: AgentTaskStore
    private var busy = false
    private var controlledTask: UUID?
    private var controlInProgress = false
    private var interruptionRequested = false
    private var operationTask: Task<AgentHistoryEntry, Error>?

    init(store: AgentTaskStore) { self.store = store }

    // Trusted host supplies an independently verified outcome; never retries a pending write.
    func reconcile(taskID: UUID, outcome: AgentHistoryEntry) async throws {
        guard !busy, !controlInProgress else { throw AgentCoordinatorError.busy }
        busy = true
        defer { busy = false }
        try await store.update(taskID) { state in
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

    func execute(taskID: UUID, role: AgentRole, operation: AgentOperation,
                 attempt: AgentAttempt, repair: AgentRepairIdentity? = nil,
                 perform: @escaping @Sendable () async throws -> AgentHistoryEntry) async throws {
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
        try await store.update(taskID) { state in
            guard AgentPermission.allows(operation, role: role, phase: state.phase) else {
                throw AgentCoordinatorError.denied
            }
            try state.beginAttempt(attempt, repair: repair)
        }
        // A cancellation after this checkpoint leaves a pending attempt for reconciliation.
        try Task.checkCancellation()
        guard !interruptionRequested else { throw CancellationError() }
        let work = Task {
            try Task.checkCancellation()
            return try await perform()
        }
        operationTask = work
        let outcome = try await withTaskCancellationHandler {
            try await work.value
        } onCancel: {
            work.cancel()
        }
        guard outcome.kind == attempt else { throw AgentCoordinatorError.reconciliationRequired }
        try await store.update(taskID) { state in
            try state.recordOutcome(outcome)
        }
    }
}
