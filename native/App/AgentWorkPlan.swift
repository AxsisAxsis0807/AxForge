import Foundation

struct AgentWorkPlan: Codable, Sendable {
    struct Unit: Codable, Sendable {
        let id: UUID
        let title: String
        let requirements: Set<String>
        let dependencies: Set<UUID>
    }

    let units: [Unit]

    func validate(required: Set<String>, known: Set<String>) throws {
        let ids = Set(units.map(\.id))
        guard !units.isEmpty, ids.count == units.count,
              required.isSubset(of: Set(units.flatMap(\.requirements))),
              units.allSatisfy({
                  !$0.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                      !$0.requirements.isEmpty && $0.requirements.isSubset(of: known) &&
                      $0.dependencies.isSubset(of: ids)
              }) else { throw AgentStateError.missingEvidence }
        var visited = Set<UUID>()
        while visited.count < units.count {
            guard let next = next(after: visited) else { throw AgentStateError.invalidTransition }
            visited.insert(next.id)
        }
    }

    func next(after finished: Set<UUID>) -> Unit? {
        units.first { !finished.contains($0.id) && $0.dependencies.isSubset(of: finished) }
    }
}

struct AgentWorkVerification: Codable, Sendable {
    let revision: String
    let evidence: [String: String]
}

struct AgentPatchReview: Codable, Sendable {
    let workID: UUID
    let coderAttemptID: UUID
    let patch: AgentGitOperation

    func matches(_ candidate: AgentGitOperation) -> Bool {
        patch.taskID == candidate.taskID && patch.repository == candidate.repository &&
        patch.branch == candidate.branch && patch.expectedHEAD == candidate.expectedHEAD &&
        patch.changeIdentity == candidate.changeIdentity
    }
}

// Created by the trusted host once, from the user's initial task authorization.
struct AgentAutonomyAuthorization: Codable, Sendable {
    let target: AgentFindingTarget
    let directories: Set<String>
    let filePaths: Set<String>
    let requirements: Set<String>

    func allows(_ path: String) -> Bool {
        filePaths.contains(path) || directories.contains { path.hasPrefix($0 + "/") }
    }
}

enum AgentChangeImpact: String, Codable, Sendable {
    case withinApprovedRequirements, majorSpecificationChange, scopeExpansion, uncertain
}

// The trusted UI supplies this only after explicit confirmation of the displayed patch.
struct AgentSpecificationApproval: Codable, Sendable {
    let id: UUID
    let patchID: UUID
    let changeIdentity: String
}
