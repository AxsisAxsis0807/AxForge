import SwiftUI

struct AgentExecutionSettingsView: View {
    @Environment(\.dismiss) private var dismiss
    let report: AgentStopReport
    let didSave: @MainActor () async -> Void

    @State private var token = ""
    @State private var workflow = ""
    @State private var reproductionWorkflow = ""
    @State private var ipaWorkflow = ""
    @State private var checks: [String: AgentCheckBinding] = [:]
    @State private var retryStartupFailures = false
    @State private var allowDispatch = false
    @State private var dispatchPath = ""
    @State private var context = "4096"
    @State private var generation = "1024"
    @State private var roleTimeout = ""
    @State private var saving = false
    @State private var failed = false

    private var settings: AgentExecutionSettings {
        let workflowID = Int(workflow) ?? 0
        let policy = allowDispatch ? AgentActionsDispatchPolicy(workflow: workflowID, path: dispatchPath,
            workflowSHA256: AgentActionsDispatchPolicy.guardedWorkflowSHA256) : nil
        return AgentExecutionSettings(workflow: workflowID, job: "", step: "",
                               contextLimit: Int(context) ?? 0, maximumNewTokens: Int(generation) ?? 0,
                               retryStartupFailures: retryStartupFailures, checksByRequirement: checks, dispatchPolicy: policy,
                               reproductionWorkflow: reproductionWorkflow.isEmpty ? nil : (Int(reproductionWorkflow) ?? 0),
                               roleTimeoutSeconds: roleTimeout.isEmpty ? nil : (Int(roleTimeout) ?? 0),
                               ipaWorkflow: ipaWorkflow.isEmpty ? nil : (Int(ipaWorkflow) ?? 0))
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
                    Toggle("Runner起動失敗の再試行を許可", isOn: $retryStartupFailures)
                    Toggle("保護済みdispatchワークフローを許可", isOn: $allowDispatch)
                    if allowDispatch {
                        TextField(".github/workflows/ファイル名", text: $dispatchPath)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Text("既定ブランチと作業ブランチの両方に、AxForgeのSHAガード付き定義が必要です。ワークフローは信頼する管理者だけが変更できるよう保護してください。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Text("要件ごとに実際に検証する既存のpushチェックを指定してください。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("隔離再現の参考証跡") {
                    TextField("手動実行する補助ワークフローID", text: $reproductionWorkflow).keyboardType(.numberPad)
                    Text("必須チェックとは別に、保護済みの隔離再現ワークフローを指定できます。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("実機検証用 IPA") {
                    TextField("IPA ワークフロー ID（任意）", text: $ipaWorkflow).keyboardType(.numberPad)
                    Text("完了したタスクの SHA に対応する既存の push ビルドを照合します。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(requirementIDs.sorted(), id: \.self) { id in
                    Section(id) {
                        TextField("ジョブ名", text: binding(id, field: \.job))
                        TextField("ステップ名", text: binding(id, field: \.step))
                    }
                }
                Section("固定モデルの実行上限") {
                    TextField("コンテキスト", text: $context).keyboardType(.numberPad)
                    TextField("生成", text: $generation).keyboardType(.numberPad)
                    TextField("ロール生成の制限時間（秒、任意）", text: $roleTimeout).keyboardType(.numberPad)
                }
                Section {
                    Button("接続と実行設定を保存") { save() }
                        .disabled(settings.resolveChecks(for: requirementIDs) == nil || saving)
                    if failed { Text("保存できませんでした。トークンとタスク状態を確認してください。") }
                }
            }
            .navigationTitle("接続と実行設定")
            .toolbar { Button("閉じる") { dismiss() }.disabled(saving) }
            .interactiveDismissDisabled(saving)
            .onAppear {
                guard let saved = report.executionSettings else { return }
                workflow = String(saved.workflow)
                reproductionWorkflow = saved.reproductionWorkflow.map { String($0) } ?? ""
                ipaWorkflow = saved.ipaWorkflow.map { String($0) } ?? ""
                checks = saved.resolveChecks(for: requirementIDs) ?? [:]
                retryStartupFailures = saved.retryStartupFailures == true
                allowDispatch = saved.dispatchPolicy != nil
                dispatchPath = saved.dispatchPolicy?.path ?? ""
                context = String(saved.contextLimit)
                generation = String(saved.maximumNewTokens)
                roleTimeout = saved.roleTimeoutSeconds.map { String($0) } ?? ""
            }
        }
    }

    private var requirementIDs: Set<String> { report.autonomy?.requirements ?? [] }

    private func binding(_ id: String, field: WritableKeyPath<AgentCheckBinding, String>) -> Binding<String> {
        Binding(get: { (checks[id] ?? AgentCheckBinding())[keyPath: field] },
                set: { value in
                    var check = checks[id] ?? AgentCheckBinding()
                    check[keyPath: field] = value
                    checks[id] = check
                })
    }

    @MainActor private func save() {
        guard !saving, let authorization = report.autonomy, settings.resolveChecks(for: requirementIDs) != nil else { return }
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
