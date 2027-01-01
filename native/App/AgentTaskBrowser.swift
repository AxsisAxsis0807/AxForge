import Foundation
import SwiftUI

struct AgentTaskBrowser: View {
    @Environment(\.dismiss) private var dismiss
    @State private var reports: [AgentStopReport] = []
    @State private var unreadable = 0
    @State private var loadFailed = false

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
            .toolbar { Button("閉じる") { dismiss() } }
            .task { await reload() }
            .refreshable { await reload() }
        }
    }

    @MainActor private func reload() async {
        do {
            let checkpoint = try await store.reports()
            reports = checkpoint.reports
            unreadable = checkpoint.unreadable
            loadFailed = false
        } catch {
            loadFailed = true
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

    init(report: AgentStopReport) {
        _report = State(initialValue: report)
    }

    private var hasUnresolvedOperation: Bool {
        report.gitOperations?.contains(where: { $0.commit == nil }) == true ||
        report.actionsObservations?.contains(where: { $0.retries?.contains { $0.observedAttempt == nil } == true }) == true ||
        report.roleAttempts?.contains(where: { $0.result == .pending }) == true ||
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
                if let reason = report.reason { Text(reason).textSelection(.enabled) }
                if hasUnresolvedOperation { Text("結果が未確定の操作があります。").foregroundStyle(.secondary) }
            }
            if report.phase != .completed {
                Section("タスク操作") {
                    if supportsPause {
                        Button("一時停止") { perform(.pause) }
                    }
                    if report.phase == .paused {
                        Button("再開可能な状態に戻す") { perform(.resume) }
                            .disabled(hasUnresolvedOperation)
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
            Section("要件") {
                ForEach(report.verifiedEvidence.keys.sorted(), id: \.self) { id in
                    VStack(alignment: .leading) {
                        Text(id)
                        Text(report.verifiedEvidence[id] ?? "").font(.caption).textSelection(.enabled)
                    }
                }
                ForEach(report.unresolved, id: \.self) { id in Text(id).foregroundStyle(.secondary) }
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
                        LabeledContent("ワークフロー \(item.workflow)",
                                       value: item.run?.conclusion ?? item.run?.status ?? "Run未特定")
                    }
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
        .refreshable { await refresh() }
        .confirmationDialog("このタスクを停止しますか？", isPresented: $confirmStop, titleVisibility: .visible) {
            Button("タスクを停止", role: .destructive) { perform(.stop) }
        } message: {
            Text("送信済みのGitHub操作やActions Runは別途照合されます。")
        }
    }

    @MainActor private func perform(_ control: AgentCoordinator.Control?) {
        guard !acting else { return }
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
