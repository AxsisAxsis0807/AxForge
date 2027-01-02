import Foundation

actor AgentKnowledgeStore {
    static let externalProposalsNamespace = "ExternalProposals"
    static let failedRepairsNamespace = "FailedRepairs"
    static let hypothesesNamespace = "DiagnosticHypotheses"
    static let maximumExternalProposalBytes = 16_384
    static let application = AgentKnowledgeStore(file: URL.applicationSupportDirectory
        .appendingPathComponent("AxForge", isDirectory: true)
        .appendingPathComponent("knowledge.json"))

    private let file: URL
    init(file: URL) { self.file = file }

    func load() throws -> [AgentKnowledgeEntry] {
        guard FileManager.default.fileExists(atPath: file.path) else { return [] }
        let entries = try JSONDecoder().decode([AgentKnowledgeEntry].self, from: Data(contentsOf: file))
        _ = try AgentKnowledgeIndex(entries: entries)
        return entries
    }

    // Called only by trusted host after independent verification, never directly by model output.
    func remember(_ entry: AgentKnowledgeEntry, verifiedTask: AgentTaskState,
                  evidenceRequirement: String) throws {
        guard entry.verified,
              ![Self.externalProposalsNamespace, Self.failedRepairsNamespace, Self.hypothesesNamespace].contains(entry.namespace),
              verifiedTask.phase == .completed,
              verifiedTask.evidenceRevision == entry.revision,
              verifiedTask.evidence[evidenceRequirement] == entry.source,
              !entry.source.isEmpty else { throw AgentKnowledgeError.invalidEntry }
        var entries = try load()
        guard !entries.contains(where: {
            ($0.id == entry.id && $0.verified) ||
            ($0.verified && $0.namespace == entry.namespace && $0.metadata?.project == entry.metadata?.project &&
             $0.metadata?.projectID == entry.metadata?.projectID &&
             $0.revision == entry.revision && $0.text == entry.text)
        }) else { throw AgentKnowledgeError.duplicateID }
        // A verified host result may promote its matching imported hypothesis.
        if let index = entries.firstIndex(where: { $0.id == entry.id }) {
            let old = entries[index]
            guard old.namespace == entry.namespace, old.metadata?.project == entry.metadata?.project,
                  old.metadata?.projectID == entry.metadata?.projectID,
                  old.text == entry.text, old.revision == entry.revision else { throw AgentKnowledgeError.duplicateID }
            entries[index] = entry
        } else {
            entries.append(entry)
        }
        try save(entries)
    }

    func exportArchive() throws -> Data {
        try JSONEncoder().encode(AgentKnowledgeArchive(version: 1, entries: load()))
    }

    func archiveRepairObservations(_ task: AgentTaskState, at date: Date = Date()) throws {
        guard let context = task.repairContext, let target = task.autonomy?.target,
              !context.evidenceReferences.isEmpty,
              let operation = task.gitOperations?.first(where: {
                  $0.id == context.operationID && $0.commit == context.revision &&
                  $0.repository == target.repository && $0.branch == target.branch
              }),
              task.actionsObservations?.contains(where: {
                  $0.gitOperationID == operation.id && $0.run?.id == context.runID &&
                  $0.run?.run_attempt == context.runAttempt && $0.revision == context.revision &&
                  $0.run?.conclusion == "failure"
              }) == true else { throw AgentKnowledgeError.invalidEntry }
        let reference = "actions/run/\(context.runID)/attempt/\(context.runAttempt)"
        let key = task.id.uuidString + "/" + operation.id.uuidString + "/" + reference
        let requirements = Set(context.failures.map(\.requirement)).sorted()
        let files = operation.changes.map(\.path)
        let evidence = context.evidenceReferences.sorted()
        guard !(requirements + files).contains(where: AgentRoleKnowledgeContext.containsCredentialMarker) else { return }
        let failedText = "CI が失敗した修正。\n" + evidence.joined(separator: "\n")
        let metadata = AgentKnowledgeMetadata(project: target.repository, projectID: task.instruction?.source?.project?.id,
            title: "検証に失敗した修正", requirementIDs: requirements, files: files, evidence: evidence,
            created: date, updated: date)
        var additions = [AgentKnowledgeEntry(id: "failed/" + key, namespace: Self.failedRepairsNamespace,
            revision: context.revision, source: reference, text: failedText, verified: false, metadata: metadata)]
        if let diagnosis = task.repairDiagnosis(for: context) {
            let text = ([diagnosis.summary] + diagnosis.findings + diagnosis.unresolved).joined(separator: "\n")
            if text.utf8.count <= Self.maximumExternalProposalBytes,
               !AgentRoleKnowledgeContext.containsCredentialMarker(text) {
                var hypothesisMetadata = metadata
                hypothesisMetadata.title = "未検証の原因仮説"
                hypothesisMetadata.relatedIDs = additions.map(\.id)
                let digest = AgentGitOperation.digest(Data(text.utf8))
                additions.append(.init(id: "hypothesis/" + key + "/" + digest, namespace: Self.hypothesesNamespace,
                    revision: context.revision, source: reference, text: text, verified: false, metadata: hypothesisMetadata))
            }
        }
        var entries = try load()
        let existing = Set(entries.map(\.id))
        additions.removeAll { existing.contains($0.id) }
        if !additions.isEmpty {
            entries.append(contentsOf: additions)
            try save(entries)
        }
    }

    func recordVerifiedCompletion(_ task: AgentTaskState, at date: Date = Date()) throws {
        guard task.phase == .completed, let target = task.autonomy?.target,
              let revision = task.evidenceRevision, task.hasFinalActionsEvidence(for: revision),
              let instruction = task.instruction else { throw AgentKnowledgeError.invalidEntry }
        try instruction.validate(expectedMandatory: task.requirements)
        var entries = try load()
        let old = Dictionary(uniqueKeysWithValues: entries.map { ($0.id, $0) })
        let countBefore = entries.count
        for requirement in instruction.requirements where requirement.mandatory {
            guard let reference = task.evidence[requirement.id] else { throw AgentKnowledgeError.invalidEntry }
            let id = "verified/" + task.id.uuidString + "/" + revision + "/" + requirement.id
            let fields = [requirement.id, requirement.description, requirement.verification, reference] + requirement.paths
            guard !fields.contains(where: AgentRoleKnowledgeContext.containsCredentialMarker) else { continue }
            let text = requirement.description + "\nVerification: " + requirement.verification
            if let stored = old[id] {
                guard stored.verified, stored.namespace == "Project", stored.metadata?.project == target.repository,
                      stored.metadata?.projectID == instruction.source?.project?.id,
                      stored.revision == revision, stored.source == reference, stored.text == text else {
                    throw AgentKnowledgeError.duplicateID
                }
                continue
            }
            let unit = task.workPlan?.units.first(where: { $0.requirements.contains(requirement.id) })
            let verifiedWork = unit.flatMap { task.verifiedWork?[$0.id] }
            let applied = unit.flatMap { unit in
                task.gitOperations?.last {
                    $0.workID == unit.id && $0.commit != nil && $0.commit == verifiedWork?.revision &&
                    $0.repository == target.repository && $0.branch == target.branch
                }
            }
            let files = (applied?.changes.map(\.path) ?? requirement.paths)
                .filter { !AgentRoleKnowledgeContext.containsCredentialMarker($0) }
            let evidence = Set([reference, verifiedWork?.evidence[requirement.id]].compactMap { $0 }).sorted()
            let metadata = AgentKnowledgeMetadata(project: target.repository, projectID: instruction.source?.project?.id,
                title: requirement.id,
                requirementIDs: [requirement.id], files: files,
                evidence: evidence, verifiedCommit: applied?.commit, created: date, updated: date)
            entries.append(AgentKnowledgeEntry(id: id, namespace: "Project", revision: revision,
                                               source: reference, text: text, verified: true, metadata: metadata))
        }
        if entries.count != countBefore { try save(entries) }
    }

    @discardableResult
    func importExternalProposal(_ text: String, task: AgentTaskState, at date: Date = Date()) throws -> String {
        guard text.utf8.count <= Self.maximumExternalProposalBytes else { throw AgentKnowledgeError.budgetExceeded }
        let content = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty, !AgentRoleKnowledgeContext.containsCredentialMarker(content),
              [.blocked, .stopped, .investigating, .paused].contains(task.phase),
              let target = task.autonomy?.target,
              let revision = task.gitOperations?.compactMap(\.commit).last ?? task.repairContext?.revision,
              revision.range(of: "^[0-9a-f]{40}$", options: .regularExpression) != nil else {
            throw AgentKnowledgeError.invalidEntry
        }
        let source = "external-task/" + task.id.uuidString
        var entries = try load()
        if let stored = entries.first(where: {
            $0.namespace == Self.externalProposalsNamespace && $0.source == source &&
            $0.revision == revision && $0.text == content
        }) { return stored.id }
        let id = UUID().uuidString
        let metadata = AgentKnowledgeMetadata(project: target.repository, projectID: task.instruction?.source?.project?.id,
                                              title: "外部AIの未検証提案",
                                              created: date, updated: date)
        entries.append(AgentKnowledgeEntry(id: id, namespace: Self.externalProposalsNamespace, revision: revision,
                                           source: source, text: content, verified: false, metadata: metadata))
        try save(entries)
        return id
    }

    func importArchive(_ data: Data) throws {
        guard data.count <= 2_000_000 else { throw AgentKnowledgeError.budgetExceeded }
        let archive = try JSONDecoder().decode(AgentKnowledgeArchive.self, from: data)
        guard archive.version == 1 else { throw AgentKnowledgeError.invalidEntry }
        var entries = try load()
        for item in archive.entries {
            // File imports cannot assert completed verification or become mandatory rules.
            let hypothesis = AgentKnowledgeEntry(id: item.id, namespace: item.namespace,
                                                 revision: item.revision, source: item.source,
                                                 text: item.text, verified: false, metadata: item.metadata)
            entries.append(hypothesis)
        }
        try save(entries)
    }

    func disable(id: String, at date: Date = Date()) throws {
        try setActive(false, id: id, at: date)
    }

    func setActive(_ active: Bool, id: String, at date: Date = Date()) throws {
        var entries = try load()
        guard let index = entries.firstIndex(where: { $0.id == id }) else { throw AgentKnowledgeError.invalidEntry }
        var metadata = entries[index].metadata ?? AgentKnowledgeMetadata()
        guard metadata.active != active else { return }
        metadata.active = active
        metadata.updated = date
        entries[index].metadata = metadata
        try save(entries)
    }

    private func save(_ entries: [AgentKnowledgeEntry]) throws {
        _ = try AgentKnowledgeIndex(entries: entries)
        let data = try JSONEncoder().encode(entries)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try AgentCheckpointFile.replace(data, at: file)
    }

    func index() throws -> AgentKnowledgeIndex {
        try AgentKnowledgeIndex(entries: load())
    }
}
