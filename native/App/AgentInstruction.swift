import Foundation

struct AgentInstruction: Codable, Sendable {
    struct Page: Codable, Sendable {
        enum ExtractionIssue: Equatable {
            case missingText, damagedText
        }

        let number: Int
        // nil is a page that could not be extracted. Its original page number is retained.
        let text: String?

        var extractionIssue: ExtractionIssue? {
            guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return .missingText
            }
            if text.unicodeScalars.contains(where: {
                $0.value == 0xfffd || ($0.value < 32 && ![9, 10, 12, 13].contains($0.value))
            }) {
                return .damagedText
            }
            return nil
        }
    }

    struct Requirement: Codable, Sendable {
        let id: String
        let page: Int
        let firstLine: Int
        let lastLine: Int
        let original: String
        let description: String
        let mandatory: Bool
        let constraints: [String]
        let dependencies: [String]
        let paths: [String]
        let verification: String
    }

    struct Project: Codable, Sendable {
        let id: UUID
        let repository: String
        let branch: String
    }

    struct Source: Codable, Sendable {
        let documentID: UUID
        let conversationID: UUID
        let folderPath: [UUID]
        var project: Project? = nil
    }

    let id: UUID
    let pages: [Page]
    let requirements: [Requirement]
    var source: Source? = nil

    enum ValidationError: Error {
        case invalidPages, unreadablePages([Int]), invalidRequirement(String), cyclicDependencies
    }

    /// Draft requirements preserve every nonblank source line and never infer permissions.
    static func sourceDrafts(from pages: [Page]) throws -> [Requirement] {
        guard !pages.isEmpty, pages.map(\.number) == Array(1...pages.count) else {
            throw ValidationError.invalidPages
        }
        let unreadable = pages.filter { $0.extractionIssue != nil }.map(\.number)
        guard unreadable.isEmpty else { throw ValidationError.unreadablePages(unreadable) }
        var drafts: [Requirement] = []
        for page in pages {
            let lines = page.text?.components(separatedBy: "\n") ?? []
            let content = lines.indices.filter { !lines[$0].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            var next = 0
            while next < content.count {
                let start = content[next]
                var end = start
                next += 1
                while next < content.count && content[next] == end + 1 {
                    end = content[next]
                    next += 1
                }
                let original = lines[start...end].joined(separator: "\n")
                drafts.append(Requirement(id: "P\(page.number)-L\(start + 1)", page: page.number,
                                          firstLine: start + 1, lastLine: end + 1, original: original,
                                          description: original, mandatory: true, constraints: [],
                                          dependencies: [], paths: [],
                                          verification: "原文の要求と実際の検証証跡を照合する"))
            }
        }
        return drafts
    }

    func validate(expectedMandatory: Set<String>) throws {
        guard !pages.isEmpty, pages.map(\.number) == Array(1...pages.count) else {
            throw ValidationError.invalidPages
        }
        let unreadable = pages.filter { $0.extractionIssue != nil }.map(\.number)
        guard unreadable.isEmpty else { throw ValidationError.unreadablePages(unreadable) }
        let ids = Set(requirements.map(\.id))
        guard ids.count == requirements.count, !ids.contains(""),
              Set(requirements.filter(\.mandatory).map(\.id)) == expectedMandatory else {
            throw ValidationError.invalidRequirement("mandatory IDs")
        }
        for requirement in requirements {
            guard requirement.page > 0, requirement.page <= pages.count,
                  let text = pages[requirement.page - 1].text,
                  requirement.firstLine > 0, requirement.lastLine >= requirement.firstLine,
                  !requirement.description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  !requirement.verification.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  Set(requirement.dependencies).isSubset(of: ids) else {
                throw ValidationError.invalidRequirement(requirement.id)
            }
            let lines = text.components(separatedBy: "\n")
            guard requirement.lastLine <= lines.count,
                  lines[(requirement.firstLine - 1)..<requirement.lastLine].joined(separator: "\n") == requirement.original,
                  !requirement.original.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw ValidationError.invalidRequirement(requirement.id)
            }
        }
        var remaining = requirements
        var resolved = Set<String>()
        while !remaining.isEmpty {
            let ready = remaining.filter { Set($0.dependencies).isSubset(of: resolved) }
            guard !ready.isEmpty else { throw ValidationError.cyclicDependencies }
            resolved.formUnion(ready.map(\.id))
            remaining.removeAll { resolved.contains($0.id) }
        }
    }
}

#if canImport(PDFKit)
import PDFKit

extension AgentInstruction {
    static func extractPages(from document: PDFDocument) -> [Page] {
        (0..<document.pageCount).map { Page(number: $0 + 1, text: document.page(at: $0)?.string) }
    }
}
#endif
