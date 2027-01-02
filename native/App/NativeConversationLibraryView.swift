import PDFKit
import SwiftUI
import UniformTypeIdentifiers

struct NativeConversationLibraryView: View {
    let openSettings: () -> Void
    @State private var library: NativeConversationLibrary?
    @State private var folder: UUID?
    @State private var conversation: UUID?
    @State private var folderName = ""
    @State private var projectRepository = ""
    @State private var projectBranch = ""
    @State private var message = ""
    @State private var transient = ""
    @State private var error = ""
    @State private var importing = false
    @State private var showingTasks = false
    private struct TaskDraft: Identifiable {
        let attachment: NativeConversationLibrary.Attachment
        let source: AgentInstruction.Source
        var id: UUID { attachment.id }
    }

    @State private var taskDraft: TaskDraft?
    @State private var generation: Task<Void, Never>?

    init(openSettings: @escaping () -> Void) {
        self.openSettings = openSettings
    }

    private var file: URL {
        URL.applicationSupportDirectory.appendingPathComponent("AxForgeConversations/library.json")
    }

    private var selected: NativeConversationLibrary.Conversation? {
        library?.conversations.first { $0.id == conversation }
    }

    var body: some View {
        NavigationStack {
            Group {
                if let selected {
                    conversationView(selected)
                } else if let library {
                    libraryView(library)
                } else {
                    ContentUnavailableView("会話ライブラリを開けません", systemImage: "folder")
                }
            }
            .navigationTitle(selected?.title ?? library?.folders.first { $0.id == folder }?.name ?? "会話")
            .toolbar {
                if selected != nil || folder != nil {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("会話一覧", systemImage: "sidebar.left") {
                            if selected != nil { conversation = nil }
                            else if let folder { self.folder = library?.folders.first { $0.id == folder }?.parent }
                        }
                        .disabled(generation != nil)
                    }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button("タスク", systemImage: "list.bullet.rectangle") { showingTasks = true }
                    Button("設定", systemImage: "gearshape", action: openSettings)
                }
            }
            .safeAreaInset(edge: .top) {
                if !error.isEmpty { Text(error).font(.footnote).padding(8).background(.regularMaterial) }
            }
            .task {
                do { library = try NativeConversationLibrary.load(from: file) }
                catch { self.error = error.localizedDescription }
            }
            .sheet(isPresented: $showingTasks) { AgentTaskBrowser(conversationID: conversation) }
            .sheet(item: $taskDraft) { AgentDocumentTaskView(attachment: $0.attachment, source: $0.source) }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.pdf, .plainText]) { result in
                importFile(result)
            }
        }
        .interactiveDismissDisabled(generation != nil)
    }

    private func libraryView(_ library: NativeConversationLibrary) -> some View {
        List {
            Section("フォルダ") {
                ForEach(library.folders.filter { $0.parent == folder }) { child in
                    Button(child.name, systemImage: "folder") { folder = child.id }
                        .swipeActions {
                            Button("空のフォルダを削除", role: .destructive) {
                                update { try $0.removeEmptyFolder(child.id) }
                            }
                        }
                }
                TextField("フォルダ名", text: $folderName)
                Button("フォルダを追加") {
                    if update({ try $0.addFolder(name: folderName, parent: folder) }) { folderName = "" }
                }
                .disabled(folderName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                if let folder {
                    Menu("フォルダを移動") {
                        Button("ルート") { moveFolder(folder, to: nil) }
                        ForEach(library.folders.filter { $0.id != folder }) { parent in
                            Button(folderPath(parent.id)) { moveFolder(folder, to: parent.id) }
                        }
                    }
                    Button("フォルダ名を変更") {
                        update {
                            guard let index = $0.folders.firstIndex(where: { $0.id == folder }) else { return }
                            $0.folders[index].name = folderName.trimmingCharacters(in: .whitespacesAndNewlines)
                        }
                    }
                    .disabled(folderName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            if let folder, let root = library.folders.first(where: { $0.id == folder && $0.parent == nil }) {
                Section("プロジェクトの作業対象") {
                    if let project = root.project {
                        LabeledContent("リポジトリ", value: project.repository)
                        LabeledContent("ブランチ", value: project.branch)
                    }
                    TextField("owner/repository", text: $projectRepository)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("作業ブランチ", text: $projectBranch)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("新規タスクの対象を保存") { bindProject(root.id) }
                }
            }
            Section("会話") {
                Button("新規会話", systemImage: "square.and.pencil") {
                    let id = UUID()
                    if update({ $0.conversations.append(.init(id: id, folder: folder, title: "新規会話")) }) {
                        conversation = id
                    }
                }
                ForEach(library.conversations.filter { $0.folder == folder }) { item in
                    Button(item.title) { conversation = item.id }
                }
            }
        }
    }

    private func conversationView(_ selected: NativeConversationLibrary.Conversation) -> some View {
        List {
            ForEach(selected.entries) { entry in
                VStack(alignment: .leading, spacing: 4) {
                    Text(entry.assistant ? "AxForge" : "ユーザー").font(.caption).foregroundStyle(.secondary)
                    messageText(entry.text).textSelection(.enabled)
                    if entry.incomplete { Text("中断または未完了").font(.caption) }
                    if entry.incomplete, entry.pendingRequest != nil, entry.id == selected.entries.last?.id {
                        Button("この応答を再開") { resume(entry, conversationID: selected.id) }
                            .disabled(generation != nil)
                    }
                }
            }
            if !transient.isEmpty { Text(transient).textSelection(.enabled) }
            ForEach(selected.attachments) { attachment in
                DisclosureGroup(attachment.name) {
                    Button("文書からタスクを準備") {
                        var ancestors: [UUID] = []
                        var node = selected.folder
                        while let id = node, let folder = library?.folders.first(where: { $0.id == id }) {
                            ancestors.append(id)
                            node = folder.parent
                        }
                        let project = library?.folders.first { $0.id == ancestors.last }?.project
                        taskDraft = TaskDraft(attachment: attachment, source: .init(documentID: attachment.id,
                            conversationID: selected.id, folderPath: Array(ancestors.reversed()), project: project))
                    }
                        .disabled(generation != nil)
                    Button("添付から外す") {
                        update {
                            guard let index = $0.conversations.firstIndex(where: { $0.id == selected.id }) else { return }
                            $0.conversations[index].attachments.removeAll { $0.id == attachment.id }
                        }
                    }.disabled(generation != nil)
                    ForEach(attachment.pages, id: \.number) { page in
                        DisclosureGroup("ページ \(page.number)") {
                            if let text = page.text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                Text(text).textSelection(.enabled)
                            } else {
                                Text("テキストを抽出できませんでした。")
                            }
                        }
                    }
                }
            }
            TextField("メッセージ", text: $message, axis: .vertical).lineLimit(2...8)
            if let generation {
                Button("停止") { generation.cancel() }
            } else {
                Button("送信") { send(selected) }
                    .disabled(!transient.isEmpty || message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button("関連するタスク", systemImage: "list.bullet.rectangle") { showingTasks = true }
                Button("PDFまたはテキストを添付", systemImage: "paperclip") { importing = true }
                Menu("会話を移動") {
                    Button("ルート") { move(selected.id, to: nil) }
                    ForEach(library?.folders ?? []) { target in
                        Button(folderPath(target.id)) { move(selected.id, to: target.id) }
                    }
                }
            }
        }
    }

    private enum MessageBlock {
        case text(String), heading(String, Int), code(String)
    }

    private func messageBlocks(_ source: String) -> [MessageBlock] {
        var blocks: [MessageBlock] = []
        var lines: [String] = []
        var code = false
        func flush() {
            guard !lines.isEmpty else { return }
            let content = lines.joined(separator: "\n")
            blocks.append(code ? .code(content) : .text(content))
            lines.removeAll(keepingCapacity: true)
        }
        let normalized = source.replacingOccurrences(of: "\r\n", with: "\n")
        for line in normalized.components(separatedBy: .newlines) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if (!code && trimmed.hasPrefix("```")) || (code && trimmed == "```") {
                flush()
                code.toggle()
                continue
            }
            let level = line.prefix(while: { $0 == "#" }).count
            if !code, (1...6).contains(level), line.dropFirst(level).first == " " {
                flush()
                blocks.append(.heading(String(line.dropFirst(level + 1)), level))
            } else {
                lines.append(line)
            }
        }
        flush()
        return blocks
    }

    private func messageText(_ source: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(messageBlocks(source).enumerated()), id: \.offset) { _, block in
                switch block {
                case .text(let text):
                    inlineMarkdown(text)
                case .heading(let text, let level):
                    inlineMarkdown(text).font(level == 1 ? .title2 : .headline)
                case .code(let code):
                    ScrollView(.horizontal) {
                        Text(verbatim: code).font(.body.monospaced()).padding(8)
                    }
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
                }
            }
        }
    }

    private func inlineMarkdown(_ source: String) -> Text {
        guard let markdown = try? AttributedString(markdown: source,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else { return Text(source) }
        return Text(markdown)
    }

    @discardableResult
    private func update(_ edit: (inout NativeConversationLibrary) throws -> Void) -> Bool {
        guard var next = library else { return false }
        do {
            try edit(&next)
            try next.save(to: file)
            library = next
            error = ""
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    private func folderPath(_ id: UUID) -> String {
        var names: [String] = []
        var current: UUID? = id
        while let candidate = current, let item = library?.folders.first(where: { $0.id == candidate }) {
            names.append(item.name)
            current = item.parent
        }
        return names.reversed().joined(separator: " / ")
    }

    private func move(_ id: UUID, to folder: UUID?) {
        update {
            if let index = $0.conversations.firstIndex(where: { $0.id == id }) {
                $0.conversations[index].folder = folder
            }
        }
    }

    private func bindProject(_ id: UUID) {
        let repository = projectRepository.trimmingCharacters(in: .whitespacesAndNewlines)
        let branch = projectBranch.trimmingCharacters(in: .whitespacesAndNewlines)
        let components = repository.split(separator: "/", omittingEmptySubsequences: false)
        guard components.count == 2, components.allSatisfy({ !$0.isEmpty }),
              !branch.isEmpty else {
            error = "owner/repository と作業ブランチを入力してください。"
            return
        }
        if update({ state in
            guard let index = state.folders.firstIndex(where: { $0.id == id && $0.parent == nil }) else {
                throw NativeConversationLibrary.Failure.missingFolder
            }
            state.folders[index].project = .init(id: id, repository: repository, branch: branch)
        }) {
            projectRepository = ""
            projectBranch = ""
        }
    }

    private func moveFolder(_ id: UUID, to parent: UUID?) {
        update {
            if let index = $0.folders.firstIndex(where: { $0.id == id }) {
                $0.folders[index].parent = parent
            }
        }
    }

    private func importFile(_ result: Result<URL, Error>) {
        guard let id = conversation else { return }
        Task { @MainActor in
            do {
                let url = try result.get()
                let attachment = try await Task.detached(priority: .userInitiated) {
                    try Self.readAttachment(url)
                }.value
                update {
                    if let index = $0.conversations.firstIndex(where: { $0.id == id }) {
                        $0.conversations[index].attachments.append(attachment)
                    }
                }
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    nonisolated private static func readAttachment(_ url: URL) throws -> NativeConversationLibrary.Attachment {
        let granted = url.startAccessingSecurityScopedResource()
        defer { if granted { url.stopAccessingSecurityScopedResource() } }
        let limit = 8 * 1024 * 1024
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var data = Data()
        while data.count <= limit {
            guard let chunk = try handle.read(upToCount: min(65536, limit + 1 - data.count)), !chunk.isEmpty else { break }
            data.append(chunk)
        }
        guard data.count <= limit else { throw InferenceFailure(detail: "添付文書は8 MiBまで読み込めます。") }
        let pages: [AgentInstruction.Page]
        if url.pathExtension.lowercased() == "pdf" {
            guard let pdf = PDFDocument(data: data), (1...1000).contains(pdf.pageCount), !pdf.isLocked else {
                throw InferenceFailure(detail: "PDFを開けませんでした。")
            }
            var extracted = [AgentInstruction.Page]()
            var remaining = limit
            for index in 0..<pdf.pageCount {
                let text = autoreleasepool { pdf.page(at: index)?.string }
                let bytes = text?.utf8.count ?? 0
                guard bytes <= remaining else { throw InferenceFailure(detail: "PDFの抽出テキストが8 MiBを超えています。") }
                remaining -= bytes
                extracted.append(.init(number: index + 1, text: text))
            }
            pages = extracted
        } else {
            guard let text = String(data: data, encoding: .utf8) else {
                throw InferenceFailure(detail: "UTF-8テキストを読み込めませんでした。")
            }
            pages = [.init(number: 1, text: text)]
        }
        return NativeConversationLibrary.Attachment(id: UUID(), name: url.lastPathComponent, pages: pages)
    }

    private func send(_ selected: NativeConversationLibrary.Conversation) {
        let text = message
        let user = NativeConversationLibrary.Entry(id: UUID(), assistant: false, text: text, incomplete: false)
        let pages = selected.attachments.flatMap(\.pages)
        guard pages.allSatisfy({ $0.extractionIssue == nil }) else {
            error = "読み取れない添付ページがあります。"
            return
        }
        let documents = selected.attachments.flatMap { attachment in
            attachment.pages.map { "添付文書: \(attachment.name) / ページ \($0.number)\n\($0.text ?? "")" }
        }
        let history = (selected.entries + [user]).filter { !$0.incomplete }.map {
            ModelMessage(role: $0.assistant ? .assistant : .user, content: $0.text)
        }
        var messages = history
        if !documents.isEmpty {
            messages[messages.count - 1] = ModelMessage(role: .user,
                content: documents.joined(separator: "\n\n") + "\n\n" + text)
        }
        let request = GenerationRequest(id: UUID(), messages: messages, maxNewTokens: 128, contextLimit: 4096)
        let encoded: Data
        do { encoded = try JSONEncoder().encode(request) }
        catch { self.error = error.localizedDescription; return }
        let assistant = NativeConversationLibrary.Entry(id: request.id, assistant: true, text: "",
                                                        incomplete: true, pendingRequest: encoded)
        guard update({
            guard let index = $0.conversations.firstIndex(where: { $0.id == selected.id }) else { return }
            if $0.conversations[index].entries.isEmpty { $0.conversations[index].title = String(text.prefix(40)) }
            $0.conversations[index].entries.append(contentsOf: [user, assistant])
        }) else { return }
        message = ""
        runResponse(request, conversationID: selected.id, prefix: "")
    }

    private func resume(_ entry: NativeConversationLibrary.Entry, conversationID: UUID) {
        guard generation == nil, let bytes = entry.pendingRequest else { return }
        do {
            let request = try JSONDecoder().decode(GenerationRequest.self, from: bytes)
            guard request.id == entry.id else { throw NativeConversationLibrary.Failure.invalidLibrary }
            runResponse(request, conversationID: conversationID, prefix: entry.text)
        } catch { self.error = error.localizedDescription }
    }

    private func runResponse(_ request: GenerationRequest, conversationID: UUID, prefix: String) {
        guard generation == nil else { return }
        transient = ""
        generation = Task { @MainActor in
            defer { generation = nil }
            var finished = false
            var failure: String?
            var saved = prefix
            var replayed = Data()
            var checkpointTime = ProcessInfo.processInfo.systemUptime
            do {
                let inference = NativeInference.shared
                if case .ready = await inference.status {} else { try await inference.load() }
                try Task.checkCancellation()
                let stream = await inference.generate(request, persistsCheckpoint: false)
                for try await event in stream {
                    switch event {
                    case .textDelta(let text):
                        if replayed.count < prefix.utf8.count {
                            replayed.append(contentsOf: text.utf8)
                            let expected = Data(prefix.utf8)
                            let compared = min(replayed.count, expected.count)
                            guard replayed.prefix(compared) == expected.prefix(compared) else {
                                throw InferenceFailure(detail: "保存済みの応答と再生結果が一致しません。")
                            }
                            if replayed.count > expected.count {
                                transient += String(decoding: replayed.dropFirst(expected.count), as: UTF8.self)
                            }
                        } else {
                            transient += text
                        }
                        let now = ProcessInfo.processInfo.systemUptime
                        if now - checkpointTime >= 1 {
                            let draft = saved + transient
                            guard saveResponse(draft, conversationID: conversationID, entryID: request.id, finished: false)
                            else { throw InferenceFailure(detail: error) }
                            saved = draft
                            transient = ""
                            checkpointTime = now
                        }
                    case .finished(.limit), .finished(.eos):
                        guard replayed.count >= prefix.utf8.count else {
                            throw InferenceFailure(detail: "保存済みの応答まで再生できませんでした。")
                        }
                        finished = true
                    case .finished(.failed(let detail)): failure = detail
                    default: break
                    }
                }
            } catch is CancellationError {
            } catch { failure = error.localizedDescription }
            if saveResponse(saved + transient, conversationID: conversationID, entryID: request.id, finished: finished) {
                transient = ""
            }
            if let failure { error = failure }
        }
    }

    private func saveResponse(_ text: String, conversationID: UUID, entryID: UUID, finished: Bool) -> Bool {
        update {
            guard let index = $0.conversations.firstIndex(where: { $0.id == conversationID }),
                  let entry = $0.conversations[index].entries.firstIndex(where: { $0.id == entryID }) else {
                throw NativeConversationLibrary.Failure.invalidLibrary
            }
            $0.conversations[index].entries[entry].text = text
            $0.conversations[index].entries[entry].incomplete = !finished
            if finished { $0.conversations[index].entries[entry].pendingRequest = nil }
        }
    }
}
