import Foundation

struct AgentNativeRoleRequest: Sendable {
    let role: AgentRole
    let taskID: UUID
    let workID: UUID
    let revision: String
    let phase: AgentPhase
    let requirements: Set<String>
    let evidence: Set<String>
    let document: String
    let contextLimit: Int
    let maximumNewTokens: Int
    let maximumOutputBytes: Int
}

// Reuses the shared model and runner lifecycle. Task role invocations never
// replace the user's resumable inference checkpoint.
enum AgentNativeRoleRunner {
    private struct Input: Encodable {
        let role: String
        let phase: String
        let taskID: UUID
        let workID: UUID
        let revision: String
        let requirementIDs: [String]
        let evidenceReferences: [String]
        let allowedActions: [AgentOperation]
        let document: String
        let clarifications: [AgentClarification]
        var knowledge: AgentRoleKnowledgeContext
    }

    static func run(_ request: AgentNativeRoleRequest, knowledge: AgentRoleKnowledgeContext,
                    timeoutSeconds: Int?, clarifications: [AgentClarification]) async throws -> AgentBoundRoleResponse {
        guard let timeoutSeconds else { return try await generate(request, knowledge: knowledge, clarifications: clarifications) }
        guard timeoutSeconds > 0 else { throw AgentStateError.invalidBudget }
        return try await withThrowingTaskGroup(of: AgentBoundRoleResponse.self) { group in
            group.addTask { try await generate(request, knowledge: knowledge, clarifications: clarifications) }
            group.addTask {
                try await Task.sleep(for: .seconds(timeoutSeconds))
                throw URLError(.timedOut)
            }
            defer { group.cancelAll() }
            guard let response = try await group.next() else { throw CancellationError() }
            return response
        }
    }

    private static func generate(_ request: AgentNativeRoleRequest,
                                 knowledge: AgentRoleKnowledgeContext,
                                 clarifications: [AgentClarification]) async throws -> AgentBoundRoleResponse {
        guard request.maximumOutputBytes > 0, !request.requirements.isEmpty,
              request.revision.utf8.count == 40,
              request.revision.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              AgentPermission.allows(.read, role: request.role, phase: request.phase) else {
            throw AgentRolePromptError.invalidResponse
        }
        let operations: [AgentOperation] = [.read, .localReadOnlyTest, .proposePatch, .writeBranch, .triggerCI]
        var input = Input(role: request.role.rawValue, phase: request.phase.rawValue, taskID: request.taskID, workID: request.workID,
                          revision: request.revision, requirementIDs: request.requirements.sorted(),
                          evidenceReferences: request.evidence.sorted(),
                          allowedActions: operations.filter {
                              AgentPermission.allows($0, role: request.role, phase: request.phase)
                          }, document: request.document, clarifications: clarifications, knowledge: knowledge)
        let system = ModelMessage(role: .system, content: AgentRolePrompt.boundInstruction(for: request.role))
        func messages(_ input: Input) throws -> [ModelMessage] {
            let payload = String(decoding: try JSONEncoder().encode(input), as: UTF8.self)
            return [system, ModelMessage(role: .user, content: payload)]
        }
        let id = UUID()
        let generation = GenerationRequest(id: id, messages: try messages(input),
                                           maxNewTokens: request.maximumNewTokens, contextLimit: request.contextLimit)
        let fallback: [ModelMessage]?
        if knowledge.optional.isEmpty {
            fallback = nil
        } else {
            input.knowledge = AgentRoleKnowledgeContext(mandatory: knowledge.mandatory, optional: [])
            fallback = try messages(input)
        }

        try Task.checkCancellation()
        let inference = NativeInference.shared
        let events = await inference.generate(generation, persistsCheckpoint: false, mandatoryOnlyMessages: fallback)
        var output = ""
        var outputBytes = 0
        do {
            for try await event in events {
                try Task.checkCancellation()
                switch event {
                case .textDelta(let delta):
                    guard delta.utf8.count <= request.maximumOutputBytes - outputBytes else {
                        throw AgentRolePromptError.oversized
                    }
                    outputBytes += delta.utf8.count
                    output += delta
                case .finished(.cancelled):
                    throw CancellationError()
                case .finished(.failed(let reason)):
                    throw InferenceFailure(detail: reason)
                case .finished(.eos), .finished(.limit):
                    return try AgentRolePrompt.decodeBound(output, role: request.role, taskID: request.taskID,
                                                           workID: request.workID, revision: request.revision,
                                                           phase: request.phase, allowedRequirements: request.requirements,
                                                           knownEvidence: request.evidence,
                                                           maximumBytes: request.maximumOutputBytes)
                case .inputIDs, .token:
                    break
                }
            }
            try Task.checkCancellation()
            throw AgentRolePromptError.invalidResponse
        } catch {
            await inference.pause(requestID: id, reason: "Task role output interrupted.")
            throw error
        }
    }
}

extension AgentCoordinator {
    private struct WorkInput: Encodable {
        struct File: Encodable {
            let path: String
            let before: String?
            let after: String?
        }
        let source: String
        let earlierProposals: [AgentBoundRoleResponse]
        let changeIdentity: String?
        let files: [File]?
    }

    private struct PlanningDocument: Encodable {
        let instruction: AgentInstruction
        let approvedSourcePaths: [String]
    }

    func proposeNativeWorkPlan(taskID: UUID, writer: AgentGitWriter, contextLimit: Int,
                               maximumNewTokens: Int, maximumOutputBytes: Int) async throws -> AgentBoundRoleResponse {
        let source = try await planningInput(taskID: taskID)
        let revision = try await writer.currentHEAD()
        let data = try JSONEncoder().encode(PlanningDocument(instruction: source.instruction,
                                                            approvedSourcePaths: source.sourcePaths))
        let request = AgentNativeRoleRequest(role: .planner, taskID: taskID, workID: taskID,
                                             revision: revision, phase: .planning,
                                             requirements: source.requirements, evidence: [],
                                             document: String(decoding: data, as: UTF8.self), contextLimit: contextLimit,
                                             maximumNewTokens: maximumNewTokens, maximumOutputBytes: maximumOutputBytes)
        return try await executeNativeRole(request)
    }

    private struct AuthorizedWorkInput: Encodable {
        let requirements: [AgentInstruction.Requirement]
        let sourceFiles: [AgentCoderSourceFile]
        let repair: AgentRepairContext?
        let diagnosis: AgentBoundRoleResponse?
        let repairPlan: AgentRepairPlan?
    }

    private struct DebuggerInput: Encodable {
        let failure: AgentRepairContext
        let previousFailures: [AgentRepairContext]
        let requirements: [AgentInstruction.Requirement]
        let sourceFiles: [AgentCoderSourceFile]
    }

    private struct RepairPlannerInput: Encodable {
        let failure: AgentRepairContext
        let diagnosis: AgentBoundRoleResponse
        let requirements: [AgentInstruction.Requirement]
        let allowedSourcePaths: [String]
    }

    func executeAutonomousRepairPlanner(taskID: UUID, writer: AgentGitWriter, revision: String,
                                        contextLimit: Int, maximumNewTokens: Int, maximumOutputBytes: Int) async throws {
        let target = AgentFindingTarget(repository: writer.scope.repository, branch: writer.scope.branch)
        let (context, diagnosis, requirements, allowedPaths) = try await autonomousRepairPlannerInput(taskID: taskID, target: target,
                                                                                         revision: revision)
        let payload = try JSONEncoder().encode(RepairPlannerInput(failure: context, diagnosis: diagnosis,
                                                                  requirements: requirements, allowedSourcePaths: allowedPaths))
        let request = AgentNativeRoleRequest(role: .planner, taskID: taskID, workID: context.workID,
                                             revision: revision, phase: .investigating,
                                             requirements: Set(requirements.map(\.id)), evidence: context.evidenceReferences,
                                             document: String(decoding: payload, as: UTF8.self), contextLimit: contextLimit,
                                             maximumNewTokens: maximumNewTokens, maximumOutputBytes: maximumOutputBytes)
        _ = try await executeNativeRole(request)
    }

    func executeAutonomousDebugger(taskID: UUID, writer: AgentGitWriter, revision: String,
                                   contextLimit: Int, maximumNewTokens: Int, maximumOutputBytes: Int) async throws {
        let (context, previous, requirements, source) = try await autonomousDebuggerInput(taskID: taskID, writer: writer,
                                                                                         revision: revision)
        let payload = try JSONEncoder().encode(DebuggerInput(failure: context, previousFailures: previous,
                                                             requirements: requirements, sourceFiles: source))
        let request = AgentNativeRoleRequest(role: .debugger, taskID: taskID, workID: context.workID,
                                             revision: revision, phase: .investigating,
                                             requirements: Set(requirements.map(\.id)), evidence: context.evidenceReferences,
                                             document: String(decoding: payload, as: UTF8.self), contextLimit: contextLimit,
                                             maximumNewTokens: maximumNewTokens, maximumOutputBytes: maximumOutputBytes)
        _ = try await executeNativeRole(request)
    }

    func executeNextAutonomousRole(taskID: UUID, writer: AgentGitWriter, sourcePaths: [String],
                                   contextLimit: Int, maximumNewTokens: Int, maximumOutputBytes: Int) async throws
        -> AgentBoundRoleResponse? {
        let revision = try await writer.currentHEAD()
        let input = try await autonomousRoleInput(taskID: taskID, writer: writer, revision: revision, paths: sourcePaths)
        let payload = try JSONEncoder().encode(AuthorizedWorkInput(requirements: input.requirements,
                                                                  sourceFiles: input.source, repair: input.repair, diagnosis: input.diagnosis,
                                                                  repairPlan: input.plan))
        return try await executeNextImplementationRole(taskID: taskID, revision: revision,
                                                       source: String(decoding: payload, as: UTF8.self),
                                                       contextLimit: contextLimit, maximumNewTokens: maximumNewTokens,
                                                       maximumOutputBytes: maximumOutputBytes)
    }

    func executeNextImplementationRole(taskID: UUID, revision: String, source: String,
                                       contextLimit: Int, maximumNewTokens: Int, maximumOutputBytes: Int) async throws
        -> AgentBoundRoleResponse? {
        guard let context = try await implementationRoleContext(taskID: taskID, revision: revision) else { return nil }
        let files = context.patch?.diff?.map { file in
            WorkInput.File(path: file.path, before: file.before.map { String(decoding: $0, as: UTF8.self) },
                           after: file.after.map { String(decoding: $0, as: UTF8.self) })
        }
        let payload = try JSONEncoder().encode(WorkInput(source: source, earlierProposals: context.proposals,
                                                       changeIdentity: context.patch?.changeIdentity, files: files))
        let request = AgentNativeRoleRequest(role: context.role, taskID: taskID, workID: context.unit.id,
                                             revision: revision, phase: .implementing,
                                             requirements: context.unit.requirements, evidence: context.evidence,
                                             document: String(decoding: payload, as: UTF8.self),
                                             contextLimit: contextLimit, maximumNewTokens: maximumNewTokens,
                                             maximumOutputBytes: maximumOutputBytes)
        return try await executeNativeRole(request, followSchedule: true,
                                           patchID: context.role == .coder ? nil : context.patch?.id)
    }

    func executeNativeRole(_ request: AgentNativeRoleRequest, followSchedule: Bool = false,
                           patchID: UUID? = nil) async throws -> AgentBoundRoleResponse {
        let knowledge = try await nativeRoleKnowledge(taskID: request.taskID, role: request.role,
                                                      requirementIDs: request.requirements)
        let timeout = try await roleTimeout(taskID: request.taskID)
        let clarifications = try await answeredClarifications(taskID: request.taskID)
        return try await executeRole(taskID: request.taskID, workID: request.workID, role: request.role,
                                     revision: request.revision, phase: request.phase,
                                     requirements: request.requirements, followSchedule: followSchedule, patchID: patchID) {
            try await AgentNativeRoleRunner.run(request, knowledge: knowledge, timeoutSeconds: timeout,
                                               clarifications: clarifications)
        }
    }
}
