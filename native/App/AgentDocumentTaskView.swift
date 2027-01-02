import SwiftUI

struct AgentDocumentTaskView: View {
    @Environment(\.dismiss) private var dismiss
    let attachment: NativeConversationLibrary.Attachment
    let source: AgentInstruction.Source?
    @State private var requirements: [AgentInstruction.Requirement] = []
    @State private var page = 1
    @State private var first = 1
    @State private var last = 1
    @State private var description = ""
    @State private var verification = ""
    @State private var sourcePaths = ""
    @State private var mandatory = true
    @State private var repair = 3
    @State private var alternative = 2
    @State private var retry = 2
    @State private var reviewed = false
    @State private var reviewTask: Task<Void, Never>?
    @State private var saving = false
    @State private var error: String?

    private var unreadable: [Int] {
        attachment.pages.filter { $0.extractionIssue != nil }.map(\.number)
    }

    private var lines: [String] {
        attachment.pages.first { $0.number == page }?.text?.components(separatedBy: "\n") ?? []
    }

    private var original: String? {
        guard first > 0, last >= first, last <= lines.count else { return nil }
        return lines[(first - 1)..<last].joined(separator: "\n")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section(attachment.name) {
                    if let project = source?.project {
                        LabeledContent("プロジェクトの対象", value: project.repository + " / " + project.branch)
                    }
                    if !unreadable.isEmpty {
                        ForEach(attachment.pages.filter { $0.extractionIssue != nil }, id: \.number) { item in
                            let issue = item.extractionIssue == .damagedText
                                ? "抽出テキストに文字化けがあります"
                                : "抽出できるテキストがありません"
                            Text("ページ \(item.number)  \(issue)")
                        }
                    }
                    Button("ローカルモデルで抽出・Guardian照合") { reviewDocument() }
                        .disabled(!unreadable.isEmpty || !requirements.isEmpty)
                    Button("原文から要件候補を追加") { extractDrafts() }
                        .disabled(!unreadable.isEmpty || !requirements.isEmpty)
                    Picker("ページ", selection: $page) {
                        ForEach(attachment.pages, id: \.number) { page in Text(String(page.number)).tag(page.number) }
                    }
                    TextField("開始行", value: $first, format: .number)
                    TextField("終了行", value: $last, format: .number)
                    if let original { Text(original).textSelection(.enabled) }
                    TextField("要求内容", text: $description, axis: .vertical)
                    TextField("検証方法", text: $verification, axis: .vertical)
                    TextField("作業ファイルの相対パス（1行ずつ、任意）", text: $sourcePaths, axis: .vertical)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Toggle("必須", isOn: $mandatory)
                    Button("要求を追加") { addRequirement() }
                        .disabled(original == nil || description.isEmpty || verification.isEmpty)
                }
                Section("登録する要求") {
                    ForEach(requirements, id: \.id) { requirement in
                        DisclosureGroup("ページ \(requirement.page)・\(requirement.firstLine)〜\(requirement.lastLine)行") {
                            Text(requirement.description)
                            Text(requirement.original).font(.caption).textSelection(.enabled)
                        }
                    }
                    .onDelete {
                        requirements.remove(atOffsets: $0)
                        reviewed = false
                    }
                    Toggle("原文と候補の対応を確認した", isOn: $reviewed)
                        .disabled(requirements.isEmpty)
                }
                Section("試行上限") {
                    Stepper("同じ問題の修正 \(repair)", value: $repair, in: 1...10)
                    Stepper("別手法の修正 \(alternative)", value: $alternative, in: 1...10)
                    Stepper("一時的CI障害の再試行 \(retry)", value: $retry, in: 1...10)
                    LabeledContent("通常・最終監査", value: "5／10")
                }
                if let error { Text(error).foregroundStyle(.secondary) }
                Button("未承認タスクとして保存") { save() }
                    .disabled(saving || !reviewed || !unreadable.isEmpty || !requirements.contains(where: \.mandatory))
            }
            .disabled(reviewTask != nil)
            .navigationTitle("文書からタスクを準備")
            .toolbar {
                if reviewTask != nil {
                    Button("照合を停止") { reviewTask?.cancel() }
                } else {
                    Button("閉じる") { dismiss() }.disabled(saving)
                }
            }
            .interactiveDismissDisabled(saving || reviewTask != nil)
        }
    }

    private func reviewDocument() {
        guard reviewTask == nil else { return }
        reviewed = false
        error = nil
        reviewTask = Task { @MainActor in
            defer { reviewTask = nil }
            do {
                let candidates = try await AgentDocumentReview.drafts(pages: attachment.pages)
                try Task.checkCancellation()
                requirements = candidates
            } catch is CancellationError {
                error = "文書の照合を中断しました。"
            } catch {
                self.error = "抽出結果を原文と照合できませんでした。候補は反映していません。 " + error.localizedDescription
            }
        }
    }

    private func extractDrafts() {
        do {
            requirements = try AgentInstruction.sourceDrafts(from: attachment.pages)
            reviewed = false
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func addRequirement() {
        guard let original, !original.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            error = "原文のある行を指定してください。"
            return
        }
        reviewed = false
        let paths = sourcePaths.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        guard paths.allSatisfy(AgentGitScope.validPath), Set(paths).count == paths.count else {
            error = "重複のないリポジトリ相対パスを指定してください。"
            return
        }
        requirements.append(.init(id: UUID().uuidString, page: page, firstLine: first, lastLine: last,
                                  original: original, description: description, mandatory: mandatory,
                                  constraints: [], dependencies: [], paths: paths, verification: verification))
        description = ""
        verification = ""
        sourcePaths = ""
        error = nil
    }

    private func save() {
        saving = true
        Task { @MainActor in
            defer { saving = false }
            do {
                let mandatory = Set(requirements.filter(\.mandatory).map(\.id))
                let instruction = AgentInstruction(id: UUID(), pages: attachment.pages, requirements: requirements, source: source)
                let limits: [AgentAttempt: Int] = [
                    .audit: 5, .finalAudit: 10, .repair: repair, .alternativeRepair: alternative, .transientCI: retry
                ]
                var task = try AgentTaskState(requirements: mandatory, limits: limits)
                try task.bindInstruction(instruction)
                try await AgentTaskStore.application.create(task)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
