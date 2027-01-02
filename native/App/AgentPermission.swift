import Foundation

enum AgentPhase: String, Codable, Sendable {
    case queued, planning, implementing, verifying, reviewing, investigating
    case repairApproval, blocked, paused, stopped, completed
}

enum AgentOperation: String, Codable {
    case read, localReadOnlyTest, proposePatch, writeBranch, triggerCI, deploy, merge
}

enum AgentRole: String, Codable, Sendable {
    case planner, coder, reviewer, guardian, debugger, tester, git, memory
}

enum AgentConfidence: String, Codable {
    case confirmed, high, uncertain
}

struct AgentFindingTarget: Codable, Equatable, Sendable {
    let repository: String
    let branch: String
}

struct AgentFindingDetails: Codable, Equatable, Sendable {
    let target: AgentFindingTarget
    let symptom: String
    let expected: String
    let actual: String
    let explanation: String
    let reproduction: String
    let opposingEvidence: [String]
    let directEvidence: [String]
    let impact: String
    let repairOptions: [String]
    let unresolved: [String]
    var diagnosticSHA256: String? = nil
}

struct AgentFinding: Codable, Equatable {
    let id: UUID
    let revision: String
    let path: String
    let firstLine: Int
    let lastLine: Int
    let excerpt: String
    let evidence: [String]
    let confidence: AgentConfidence
    var details: AgentFindingDetails? = nil
}

struct AgentRepairApproval: Codable {
    let findingID: UUID
    let revision: String
    let taskID: UUID
    private let approvedFinding: AgentFinding?

    init(finding: AgentFinding, taskID: UUID) {
        findingID = finding.id
        revision = finding.revision
        self.taskID = taskID
        approvedFinding = finding
    }

    func matches(_ finding: AgentFinding, taskID: UUID, currentRevision: String,
                 currentTarget: AgentFindingTarget? = nil) -> Bool {
        self.taskID == taskID && findingID == finding.id && approvedFinding == finding &&
        revision == finding.revision && revision == currentRevision &&
        currentTarget != nil && finding.details?.target == currentTarget &&
        finding.confidence != .uncertain &&
        finding.firstLine > 0 && finding.lastLine >= finding.firstLine &&
        !finding.path.isEmpty && !finding.excerpt.isEmpty && !finding.evidence.isEmpty
    }
}

// Pure policy only. All future external adapters must enforce this at execution.
enum AgentPermission {
    static func allows(_ operation: AgentOperation, role: AgentRole, phase: AgentPhase) -> Bool {
        if [.stopped, .paused, .completed, .blocked].contains(phase) { return false }
        if phase == .investigating || phase == .repairApproval {
            return operation == .read || operation == .localReadOnlyTest
        }
        switch operation {
        case .read: return true
        case .localReadOnlyTest: return role == .tester || role == .reviewer || role == .guardian || role == .debugger
        case .proposePatch: return role == .coder && phase == .implementing
        case .writeBranch: return role == .git && phase == .implementing
        case .triggerCI: return role == .tester && phase == .verifying
        case .deploy, .merge: return false
        }
    }
}
