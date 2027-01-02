import Foundation

@main
struct ConversationHostCheck {
    static func main() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let file = dir.appendingPathComponent("library.json")
        defer { try? FileManager.default.removeItem(at: dir) }
        var state = try NativeConversationLibrary.load(from: file)
        try state.addFolder(name: "Project", parent: nil)
        let project = state.folders[0].id
        state.folders[0].project = .init(id: project, repository: "example/work", branch: "feature/work")
        try state.addFolder(name: "Subfolder", parent: project)
        let subfolder = state.folders[1].id
        state.conversations.append(.init(id: UUID(), folder: subfolder, title: "Example", attachments: [
            .init(id: UUID(), name: "example.pdf", pages: [.init(number: 1, text: nil), .init(number: 2, text: "text")])
        ]))
        try state.save(to: file)
        do {
            try state.removeEmptyFolder(subfolder)
            fatalError("Deleted nonempty folder")
        } catch NativeConversationLibrary.Failure.nonemptyFolder {}
        state.folders[0].parent = subfolder
        do {
            try state.save(to: file)
            fatalError("Accepted folder cycle")
        } catch NativeConversationLibrary.Failure.invalidLibrary {}
        let restored = try NativeConversationLibrary.load(from: file)
        precondition(restored.folders[0].parent == nil)
        precondition(restored.folders[0].project?.repository == "example/work")
        precondition(restored.conversations[0].folder == subfolder)
        precondition(restored.conversations[0].attachments[0].pages[0].text == nil)
        let pages: [AgentInstruction.Page] = [
            .init(number: 1, text: "First\nSecond\n\nThird"),
            .init(number: 2, text: "日本語の仕様")
        ]
        let drafts = try AgentInstruction.sourceDrafts(from: pages)
        precondition(drafts.map(\.id) == ["P1-L1", "P1-L4", "P2-L1"])
        precondition(drafts[0].firstLine == 1 && drafts[0].lastLine == 2)
        let source = AgentInstruction.Source(documentID: UUID(), conversationID: UUID(), folderPath: [project, subfolder])
        let instruction = AgentInstruction(id: UUID(), pages: pages, requirements: drafts, source: source)
        let roundTrip = try JSONDecoder().decode(AgentInstruction.self, from: JSONEncoder().encode(instruction))
        try roundTrip.validate(expectedMandatory: Set(drafts.map(\.id)))
        precondition(roundTrip.source?.folderPath == source.folderPath)
        do {
            _ = try AgentInstruction.sourceDrafts(from: restored.conversations[0].attachments[0].pages)
            fatalError("Accepted a document with an unreadable page")
        } catch AgentInstruction.ValidationError.unreadablePages(let pages) {
            precondition(pages == [1])
        }
        let corrupt = Data("corrupt archive".utf8)
        try corrupt.write(to: file)
        do {
            _ = try NativeConversationLibrary.load(from: file)
            fatalError("Treated corrupt archive as empty")
        } catch is DecodingError {}
        let preserved = try Data(contentsOf: file)
        precondition(preserved == corrupt)
        print("Conversation archive, hierarchy and corrupt-file preservation passed")
    }
}
