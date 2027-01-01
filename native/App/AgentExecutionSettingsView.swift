import SwiftUI

struct AgentExecutionSettingsView: View {
    @Environment(\.dismiss) private var dismiss
    let report: AgentStopReport
    let didSave: @MainActor () async -> Void

    @State private var token = ""
    @State private var workflow = ""
    @State private var job = ""
    @State private var step = ""
    @State private var retryStartupFailures = false
    @State private var context = "4096"
    @State private var generation = "1024"
    @State private var saving = false
    @State private var failed = false

    private var settings: AgentExecutionSettings {
        AgentExecutionSettings(workflow: Int(workflow) ?? 0, job: job, step: step,
                               contextLimit: Int(context) ?? 0, maximumNewTokens: Int(generation) ?? 0,
                               retryStartupFailures: retryStartupFailures)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("GitHub") {
                    if let repository = report.autonomy?.target.repository {
                        LabeledContent("リポジトリ", value: repository)
                    }
                    SecureField("トークンを保存・更新", text: $token)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Text("トークンはKeychainに保存します。空欄なら既存の接続を使います。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("Actionsの必須チェック") {
                    TextField("ワークフローID", text: $workflow).keyboardType(.numberPad)
                    TextField("ジョブ名", text: $job)
                    TextField("ステップ名", text: $step)
                    Toggle("Runner起動失敗の再試行を許可", isOn: $retryStartupFailures)
                    Text("すべての許可済み要件を検証できる既存のpushチェックを指定してください。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("固定モデルのトークン上限") {
                    TextField("コンテキスト", text: $context).keyboardType(.numberPad)
                    TextField("生成", text: $generation).keyboardType(.numberPad)
                }
                Section {
                    Button("接続と実行設定を保存") { save() }
                        .disabled(!settings.isValid || saving)
                    if failed { Text("保存できませんでした。トークンとタスク状態を確認してください。") }
                }
            }
            .navigationTitle("接続と実行設定")
            .toolbar { Button("閉じる") { dismiss() }.disabled(saving) }
            .interactiveDismissDisabled(saving)
            .onAppear {
                guard let saved = report.executionSettings else { return }
                workflow = String(saved.workflow)
                job = saved.job
                step = saved.step
                retryStartupFailures = saved.retryStartupFailures == true
                context = String(saved.contextLimit)
                generation = String(saved.maximumNewTokens)
            }
        }
    }

    @MainActor private func save() {
        guard !saving, let authorization = report.autonomy, settings.isValid else { return }
        saving = true
        failed = false
        let configuration = settings
        let secret = token
        token = ""
        Task {
            defer { saving = false }
            do {
                let credentials = AgentGitCredentials()
                let repository = authorization.target.repository
                if !secret.isEmpty {
                    try await credentials.save(token: secret, repository: repository)
                } else if try await credentials.load(repository: repository) == nil {
                    throw AgentStateError.missingEvidence
                }
                try await AgentCoordinator.application.configureTaskExecution(taskID: report.taskID, settings: configuration)
                await didSave()
                dismiss()
            } catch {
                failed = true
            }
        }
    }
}
