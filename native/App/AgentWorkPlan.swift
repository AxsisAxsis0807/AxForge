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

    var isValid: Bool {
        let repository = target.repository.split(separator: "/", omittingEmptySubsequences: false)
        let branch = target.branch
        let namesValid = repository.count == 2 && repository.allSatisfy { component in
            !component.isEmpty && component != "." && component != ".." &&
            component.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) ||
                (97...122).contains($0) || [45, 46, 95].contains($0) }
        }
        let allowed = directories.union(filePaths)
        return namesValid && AgentGitScope.validPath(branch) && !branch.hasPrefix("-") &&
            !["main", "master"].contains(branch) && !branch.hasPrefix("refs/") && !branch.contains("..") &&
            !branch.contains("@{") && !branch.hasSuffix(".") && branch.split(separator: "/").allSatisfy {
                !$0.hasPrefix(".") && !$0.hasSuffix(".lock")
            } && branch.rangeOfCharacter(from: CharacterSet(charactersIn: "~^:?*[ ")
                .union(.whitespacesAndNewlines)) == nil &&
            !allowed.isEmpty && allowed.allSatisfy {
                AgentGitScope.validPath($0) && $0.lowercased() != ".github" && !$0.lowercased().hasPrefix(".github/")
            }
    }

    func developmentPaths(declared: Set<String>) throws -> [String] {
        // An empty source list must not silently make an otherwise valid task unusable.
        // Only individually approved paths may fill that gap.
        let paths = declared.isEmpty ? filePaths : declared
        guard (1...64).contains(paths.count), paths.allSatisfy({ AgentGitScope.validPath($0) && allows($0) }) else {
            throw AgentStateError.missingEvidence
        }
        return paths.sorted()
    }

    func developmentPaths(for requirements: [AgentInstruction.Requirement]) throws -> [String] {
        var declared = Set(requirements.flatMap(\.paths))
        if requirements.contains(where: { $0.paths.isEmpty }) { declared.formUnion(filePaths) }
        return try developmentPaths(declared: declared)
    }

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

enum AgentAutonomousStep: Equatable, Sendable {
    case startPlanning, proposePlan, acceptPlan(UUID), startImplementation, claimWork
    case runRole(AgentRole), stageCoder, write(UUID), startVerification(UUID), verify(UUID)
    case diagnose, planRepair, resumeAfterDiagnosis, finishWork, nextWork, readyForFinalAudit
    case waitingForReconciliation, waitingForReview, waitingForClarification, inactive
}

struct AgentFailedCheck: Codable, Equatable, Sendable {
    let requirement: String
    let jobID: Int
    let step: Int
    let jobName: String
    let stepName: String
}

struct AgentRepairContext: Codable, Sendable {
    let workID: UUID
    let operationID: UUID
    let runID: Int
    let runAttempt: Int
    let revision: String
    let failures: [AgentFailedCheck]
    var additionalFailedJobIDs: [Int]? = nil
    var diagnostics: [AgentFailureDiagnostic]?
    var patchIdentity: String?
    var editIdentity: String?
    var symptomsUnchanged: Bool?

    var evidenceReferences: Set<String> {
        Set(failures.map { "actions/run/\(runID)/attempt/\(runAttempt)/job/\($0.jobID)/step/\($0.step)" })
            .union((additionalFailedJobIDs ?? []).map { "actions/run/\(runID)/attempt/\(runAttempt)/job/\($0)" })
    }
}

struct AgentRepairPlan: Codable, Sendable {
    let hypothesis: String
    let approach: String
    let paths: [String]
    let checks: [String]

    var isValid: Bool {
        let text = [hypothesis, approach] + checks
        return !paths.isEmpty && paths.count == Set(paths).count && !checks.isEmpty &&
            paths.allSatisfy(AgentGitScope.validPath) &&
            text.allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
}

struct AgentFailureDiagnostic: Codable, Equatable, Sendable {
    let path: String
    let line: Int
    let category: String
    let signature: String
    var canReplay: Bool { category == "compiler error" || category == "runtime failure" }

    // Only structural evidence is retained. Diagnostic messages, which may contain
    // credentials or user data, are hashed and never offered to the model as text.
    static func extract(_ log: String, allowedPaths: Set<String>) -> [Self] {
        let forms = [
            (": error: ", "compiler error", true), (": warning: ", "compiler warning", true),
            (": Fatal error", "runtime failure", false), (": Precondition failed", "runtime failure", false),
            (": Assertion failed", "runtime failure", false)
        ]
        var output: [Self] = []
        for line in log.split(whereSeparator: \.isNewline) {
            guard output.count < 24 else { break }
            let match = forms.compactMap { form in line.range(of: form.0).map { (form, $0) } }
                .min { $0.1.lowerBound < $1.1.lowerBound }
            guard let ((label, category, columnPresent), marker) = match else { continue }
            let tail = line[marker.upperBound...]
            guard columnPresent ? !tail.isEmpty : (tail.isEmpty || tail.first == ":") else { continue }
            let prefix = line[..<marker.lowerBound].split(separator: ":", omittingEmptySubsequences: false)
            let offset = columnPresent ? 2 : 1
            guard prefix.count > offset, let lineNumber = Int(prefix[prefix.count - offset]),
                  lineNumber > 0 else { continue }
            if columnPresent, (Int(prefix[prefix.count - 1]) ?? 0) <= 0 { continue }
            let location = prefix.dropLast(offset).joined(separator: ":")
            let candidates = allowedPaths.filter {
                location == $0 || location.hasSuffix("/" + $0) || location.hasSuffix(" " + $0)
            }
            guard candidates.count == 1, let path = candidates.first else { continue }
            let message = columnPresent ? String(tail) : label + String(tail)
            let signature = AgentGitOperation.digest(Data(message.utf8))
            let item = Self(path: path, line: lineNumber, category: category, signature: signature)
            if !output.contains(item) { output.append(item) }
        }
        return output
    }
}

struct AgentCheckBinding: Codable, Sendable {
    var job = ""
    var step = ""

    var isValid: Bool {
        job != AgentActionsReader.auxiliaryCompilerJob &&
        !job.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        !step.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

struct AgentExecutionSettings: Codable, Sendable {
    let workflow: Int
    let job: String
    let step: String
    let contextLimit: Int
    let maximumNewTokens: Int
    var retryStartupFailures: Bool? = nil
    var checksByRequirement: [String: AgentCheckBinding]? = nil
    var dispatchPolicy: AgentActionsDispatchPolicy? = nil
    var reproductionWorkflow: Int? = nil
    var roleTimeoutSeconds: Int? = nil
    var ipaWorkflow: Int? = nil

    var isValid: Bool {
        workflow > 0 && (1...262_144).contains(contextLimit) && (1...contextLimit).contains(maximumNewTokens) &&
        (roleTimeoutSeconds.map { $0 > 0 } ?? true) &&
        (ipaWorkflow.map { $0 > 0 && $0 != reproductionWorkflow } ?? true) &&
        (dispatchPolicy.map { $0.isValid && $0.workflow == workflow } ?? true) &&
        (reproductionWorkflow.map { $0 > 0 && $0 != workflow } ?? true)
    }

    func resolveChecks(for requirements: Set<String>) -> [String: AgentCheckBinding]? {
        guard isValid, !requirements.isEmpty else { return nil }
        if let checksByRequirement {
            guard Set(checksByRequirement.keys) == requirements,
                  checksByRequirement.values.allSatisfy(\.isValid) else { return nil }
            return checksByRequirement
        }
        // Previously saved tasks explicitly selected one shared check.
        let shared = AgentCheckBinding(job: job, step: step)
        guard shared.isValid else { return nil }
        return Dictionary(uniqueKeysWithValues: requirements.map { ($0, shared) })
    }
}
