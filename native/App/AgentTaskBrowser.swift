import Foundation
import SwiftUI

struct AgentTaskBrowser: View {
    @Environment(\.dismiss) private var dismiss
    @State private var reports: [AgentStopReport] = []
    @State private var unreadable = 0
    @State private var loadFailed = false

    private let store = AgentTaskStore(directory: URL.applicationSupportDirectory
        .appendingPathComponent("AxForge", isDirectory: true)
        .appendingPathComponent("AgentTasks", isDirectory: true))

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
    let report: AgentStopReport

    var body: some View {
        Form {
            Section("進行状況") {
                LabeledContent("工程", value: report.phase.taskLabel)
                LabeledContent("検証済み", value: String(report.verifiedEvidence.count))
                LabeledContent("未解決", value: String(report.unresolved.count))
                if let reason = report.reason { Text(reason).textSelection(.enabled) }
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
                        LabeledContent(item.branch, value: item.commit ?? "結果を照合中")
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
