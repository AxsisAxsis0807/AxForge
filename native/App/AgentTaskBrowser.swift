import Foundation
import SwiftUI
import UniformTypeIdentifiers

struct AgentTaskBrowser: View {
    var conversationID: UUID?

    @Environment(\.dismiss) private var dismiss
    @State private var reports: [AgentStopReport] = []
    @State private var unreadable = 0
    @State private var loadFailed = false
    @State private var showKnowledge = false
    @State private var showTextTask = false

    private let store = AgentTaskStore.application

    var body: some View {
        NavigationStack {
            List {
                if loadFailed {
                    Text("タスクを読み込めませんでした。").foregroundStyle(.secondary)
                } else if unreadable > 0 {
                    Text("読み込めなかったタスク: \(unreadable)").foregroundStyle(.secondary)
                }
                if reports.isEmpty && !loadFailed {
                    ContentUnavailableView("保存済みタスクがありません", systemImage: "list.bullet.rectangle")
                }
                ForEach(reports, id: \.taskID) { report in
                    NavigationLink {
                        AgentTaskReportView(report: report)
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(report.phase.taskLabel).font(.headline)
                            Text(report.taskID.uuidString).font(.caption.monospaced()).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .navigationTitle("タスク")
            .toolbar {
                Button("閉じる") { dismiss() }
                Button("ローカル知識") { showKnowledge = true }
                if conversationID == nil { Button("指示から作成") { showTextTask = true } }
            }
            .sheet(isPresented: $showKnowledge) { AgentKnowledgeLibraryView() }
            .sheet(isPresented: $showTextTask, onDismiss: { Task { await reload() } }) { AgentTextTaskEntry() }
            .task { await reload() }
            .refreshable { await reload() }
        }
    }

    @MainActor private func reload() async {
        do {
            let checkpoint = try await store.reports()
            if let conversationID {
                reports = checkpoint.reports.filter { $0.source?.conversationID == conversationID }
            } else {
                reports = checkpoint.reports
            }
            unreadable = checkpoint.unreadable
            loadFailed = false
        } catch {
            loadFailed = true
        }
    }
}

private struct AgentTextTaskEntry: View {
    @Environment(\.dismiss) private var dismiss
    @State private var instruction = ""
    @State private var draft: NativeConversationLibrary.Attachment?

    var body: some View {
        NavigationStack {
            Form {
                TextEditor(text: $instruction).frame(minHeight: 220).accessibilityLabel("開発指示の全文")
                Button("要件の確認へ") {
                    draft = .init(id: UUID(), name: "開発指示",
                                  pages: [.init(number: 1, text: instruction)])
                }
                .disabled(instruction.utf8.count > 8 * 1_024 * 1_024 ||
                          instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .navigationTitle("開発指示")
            .toolbar { Button("閉じる") { dismiss() } }
            .sheet(item: $draft) { AgentDocumentTaskView(attachment: $0, source: nil) }
        }
    }
}

private struct AgentTaskReportView: View {
    @State private var report: AgentStopReport
    @State private var acting = false
    @State private var actionError: String?
    @State private var confirmStop = false
    @State private var showAuthorization = false
    @State private var showSpecification = false
    @State private var showExecutionSettings = false
    @State private var runningAutonomy = false
    @State private var executionMessage: String?
    @State private var showHandoff = false
    @State private var includeHandoffSource = false
    @State private var findingToApprove: AgentFinding?
    @State private var confirmIndependent = false
    @State private var importingIsolatedEvidence = false
    @State private var reproductionRequest: String?
    @State private var runtimeReproductionPreview: String?
    @State private var pullRequestPreview: AgentPullRequestIntent?
    @State private var showExternalProposal = false
    @State private var externalProposalText = ""
    @State private var answers: [UUID: String] = [:]

    init(report: AgentStopReport) {
        _report = State(initialValue: report)
    }

    private var hasUnresolvedExternalOperation: Bool {
        report.gitOperations?.contains(where: { $0.commit == nil }) == true ||
        report.actionsObservations?.contains(where: { ($0.dispatchIntent != nil && $0.run == nil) ||
            $0.retries?.contains { $0.observedAttempt == nil } == true }) == true
    }

    private var hasUnresolvedOperation: Bool {
        hasUnresolvedExternalOperation || report.roleAttempts?.contains(where: { $0.result == .pending }) == true ||
        report.attempts.contains { kind, count in
            count > 0 && !report.history.contains { $0.kind == kind && $0.attempt == count }
        }
    }

    private var supportsPause: Bool {
        [.planning, .implementing, .verifying, .reviewing, .investigating].contains(report.phase)
    }

    var body: some View {
        Form {
            Section("進行状況") {
                LabeledContent("工程", value: report.phase.taskLabel)
                LabeledContent("検証済み", value: String(report.verifiedEvidence.count))
                LabeledContent("未解決", value: String(report.unresolved.count))
                if let id = report.activeWorkID { LabeledContent("作業ID", value: id.uuidString) }
                if let revision = report.lastVerifiedRevision {
                    LabeledContent("最後の検証済みコミット", value: revision).textSelection(.enabled)
                }
                if let reason = report.reason { Text(reason).textSelection(.enabled) }
                if hasUnresolvedOperation { Text("結果が未確定の操作があります。").foregroundStyle(.secondary) }
            }
            instructionAndQuestions
            savedWork
            if report.phase != .completed {
                Section("タスク操作") {
                    if supportsPause {
                        Button("一時停止") { perform(.pause) }
                    }
                    if hasUnresolvedExternalOperation {
                        Button("GitHub・Actions の未確定操作を照合") { reconcileExternalOperations() }
                            .disabled(runningAutonomy)
                    }
                    if report.phase == .paused {
                        Button("再開可能な状態に戻す") { perform(.resume) }
                            .disabled(hasUnresolvedOperation)
                    }
                    if report.readOnlyActionsAudit != nil || report.roleAttempts?.contains(where: { $0.result == .pending }) == true {
                        Button("中断した処理を照合") { recoverInterruptedWork() }
                            .disabled(runningAutonomy)
                    }
                    if report.phase == .blocked || report.phase == .stopped {
                        Button("読み取り専用の原因究明に切り替える") { perform(nil) }
                            .disabled(hasUnresolvedOperation)
                    }
                    if report.phase != .stopped {
                        Button("停止", role: .destructive) { confirmStop = true }
                    }
                    if acting { ProgressView() }
                    if let actionError { Text(actionError).foregroundStyle(.secondary) }
                }
                .disabled(acting)
            }
            if report.autonomy != nil {
                Section("連続実行") {
                    if report.phase == .queued {
                        Button("接続と実行設定") { showExecutionSettings = true }.disabled(runningAutonomy)
                    }
                    if [.queued, .planning, .implementing, .verifying, .reviewing, .investigating].contains(report.phase) {
                        if runningAutonomy {
                            ProgressView("許可された工程を実行中")
                            Button("この画面での実行を中断") { runningAutonomy = false }
                        } else {
                            Button("通常モードを開始") { runningAutonomy = true }
                                .disabled(report.executionSettings == nil || acting ||
                                          report.clarifications?.contains(where: { $0.answer == nil }) == true)
                        }
                    }
                    if let executionMessage { Text(executionMessage).foregroundStyle(.secondary) }
                }
            }
            if let authorization = report.autonomy {
                Section("自律開発の許可") {
                    LabeledContent("リポジトリ", value: authorization.target.repository)
                    LabeledContent("ブランチ", value: authorization.target.branch)
                    ForEach(authorization.directories.sorted(), id: \.self) { path in Text(path + "/") }
                    ForEach(authorization.filePaths.sorted(), id: \.self) { path in Text(path) }
                }
            } else if report.phase == .queued {
                Section("自律開発の許可") {
                    Button("初回の作業範囲を設定") { showAuthorization = true }
                }
            }
            if report.reviewForSpecificationApproval != nil {
                Section("例外操作") {
                    if report.specificationApproval != nil {
                        Text("個別承認を保存済み").foregroundStyle(.secondary)
                    } else {
                        Button("重大な変更を確認") { showSpecification = true }
                    }
                }
            }
            if let rejectedPatchID = report.rejectedPatchID {
                Section("修正案のレビュー") {
                    if let rejected = report.roleAttempts?.last(where: {
                        $0.patchID == rejectedPatchID && $0.proposal?.reviewAccepted == false
                    })?.proposal {
                        Text(rejected.summary).textSelection(.enabled)
                        ForEach(Array(rejected.findings.enumerated()), id: \.offset) { _, finding in
                            Text(finding).textSelection(.enabled)
                        }
                    }
                    Button("レビューを踏まえて修正案を作り直す") { requestReviewRevision(rejectedPatchID) }
                        .disabled(acting || runningAutonomy)
                }
            }
            Section("要件") {
                if let required = report.mandatoryRequirements, !required.isEmpty {
                    let count = required.intersection(report.verifiedEvidence.keys).count
                    ProgressView(value: Double(count), total: Double(required.count)) {
                        Text("必須要件の検証 \(count) / \(required.count)")
                    }
                }
                if let title = report.activeWorkTitle {
                    LabeledContent("作業単位", value: title)
                }
                if let current = report.roleAttempts?.last(where: { $0.result == .pending }) {
                    LabeledContent("実行中のロール", value: current.role.rawValue)
                }
                ForEach(report.verifiedEvidence.keys.sorted(), id: \.self) { id in
                    VStack(alignment: .leading) {
                        Text(id)
                        Text(report.verifiedEvidence[id] ?? "").font(.caption).textSelection(.enabled)
                    }
                }
                ForEach(report.unresolved, id: \.self) { id in Text(id).foregroundStyle(.secondary) }
            }
            Section("試行予算") {
                ForEach(AgentAttempt.allCases, id: \.self) { attempt in
                    LabeledContent(attempt.rawValue,
                        value: "\(report.attempts[attempt, default: 0]) / \(report.limits[attempt, default: 0])")
                }
                if let resumePhase = report.resumePhase {
                    LabeledContent("再開地点", value: resumePhase.taskLabel)
                }
            }
            if let operations = report.gitOperations, !operations.isEmpty {
                Section("GitHub") {
                    ForEach(operations, id: \.id) { item in
                        LabeledContent(item.branch, value: item.commit ?? "結果未確定")
                    }
                }
            }
            if let observations = report.actionsObservations, !observations.isEmpty {
                Section("Actions") {
                    ForEach(observations, id: \.id) { item in
                        DisclosureGroup("ワークフロー \(item.workflow) · \(item.run?.conclusion ?? item.run?.status ?? "Run未特定")") {
                            Text(item.revision).font(.caption.monospaced()).textSelection(.enabled)
                            if let run = item.run {
                                LabeledContent("Run \(run.id)", value: "試行 \(run.run_attempt)")
                            }
                            ForEach(item.jobs ?? [], id: \.id) { job in
                                DisclosureGroup(job.name + " · " + (job.conclusion ?? job.status)) {
                                    ForEach(job.steps ?? [], id: \.number) { step in
                                        LabeledContent(step.name, value: step.conclusion ?? step.status)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if report.phase == .completed && report.autonomy != nil {
                if report.executionSettings?.ipaWorkflow != nil { ipaHandoffSection }
                Section("検証済み知識") {
                    Button("検証結果をローカル知識へ保存") { saveTaskKnowledge() }
                        .disabled(acting || runningAutonomy)
                }
                pullRequestSection
            }
            if report.autonomy != nil && report.executionSettings != nil {
                Section("隔離CIの参考証跡") {
                    Button("検証済みJSONを取り込む") { importingIsolatedEvidence = true }
                        .disabled(acting || runningAutonomy)
                    ForEach(report.isolatedEvidence ?? [], id: \.recordKey) { item in
                        DisclosureGroup("Run \(item.run_id) / \(item.run_attempt)") {
                            LabeledContent(item.scenario, value: item.result)
                            ForEach(item.additionalCases ?? [], id: \.scenario) { outcome in
                                LabeledContent(outcome.scenario, value: outcome.result)
                            }
                        }
                    }
                }
            }
            if report.independentInvestigation == true && report.phase == .investigating {
                Section("独立原因究明") {
                    let diagnostics = report.independentDiagnostics ?? []
                    Button("保存済みの試行から診断を再取得") { refreshFailureDiagnostics() }
                        .disabled(acting || runningAutonomy)
                    if diagnostics.isEmpty {
                        Text("照合できるソース位置付きの失敗診断がありません。")
                            .foregroundStyle(.secondary)
                    } else {
                        Menu("失敗診断を選んで原因候補を取得") {
                            ForEach(Array(diagnostics.enumerated()), id: \.offset) { _, diagnostic in
                                Button("\(diagnostic.path):\(diagnostic.line) · \(diagnostic.category)") {
                                    independentAction(nil, selecting: diagnostic)
                                }
                            }
                        }
                        .disabled(acting || runningAutonomy)
                    }
                    if report.executionSettings?.reproductionWorkflow != nil {
                        let compiler = diagnostics.filter { $0.category == "compiler error" }
                        if !compiler.isEmpty {
                            Menu("コンパイラ再現の対象を選ぶ") {
                                ForEach(Array(compiler.enumerated()), id: \.offset) { _, diagnostic in
                                    Button("\(diagnostic.path):\(diagnostic.line)") { prepareReproduction(selecting: diagnostic) }
                                }
                            }
                            .disabled(acting || runningAutonomy)
                        }
                        if let reproductionRequest {
                            ShareLink("手動ワークフロー用JSONを共有", item: reproductionRequest)
                        }
                    }
                }
            }
            if let runtimeReproductionPreview, report.independentInvestigation == true,
               report.phase == .investigating || report.phase == .repairApproval {
                Section("実行時再現依頼") {
                    Text(runtimeReproductionPreview)
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                    ShareLink("手動ワークフロー用JSONを共有", item: runtimeReproductionPreview)
                }
            }
            if !report.findings.isEmpty {
                Section("原因究明") {
                    ForEach(report.findings, id: \.id) { finding in
                        DisclosureGroup("\(finding.path):\(finding.firstLine)") {
                            Text(finding.excerpt).font(.caption.monospaced()).textSelection(.enabled)
                            if let details = finding.details {
                                Text(details.explanation).textSelection(.enabled)
                                Text(details.unresolved.joined(separator: "\n")).foregroundStyle(.secondary)
                            }
                            if report.independentInvestigation == true,
                               report.phase == .investigating || report.phase == .repairApproval,
                               report.executionSettings?.reproductionWorkflow != nil {
                                Button("登録済みの実行時再現を準備") {
                                    prepareRuntimeReproduction(finding.id)
                                }
                                .disabled(acting || runningAutonomy)
                            }
                            ForEach((report.isolatedEvidence ?? []).filter {
                                $0.runtimeRequest?.binding?.findingID == finding.id
                            }, id: \.recordKey) { item in
                                LabeledContent("参考証跡 Run \(item.run_id) / \(item.run_attempt)", value: item.result)
                            }
                            if report.independentInvestigation == true && report.phase == .repairApproval &&
                                finding.confidence != .uncertain {
                                Button("この候補の修正を承認") {
                                    findingToApprove = finding
                                    confirmIndependent = true
                                }
                                .disabled(acting)
                            }
                        }
                    }
                }
            }
            if [.blocked, .stopped, .investigating, .paused].contains(report.phase) {
                Section("引き継ぎ") {
                    Button("共有用の引き継ぎを確認") {
                        includeHandoffSource = false
                        showHandoff = true
                    }
                    if report.autonomy != nil {
                        Button("外部AIの提案を取り込む") {
                            externalProposalText = ""
                            showExternalProposal = true
                        }
                        .disabled(acting || runningAutonomy)
                    }
                }
            }
            if let faults = report.faults, !faults.isEmpty {
                Section("障害記録") {
                    ForEach(faults.reversed(), id: \.id) { fault in
                        DisclosureGroup(fault.component.rawValue + " · " + fault.kind.rawValue) {
                            Text(fault.time, style: .date)
                            LabeledContent("発生工程", value: fault.phase.taskLabel)
                            LabeledContent("再開地点", value: fault.resumePhase.taskLabel)
                            LabeledContent("未確定の操作", value: String(fault.pendingOperationIDs.count))
                            if let checkpointKind = fault.checkpointKind {
                                LabeledContent("同時に発生した保存障害", value: checkpointKind.rawValue)
                            }
                            Text(fault.recovery.rawValue).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            if !report.history.isEmpty {
                Section {
                    DisclosureGroup("試行履歴") {
                        ForEach(Array(report.history.enumerated()), id: \.offset) { _, item in
                            VStack(alignment: .leading) {
                                Text(item.summary)
                                Text(item.outcome).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("タスク詳細")
        .task(id: runningAutonomy) {
            if runningAutonomy { await runAutonomy() }
        }
        .fileImporter(isPresented: $importingIsolatedEvidence, allowedContentTypes: [.json]) { result in
            importIsolated(result)
        }
        .sheet(isPresented: $showHandoff) {
            NavigationStack {
                let handoff = report.handoff(includeSource: includeHandoffSource)
                ScrollView {
                    Toggle("原要求とコード抜粋を含める", isOn: $includeHandoffSource)
                        .padding([.horizontal, .top])
                    Text(handoff)
                        .font(.footnote.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding()
                }
                .navigationTitle("引き継ぎ")
                .toolbar {
                    Button("閉じる") { showHandoff = false }
                    ShareLink(item: handoff) { Text("共有") }
                }
            }
        }
        .sheet(isPresented: $showExternalProposal) { externalProposalSheet }
        .sheet(isPresented: $showExecutionSettings) {
            AgentExecutionSettingsView(report: report, didSave: refresh)
        }
        .sheet(isPresented: $showAuthorization) {
            AgentInitialAuthorizationView(taskID: report.taskID,
                                          requirements: Set(report.unresolved).union(report.verifiedEvidence.keys),
                                          didSave: refresh)
        }
        .sheet(isPresented: $showSpecification) {
            if let review = report.reviewForSpecificationApproval {
                AgentSpecificationApprovalView(review: review, didSave: refresh)
            }
        }
        .task { await refresh() }
        .refreshable { await refresh() }
        .confirmationDialog("独立調査の修正を許可しますか？", isPresented: $confirmIndependent, titleVisibility: .visible) {
            if let findingToApprove {
                Button("表示した候補を承認") { independentAction(findingToApprove) }
            }
        } message: {
            if let findingToApprove {
                Text(findingToApprove.path + " @ " + findingToApprove.revision)
            }
        }
        .confirmationDialog("このタスクを停止しますか？", isPresented: $confirmStop, titleVisibility: .visible) {
            Button("タスクを停止", role: .destructive) { perform(.stop) }
        } message: {
            Text("送信済みのGitHub操作やActions Runは別途照合されます。")
        }
    }

    private var pullRequestSection: some View {
        Section("プルリクエスト") {
            if let operation = report.pullRequest {
                if let number = operation.number,
                   let url = URL(string: "https://github.com/\(operation.target.repository)/pull/\(number)") {
                    Link("下書き PR #\(number) を開く", destination: url)
                } else {
                    Text("作成結果の照合が必要です。")
                    Button("作成済み PR を照合") { reconcileTaskPullRequest() }
                        .disabled(acting || runningAutonomy)
                }
            } else if let draft = pullRequestPreview {
                Text(draft.title)
                LabeledContent("リポジトリ", value: draft.target.repository)
                LabeledContent("変更ブランチ", value: draft.target.branch)
                LabeledContent("取り込み先", value: draft.base)
                Text(draft.revision).font(.caption.monospaced()).textSelection(.enabled)
                Button("承認して下書き PR を作成") { submitTaskPullRequest(draft) }
                    .disabled(acting || runningAutonomy)
                Button("キャンセル") { pullRequestPreview = nil }
                    .disabled(acting)
            } else {
                Button("下書き PR をプレビュー") { prepareTaskPullRequest() }
                    .disabled(acting || runningAutonomy)
            }
        }
    }

    private var externalProposalSheet: some View {
        NavigationStack {
            Form {
                Text("提案は未検証としてローカル知識に保存されます。資格情報を除いて貼り付けてください。")
                TextEditor(text: $externalProposalText)
                    .frame(minHeight: 180)
                    .accessibilityLabel("外部AIの提案")
                if let actionError { Text(actionError).foregroundStyle(.secondary) }
            }
            .navigationTitle("未検証の提案")
            .interactiveDismissDisabled(acting)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("キャンセル") { showExternalProposal = false }.disabled(acting)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("ローカルに保存") { importExternalProposal() }
                        .disabled(acting || externalProposalText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }

    @ViewBuilder private var instructionAndQuestions: some View {
        if let pages = report.originalPages, !pages.isEmpty {
            Section {
                DisclosureGroup("元の指示全文") {
                    ForEach(pages, id: \.number) { page in
                        Text(page.text ?? "ページ \(page.number) のテキストを取得できません。")
                            .textSelection(.enabled)
                    }
                }
            }
        }
        if let questions = report.clarifications, !questions.isEmpty {
            Section("Plannerからの確認") {
                ForEach(questions) { item in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(item.question).textSelection(.enabled)
                        if let answer = item.answer {
                            Text(answer).foregroundStyle(.secondary).textSelection(.enabled)
                        } else if report.phase == .planning || report.resumePhase == .planning {
                            let draft = Binding(get: { answers[item.id] ?? "" }, set: { answers[item.id] = $0 })
                            TextField("回答", text: draft, axis: .vertical)
                            Button("回答を保存") { saveClarification(item.id) }
                                .disabled(acting || runningAutonomy || draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        } else {
                            Text("未回答").foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        if let plan = report.workPlan {
            Section("作業計画") {
                ForEach(plan.units, id: \.id) { unit in
                    let status = report.verifiedWork?[unit.id] != nil ? "検証済み" :
                        (report.activeWorkID == unit.id ? "現在の作業" : "未完了")
                    LabeledContent(unit.title, value: status)
                }
            }
        }
    }

    @ViewBuilder private var savedWork: some View {
        if let patch = report.savedPatch, let changes = patch.diff {
            Section {
                DisclosureGroup("保存済みの変更案") {
                    Text(patch.expectedHEAD).font(.caption.monospaced()).textSelection(.enabled)
                    ForEach(changes, id: \.path) { file in
                        DisclosureGroup(file.path) {
                            if let before = file.before {
                                Text("変更前")
                                Text(verbatim: String(decoding: before, as: UTF8.self))
                                    .font(.caption.monospaced()).textSelection(.enabled)
                            }
                            if let after = file.after {
                                Text("変更後")
                                Text(verbatim: String(decoding: after, as: UTF8.self))
                                    .font(.caption.monospaced()).textSelection(.enabled)
                            }
                        }
                    }
                }
            }
        }
        let decisions = (report.roleAttempts ?? []).filter { $0.result != .pending }
        if !decisions.isEmpty {
            Section {
                DisclosureGroup("保存済みのロール判断") {
                    ForEach(decisions, id: \.id) { attempt in
                        LabeledContent(attempt.role.rawValue, value: attempt.result.rawValue)
                        if let proposal = attempt.proposal {
                            if let accepted = proposal.reviewAccepted { Text(accepted ? "承認" : "差し戻し") }
                            Text(proposal.summary).textSelection(.enabled)
                        }
                    }
                }
            }
        }
    }

    private var ipaHandoffSection: some View {
        Section("実機検証用 IPA") {
            if let build = report.ipaBuildObservation, let run = build.run {
                LabeledContent("Run \(run.id) / 試行 \(run.run_attempt)", value: run.conclusion ?? run.status)
                Text(build.revision).font(.caption.monospaced()).textSelection(.enabled)
                if let url = URL(string: "https://github.com/\(build.repository)/actions/runs/\(run.id)/attempts/\(run.run_attempt)") {
                    Link("Actions のビルド結果を開く", destination: url)
                }
                if run.conclusion == "success",
                   build.artifacts?.contains(where: {
                       $0.name == "AxForgeNative-unsigned" && !$0.expired && $0.id > 0 && $0.size_in_bytes > 0
                   }) == true {
                    Text("Run に署名前 IPA の実機検証用成果物があります。")
                }
            } else {
                Text("対象コミットの IPA ビルドは未確認です。")
            }
            Button("既存の IPA ビルドを照合") { refreshIPA() }
                .disabled(acting || runningAutonomy)
        }
    }

    @MainActor private func refreshIPA() {
        guard !acting, !runningAutonomy else { return }
        acting = true
        actionError = nil
        let id = report.taskID
        Task {
            defer { acting = false }
            do {
                try await AgentApplicationAutonomy.shared.refreshIPA(taskID: id)
                await refresh()
            } catch {
                executionMessage = "IPA のビルド情報を照合できませんでした。"
            }
        }
    }

    @MainActor private func saveClarification(_ id: UUID) {
        guard !acting, !runningAutonomy, let answer = answers[id] else { return }
        acting = true
        actionError = nil
        let taskID = report.taskID
        Task {
            defer { acting = false }
            do {
                try await AgentTaskStore.application.update(taskID) { try $0.answerClarification(id, answer: answer) }
                answers.removeValue(forKey: id)
                await refresh()
            } catch {
                actionError = "回答を保存できませんでした。入力とタスク状態を確認してください。"
            }
        }
    }

    @MainActor private func recoverInterruptedWork() {
        guard !acting, !runningAutonomy else { return }
        acting = true
        actionError = nil
        let id = report.taskID
        let store = AgentTaskStore.application
        Task { @MainActor in
            defer { acting = false }
            do {
                let state = try await store.load(id)
                if state.roleAttempts?.contains(where: { $0.result == .pending }) == true {
                    _ = try await store.recoverRoleAttempt(id)
                }
                if state.readOnlyActionsAudit != nil {
                    _ = try await store.recoverReadOnlyActionsAudit(id)
                }
                report = try await store.report(id)
            } catch AgentCoordinatorError.busy {
                actionError = "このタスクはまだ実行中です。"
            } catch {
                actionError = "中断した処理を照合できませんでした。"
            }
        }
    }

    @MainActor private func prepareReproduction(selecting diagnostic: AgentFailureDiagnostic) {
        guard !acting, !runningAutonomy else { return }
        acting = true
        reproductionRequest = nil
        actionError = nil
        Task { @MainActor in
            defer { acting = false }
            do {
                reproductionRequest = try await AgentApplicationAutonomy.shared.exportCompilerReproduction(taskID: report.taskID,
                                                                                                            selecting: diagnostic)
            } catch {
                actionError = "承認済みファイルとコンパイラ診断を照合できませんでした。"
            }
        }
    }

    @MainActor private func importIsolated(_ result: Result<URL, Error>) {
        guard !acting, !runningAutonomy else { return }
        acting = true
        actionError = nil
        Task { @MainActor in
            defer { acting = false }
            do {
                let url = try result.get()
                let granted = url.startAccessingSecurityScopedResource()
                defer { if granted { url.stopAccessingSecurityScopedResource() } }
                let handle = try FileHandle(forReadingFrom: url)
                defer { try? handle.close() }
                var data = Data()
                while data.count <= 8192 {
                    guard let chunk = try handle.read(upToCount: 8193 - data.count), !chunk.isEmpty else { break }
                    data.append(chunk)
                }
                try await AgentApplicationAutonomy.shared.importIsolatedEvidence(taskID: report.taskID, data: data)
                report = try await AgentTaskStore.application.report(report.taskID)
            } catch {
                actionError = "隔離CIの証跡を照合できませんでした。"
            }
        }
    }

    @MainActor private func prepareRuntimeReproduction(_ findingID: UUID) {
        guard !acting, !runningAutonomy else { return }
        acting = true
        actionError = nil
        runtimeReproductionPreview = nil
        Task { @MainActor in
            defer { acting = false }
            do {
                runtimeReproductionPreview = try await AgentApplicationAutonomy.shared
                    .exportRuntimeReproduction(taskID: report.taskID, findingID: findingID)
            } catch {
                actionError = "現在の調査・原因候補・承認範囲を照合できませんでした。"
            }
        }
    }

    @MainActor private func prepareTaskPullRequest() {
        guard !acting, !runningAutonomy else { return }
        acting = true
        actionError = nil
        Task { @MainActor in
            defer { acting = false }
            do {
                pullRequestPreview = try await AgentApplicationAutonomy.shared.preparePullRequest(taskID: report.taskID)
            } catch {
                actionError = "検証済みコミットと PR の対象を照合できませんでした。"
            }
        }
    }

    @MainActor private func submitTaskPullRequest(_ intent: AgentPullRequestIntent) {
        updateTaskPullRequest {
            try await AgentApplicationAutonomy.shared.submitPullRequest(intent)
        }
    }

    @MainActor private func reconcileTaskPullRequest() {
        let taskID = report.taskID
        updateTaskPullRequest {
            try await AgentApplicationAutonomy.shared.reconcilePullRequest(taskID: taskID)
        }
    }

    @MainActor private func updateTaskPullRequest(_ operation: @escaping @Sendable () async throws -> Void) {
        guard !acting, !runningAutonomy else { return }
        acting = true
        actionError = nil
        pullRequestPreview = nil
        Task { @MainActor in
            defer { acting = false }
            do {
                try await operation()
                report = try await AgentTaskStore.application.report(report.taskID)
            } catch {
                if let updated = try? await AgentTaskStore.application.report(report.taskID) { report = updated }
                actionError = "PR の作成または照合を完了できませんでした。"
            }
        }
    }

    @MainActor private func importExternalProposal() {
        guard !acting, !runningAutonomy else { return }
        acting = true
        actionError = nil
        let text = externalProposalText
        Task { @MainActor in
            defer { acting = false }
            do {
                let state = try await AgentTaskStore.application.load(report.taskID)
                try await AgentKnowledgeStore.application.importExternalProposal(text, task: state)
                externalProposalText = ""
                showExternalProposal = false
            } catch {
                actionError = "提案を保存できませんでした。対象コミットと入力内容を確認してください。"
            }
        }
    }

    @MainActor private func saveTaskKnowledge() {
        guard !acting, !runningAutonomy else { return }
        acting = true
        actionError = nil
        Task { @MainActor in
            defer { acting = false }
            do {
                try await AgentApplicationAutonomy.shared.saveVerifiedKnowledge(taskID: report.taskID)
                executionMessage = "検証結果をローカル知識と照合しました。"
            } catch {
                actionError = "検証結果をローカル知識へ保存できませんでした。"
            }
        }
    }

    @MainActor private func independentAction(_ finding: AgentFinding?, selecting diagnostic: AgentFailureDiagnostic? = nil) {
        guard !acting, !runningAutonomy else { return }
        let id = report.taskID
        acting = true
        actionError = nil
        Task {
            defer { acting = false }
            do {
                if let finding {
                    try await AgentApplicationAutonomy.shared.approveIndependentRepair(taskID: id, finding: finding)
                } else {
                    try await AgentApplicationAutonomy.shared.gatherIndependentCandidate(taskID: id, selecting: diagnostic)
                }
                await refresh()
            } catch {
                actionError = "原因情報・対象HEAD・保存済みの失敗証跡を確認してください。"
            }
        }
    }

    @MainActor private func refreshFailureDiagnostics() {
        guard !acting, !runningAutonomy else { return }
        let id = report.taskID
        acting = true
        actionError = nil
        Task {
            defer { acting = false }
            do {
                let count = try await AgentApplicationAutonomy.shared.refreshIndependentDiagnostics(taskID: id)
                await refresh()
                executionMessage = "照合可能な診断 \(count) 件。"
            } catch {
                actionError = "保存した試行のログを取得できませんでした。既存の診断は保持されています。"
            }
        }
    }

    @MainActor private func reconcileExternalOperations() {
        guard !acting, !runningAutonomy else { return }
        acting = true
        actionError = nil
        let id = report.taskID
        Task {
            defer { acting = false }
            do {
                let result = try await AgentApplicationAutonomy.shared.reconcileExternalOperations(taskID: id)
                await refresh()
                executionMessage = result.remaining == 0 ? "未確定操作を照合しました。" : "未確定の操作が \(result.remaining) 件あります。"
                if result.readFailed { actionError = "一部の照合に失敗しました。保存済みの操作は保持されています。" }
            } catch {
                actionError = "外部操作を確認できませんでした。接続と設定を確認してください。"
            }
        }
    }

    @MainActor private func requestReviewRevision(_ patchID: UUID) {
        guard !acting, !runningAutonomy else { return }
        acting = true
        actionError = nil
        let id = report.taskID
        Task {
            defer { acting = false }
            do {
                try await AgentTaskStore.application.update(id) { try $0.requestReviewRevision(patchID: patchID) }
                await refresh()
                executionMessage = "指摘を保存しました。通常モードから修正案の作成を再開できます。"
            } catch {
                actionError = "レビュー内容が変わりました。タスクを更新して確認してください。"
            }
        }
    }

    @MainActor private func runAutonomy() async {
        let id = report.taskID
        executionMessage = nil
        defer { runningAutonomy = false }
        do {
            switch try await AgentApplicationAutonomy.shared.run(taskID: id) {
            case .requiresUserDecision:
                executionMessage = "許可範囲または重大な変更の判定を確認してください。"
            case .waitingForActions:
                executionMessage = "CIの監視時間に達しました。保存したRunを後で再取得できます。"
            case .actionsFailed:
                executionMessage = "CIが失敗しました。確認済みの必須チェック以外の失敗は自動修正しません。"
            case .quiescent(.waitingForReconciliation):
                executionMessage = "外部操作の結果を確定できませんでした。"
            case .quiescent(.waitingForReview):
                executionMessage = "レビューで承認されなかったため、書き込みを停止しました。"
            case .quiescent(.waitingForClarification):
                executionMessage = "Planner の質問を保存しました。回答を保存すると作業を再開できます。"
            case .quiescent(.readyForFinalAudit):
                executionMessage = "検証結果を保存しました。残りの作業と最終監査を確認してください。"
            default:
                executionMessage = "保存した工程で実行を中断しました。"
            }
        } catch is CancellationError {
            executionMessage = "この画面での連続実行を中断しました。"
        } catch let failure as AgentRoleCheckpointFailure {
            executionMessage = failure.localizedDescription
        } catch AgentStateError.staleApproval {
            executionMessage = "対象HEAD・作業範囲・個別承認を確認してください。"
        } catch {
            executionMessage = "連続実行を継続できませんでした。接続とタスクの記録を確認してください。"
        }
        await refresh()
    }

    @MainActor private func perform(_ control: AgentCoordinator.Control?) {
        guard !acting else { return }
        runningAutonomy = false
        acting = true
        actionError = nil
        let id = report.taskID
        Task {
            defer { acting = false }
            do {
                let coordinator = AgentCoordinator.application
                if let control {
                    try await coordinator.control(taskID: id, control)
                } else {
                    try await coordinator.startInvestigation(taskID: id)
                }
                await refresh()
            } catch AgentCoordinatorError.busy {
                actionError = "別の処理が進行中です。"
            } catch AgentStateError.pendingAttempt {
                actionError = "先に未確定の操作を照合してください。"
            } catch {
                actionError = "タスク操作を適用できませんでした。"
            }
        }
    }

    @MainActor private func refresh() async {
        do {
            report = try await AgentTaskStore.application.report(report.taskID)
        } catch {
            actionError = "タスクの状態を取得できませんでした。"
        }
    }
}

private extension AgentPhase {
    var taskLabel: String {
        switch self {
        case .queued: return "待機中"
        case .planning: return "計画中"
        case .implementing: return "実装中"
        case .verifying: return "検証中"
        case .reviewing: return "レビュー中"
        case .investigating: return "原因究明中"
        case .repairApproval: return "修正承認待ち"
        case .blocked: return "ブロック中"
        case .paused: return "一時停止中"
        case .stopped: return "停止済み"
        case .completed: return "完了"
        }
    }
}
