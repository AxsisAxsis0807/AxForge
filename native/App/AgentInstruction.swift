import Foundation

struct AgentInstruction: Codable, Sendable {
    struct Page: Codable, Sendable {
        let number: Int
        // nil is a page that could not be extracted. Its original page number is retained.
        let text: String?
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

    let id: UUID
    let pages: [Page]
    let requirements: [Requirement]

    enum ValidationError: Error {
        case invalidPages, unreadablePages([Int]), invalidRequirement(String), cyclicDependencies
    }

    func validate(expectedMandatory: Set<String>) throws {
        guard !pages.isEmpty, pages.map(\.number) == Array(1...pages.count) else {
            throw ValidationError.invalidPages
        }
        let unreadable = pages.filter {
            $0.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false
        }.map(\.number)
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
