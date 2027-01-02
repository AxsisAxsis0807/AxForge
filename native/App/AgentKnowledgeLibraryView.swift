import Foundation
import SwiftUI
import UniformTypeIdentifiers

struct AgentKnowledgeLibraryView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var entries: [AgentKnowledgeEntry] = []
    @State private var message: String?
    @State private var importing = false
    @State private var exporting = false
    @State private var saving = false
    @State private var query = ""
    @State private var project: String?
    @State private var verification = Verification.all
    @State private var document: AgentKnowledgeDocument?
    @State private var disableID: String?
    @State private var confirmDisable = false

    private enum Verification: String, CaseIterable {
        case all = "すべて", verified = "検証済み", pending = "未検証", inactive = "無効"

        func includes(_ entry: AgentKnowledgeEntry) -> Bool {
            switch self {
            case .all: return true
            case .verified: return entry.verified && entry.metadata?.active != false
            case .pending: return !entry.verified && entry.metadata?.active != false
            case .inactive: return entry.metadata?.active == false
            }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Button("JSONアーカイブを取り込む") { importing = true }
                    Button("JSONアーカイブを書き出す") { prepareExport() }
                }
                .disabled(saving)
                Section("絞り込み") {
                    Picker("検証状態", selection: $verification) {
                        ForEach(Verification.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    Picker("プロジェクト", selection: $project) {
                        Text("すべて").tag(nil as String?)
                        ForEach(projects, id: \.self) { Text($0).tag(Optional($0)) }
                    }
                }
                if let message { Text(message).foregroundStyle(.secondary) }
                ForEach(visibleEntries, id: \.id) { item in
                    DisclosureGroup {
                        Text(item.text).textSelection(.enabled)
                        Text(item.revision).font(.caption.monospaced()).textSelection(.enabled)
                        LabeledContent("出典", value: item.source).textSelection(.enabled)
                        if let metadata = item.metadata {
                            if let project = metadata.project {
                                LabeledContent("プロジェクト", value: project)
                            }
                            if let requirementIDs = metadata.requirementIDs, !requirementIDs.isEmpty {
                                LabeledContent("要件ID", value: requirementIDs.joined(separator: ", "))
                            }
                            if let commit = metadata.verifiedCommit {
                                LabeledContent("修正コミット", value: commit).textSelection(.enabled)
                            }
                            ForEach(Array(metadata.evidence.enumerated()), id: \.offset) { _, reference in
                                Text(reference).font(.caption).textSelection(.enabled)
                            }
                        }
                        if item.metadata?.active != false {
                            Button("無効にする") {
                                disableID = item.id
                                confirmDisable = true
                            }
                            .disabled(saving)
                        } else {
                            Button("有効にする") { updateEntry(id: item.id, active: true) }
                                .disabled(saving)
                        }
                    } label: {
                        VStack(alignment: .leading) {
                            Text(item.metadata?.title ?? item.id)
                            Text(item.namespace + " · " + status(item))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .navigationTitle("ローカル知識")
            .searchable(text: $query, prompt: "本文、要件ID、プロジェクト、ファイル")
            .toolbar { Button("閉じる") { dismiss() } }
            .task { await reload() }
            .refreshable { await reload() }
            .confirmationDialog("この知識を検索から外しますか？", isPresented: $confirmDisable,
                                titleVisibility: .visible) {
                Button("無効にする") { disableEntry() }
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [.json]) { result in
                loadArchive(result)
            }
            .fileExporter(isPresented: $exporting, document: document, contentType: .json,
                          defaultFilename: "AxForge-Knowledge") { result in
                if case .failure = result { message = "書き出しに失敗しました。" }
                document = nil
            }
        }
    }

    private var visibleEntries: [AgentKnowledgeEntry] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return entries.filter { item in
            guard verification.includes(item), project == nil || item.metadata?.project == project else { return false }
            guard !term.isEmpty else { return true }
            guard item.metadata?.active != false || verification == .inactive else { return false }
            let metadata = item.metadata
            let fields = [item.id, item.namespace, item.text, metadata?.title, metadata?.project].compactMap { $0 }
            let labels = (metadata?.requirementIDs ?? []) + (metadata?.files ?? []) +
                (metadata?.tags ?? []) + (metadata?.technologies ?? [])
            return (fields + labels).contains { $0.localizedStandardContains(term) }
        }
    }

    private var projects: [String] {
        Set(entries.compactMap { $0.metadata?.project }).sorted()
    }

    private func status(_ entry: AgentKnowledgeEntry) -> String {
        if entry.metadata?.active == false { return "無効" }
        return entry.verified ? "検証済み" : "未検証"
    }

    @MainActor private func reload() async {
        do {
            entries = try await AgentKnowledgeStore.application.load()
        } catch {
            message = "知識を読み込めませんでした。既存のファイルは保存されています。"
        }
    }

    @MainActor private func prepareExport() {
        Task {
            do {
                document = AgentKnowledgeDocument(data: try await AgentKnowledgeStore.application.exportArchive())
                exporting = true
            } catch {
                message = "アーカイブを準備できませんでした。"
            }
        }
    }

    @MainActor private func loadArchive(_ result: Result<URL, Error>) {
        guard case .success(let url) = result, !saving else { return }
        saving = true
        message = nil
        Task {
            defer { saving = false }
            do {
                let data = try await Self.readArchive(url)
                try await AgentKnowledgeStore.application.importArchive(data)
                message = "未検証の知識として取り込みました。"
                await reload()
            } catch {
                message = "取り込めませんでした。既存の知識は保持されています。"
            }
        }
    }

    private nonisolated static func readArchive(_ url: URL) async throws -> Data {
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let limit = 2_000_000
        var data = Data()
        while let chunk = try file.read(upToCount: min(65_536, limit + 1 - data.count)), !chunk.isEmpty {
            try Task.checkCancellation()
            guard chunk.count <= limit - data.count else { throw AgentKnowledgeError.budgetExceeded }
            data.append(chunk)
        }
        return data
    }

    @MainActor private func disableEntry() {
        guard let id = disableID else { return }
        disableID = nil
        updateEntry(id: id, active: false)
    }

    @MainActor private func updateEntry(id: String, active: Bool) {
        guard !saving else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await AgentKnowledgeStore.application.setActive(active, id: id)
                message = nil
                await reload()
            } catch {
                message = "知識の状態を保存できませんでした。"
            }
        }
    }
}

private struct AgentKnowledgeDocument: FileDocument {
    static let readableContentTypes: [UTType] = [.json]
    let data: Data

    init(data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw AgentKnowledgeError.invalidEntry }
        self.data = data
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
