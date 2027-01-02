@main
struct DocumentSourceGap {
    static func main() throws {
        do {
            _ = try AgentInstruction.sourceDrafts(from: [
                .init(number: 1, text: "Preserve the source"), .init(number: 2, text: nil)
            ])
            fatalError("Accepted an incomplete document")
        } catch AgentInstruction.ValidationError.unreadablePages(let pages) {
            precondition(pages == [2])
        }
        print("document-source-gap-rejected")
    }
}
