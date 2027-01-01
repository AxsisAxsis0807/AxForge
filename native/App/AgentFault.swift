import Foundation

struct AgentTaskFault: Codable, Sendable {
    enum Component: String, Codable, Sendable {
        case planner, coder, reviewer, guardian, debugger, gitHub, actions, inference, knowledge, checkpoint, interface, coordinator
    }

    enum Kind: String, Codable, Sendable {
        case interrupted, transientNetwork, timedOut, deniedOrLimited, invalidOutput, exhausted, unavailable, unknown
    }

    enum Recovery: String, Codable, Sendable {
        case resumeFromCheckpoint, reconcileRemote, waitForVerification, inspectModel, inspectConfiguration
    }

    let id: UUID
    let time: Date
    let taskID: UUID
    let component: Component
    let phase: AgentPhase
    let kind: Kind
    let candidateCause: String?
    let confirmedCause: String?
    let affectedWorkID: UUID?
    let relatedFiles: [String]
    let availableFunctions: [String]
    let lastVerifiedRevision: String?
    let pendingOperationIDs: [UUID]
    let recovery: Recovery
    var recoveryAttempts: Int
    var recoveryResult: String?
    let resumePhase: AgentPhase

    static func classify(_ error: Error) -> Kind {
        if error is CancellationError { return .interrupted }
        if let network = error as? URLError {
            switch network.code {
            case .cancelled: return .interrupted
            case .timedOut: return .timedOut
            case .networkConnectionLost, .notConnectedToInternet, .cannotConnectToHost, .cannotFindHost: return .transientNetwork
            default: return .unknown
            }
        }
        if let http = error as? AgentGitReadError, case .httpStatus(let status) = http {
            if status == 401 || status == 403 || status == 429 { return .deniedOrLimited }
            if (500...599).contains(status) { return .unavailable }
        }
        if let stateError = error as? AgentStateError, case .exhausted = stateError { return .exhausted }
        if error is AgentRolePromptError || error is DecodingError { return .invalidOutput }
        return .unknown
    }
}
