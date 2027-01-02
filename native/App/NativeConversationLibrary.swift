import Foundation

struct NativeConversationLibrary: Codable {
    struct Folder: Identifiable, Codable {
        let id: UUID
        var parent: UUID?
        var name: String
        var project: AgentInstruction.Project? = nil
    }

    struct Entry: Identifiable, Codable {
        let id: UUID
        let assistant: Bool
        var text: String
        var incomplete: Bool
        var pendingRequest: Data? = nil
    }

    struct Attachment: Identifiable, Codable, Sendable {
        let id: UUID
        let name: String
        let pages: [AgentInstruction.Page]
    }

    struct Conversation: Identifiable, Codable {
        let id: UUID
        var folder: UUID?
        var title: String
        var entries: [Entry] = []
        var attachments: [Attachment] = []
    }

    enum Failure: LocalizedError {
        case invalidLibrary, invalidName, missingFolder, nonemptyFolder

        var errorDescription: String? {
            switch self {
            case .invalidLibrary: return "会話ライブラリの参照関係が壊れています。"
            case .invalidName: return "名前を入力してください。"
            case .missingFolder: return "フォルダが見つかりません。"
            case .nonemptyFolder: return "先にフォルダの中身を移動してください。"
            }
        }
    }

    var folders: [Folder] = []
    var conversations: [Conversation] = []

    func validate() throws {
        let ids = Set(folders.map(\.id))
        guard ids.count == folders.count, Set(conversations.map(\.id)).count == conversations.count,
              conversations.allSatisfy({ $0.folder.map(ids.contains) ?? true }) else {
            throw Failure.invalidLibrary
        }
        let parents = Dictionary(uniqueKeysWithValues: folders.map { ($0.id, $0.parent) })
        for folder in folders {
            if let project = folder.project {
                guard folder.parent == nil, project.id == folder.id,
                      !project.repository.isEmpty, !project.branch.isEmpty else { throw Failure.invalidLibrary }
            }
            var current = folder.parent
            var visited: Set<UUID> = [folder.id]
            while let id = current {
                guard ids.contains(id), visited.insert(id).inserted else { throw Failure.invalidLibrary }
                current = parents[id] ?? nil
            }
        }
    }

    mutating func addFolder(name: String, parent: UUID?) throws {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw Failure.invalidName }
        guard parent == nil || folders.contains(where: { $0.id == parent }) else { throw Failure.missingFolder }
        folders.append(Folder(id: UUID(), parent: parent, name: name))
    }

    mutating func removeEmptyFolder(_ id: UUID) throws {
        guard !folders.contains(where: { $0.parent == id }), !conversations.contains(where: { $0.folder == id }) else {
            throw Failure.nonemptyFolder
        }
        folders.removeAll { $0.id == id }
    }

    static func load(from url: URL) throws -> Self {
        do {
            let state = try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
            try state.validate()
            return state
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return Self()
        }
    }

    func save(to url: URL) throws {
        try validate()
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        #if os(iOS)
        let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        #else
        let options: Data.WritingOptions = [.atomic]
        #endif
        try JSONEncoder().encode(self).write(to: url, options: options)
    }
}
