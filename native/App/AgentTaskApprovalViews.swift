import Foundation
import SwiftUI

struct AgentInitialAuthorizationView: View {
    @Environment(\.dismiss) private var dismiss
    let taskID: UUID
    let requirements: Set<String>
    let didSave: @MainActor () async -> Void

    @State private var repository = ""
    @State private var branch = ""
    @State private var directories = ""
    @State private var paths = ""
    @State private var roleBudget = ""
    @State private var saving = false
    @State private var confirmation = false
    @State private var saveFailed = false

    private var authorization: AgentAutonomyAuthorization {
        AgentAutonomyAuthorization(target: AgentFindingTarget(repository: repository, branch: branch),
                                   directories: entries(directories), filePaths: entries(paths),
                                   requirements: requirements)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("GitHub") {
                    TextField("所有者/リポジトリ", text: $repository)
                    TextField("作業ブランチ", text: $branch)
                }
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()

                Section {
                    TextField("ディレクトリ", text: $directories, axis: .vertical)
                    Text("指示書に作業ファイルがない場合は、対象ファイルを個別に指定してください。")
                        .font(.caption).foregroundStyle(.secondary)
                    TextField("個別ファイル", text: $paths, axis: .vertical)
                } header: {
                    Text("変更を許可する範囲")
                } footer: {
                    Text("リポジトリ内の相対パスを1行ずつ入力。ディレクトリは配下のファイルを含みます。")
                }
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()

                Section("ロール実行の上限") {
                    TextField("回数を入力", text: $roleBudget).keyboardType(.numberPad)
                }

                Section("必須要件") {
                    ForEach(requirements.sorted(), id: \.self) { Text($0) }
                }

                Section {
                    Button("この範囲で自律開発を許可") { confirmation = true }
                        .disabled(!authorization.isValid || (Int(roleBudget) ?? 0) <= 0 || saving)
                    if saveFailed { Text("許可を保存できませんでした。タスクの状態と入力を確認してください。") }
                }
            }
            .navigationTitle("初回の作業許可")
            .toolbar { Button("閉じる") { dismiss() }.disabled(saving) }
            .interactiveDismissDisabled(saving)
            .confirmationDialog("この作業範囲を許可しますか？", isPresented: $confirmation, titleVisibility: .visible) {
                Button("許可を保存") { save(authorization) }
            } message: {
                Text("保存した範囲内では、検証済みの計画と差分ごとの確認を求めずに処理できます。")
            }
        }
    }

    private func entries(_ input: String) -> Set<String> {
        Set(input.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
    }

    @MainActor private func save(_ authorization: AgentAutonomyAuthorization) {
        guard !saving, let limit = Int(roleBudget), limit > 0 else { return }
        saving = true
        saveFailed = false
        Task {
            defer { saving = false }
            do {
                try await AgentCoordinator.application.authorizeTaskAutonomy(taskID: taskID, userAuthorization: authorization, roleBudget: limit)
                await didSave()
                dismiss()
            } catch {
                saveFailed = true
            }
        }
    }
}

struct AgentSpecificationApprovalView: View {
    @Environment(\.dismiss) private var dismiss
    let review: AgentPatchReview
    let didSave: @MainActor () async -> Void
    @State private var confirmation = false
    @State private var saving = false
    @State private var saveFailed = false

    var body: some View {
        NavigationStack {
            Form {
                Section("対象") {
                    LabeledContent("リポジトリ", value: review.patch.repository)
                    LabeledContent("ブランチ", value: review.patch.branch)
                    LabeledContent("期待するHEAD", value: review.patch.expectedHEAD)
                    LabeledContent("差分のSHA-256", value: review.patch.changeIdentity)
                }
                Section("変更ファイル") {
                    ForEach(review.patch.diff ?? [], id: \.path) { file in
                        NavigationLink(file.path) { AgentReviewedFileView(file: file) }
                    }
                }
                Section {
                    Button("この差分の個別承認を記録", role: .destructive) { confirmation = true }
                        .disabled(saving)
                    if saveFailed { Text("承認できませんでした。差分またはタスクの状態が変更されていないか確認してください。") }
                }
            }
            .navigationTitle("仕様変更の個別承認")
            .toolbar { Button("閉じる") { dismiss() }.disabled(saving) }
            .interactiveDismissDisabled(saving)
            .confirmationDialog("この差分を一度だけ許可しますか？", isPresented: $confirmation, titleVisibility: .visible) {
                Button("個別承認を保存", role: .destructive) { save() }
            } message: {
                Text("承認は表示中の差分に限ります。保存後も、送信前にHEADと変更内容を再確認します。")
            }
        }
    }

    @MainActor private func save() {
        guard !saving else { return }
        saving = true
        saveFailed = false
        let approval = AgentSpecificationApproval(id: UUID(), patchID: review.patch.id,
                                                  changeIdentity: review.patch.changeIdentity)
        Task {
            defer { saving = false }
            do {
                try await AgentCoordinator.application.recordUserSpecificationApproval(taskID: review.patch.taskID,
                                                                                         approval: approval)
                await didSave()
                dismiss()
            } catch {
                saveFailed = true
            }
        }
    }
}

private struct AgentReviewedFileView: View {
    let file: AgentGitFileChange

    var body: some View {
        Form {
            Section("変更前") { source(file.before) }
            Section("変更後") { source(file.after) }
        }
        .navigationTitle(file.path)
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder private func source(_ bytes: Data?) -> some View {
        if let bytes, let text = String(data: bytes, encoding: .utf8) {
            ScrollView(.horizontal) {
                Text(text).font(.caption.monospaced()).textSelection(.enabled)
            }
        } else if bytes == nil {
            Text("ファイルなし").foregroundStyle(.secondary)
        } else {
            Text("表示できない形式です。").foregroundStyle(.secondary)
        }
    }
}
