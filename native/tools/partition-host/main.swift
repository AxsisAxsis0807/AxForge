import Foundation

@main struct PartitionHostCheck {
    static func main() throws {
        let files = FileManager.default
        let scratch = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try files.createDirectory(at: scratch, withIntermediateDirectories: false)
        defer { try? files.removeItem(at: scratch) }
        let weight = scratch.appendingPathComponent("weights")
        let original = Data("protected weights".utf8)
        try original.write(to: weight)
        let source = Data("abcde".utf8)
        let graph = Data("bc!".utf8)
        let stage = NativePartitionRecipe.Stage(stage: 1, graph_bytes: graph.count,
            sha256: NativePartitionRecipe.digest(graph), external_locations: ["weights"],
            recipe: [.range(offset: 1, length: 2), .literal(Data("!".utf8))])
        var workspace: NativePartitionWorkspace? = try NativePartitionWorkspace.materialize(
            source: source, stages: [stage], weightsDirectory: scratch, scratchParent: scratch)
        guard let path = workspace?.directory, let output = workspace?.graphs.first else {
            fatalError("Missing temporary partition")
        }
        let actual = try Data(contentsOf: output)
        let linked = try Data(contentsOf: path.appendingPathComponent("weights"))
        precondition(actual == graph && linked == original)
        workspace = nil
        precondition(!files.fileExists(atPath: path.path))
        let preserved = try Data(contentsOf: weight)
        precondition(preserved == original)

        let bad = NativePartitionRecipe.Stage(stage: 1, graph_bytes: graph.count,
            sha256: NativePartitionRecipe.digest(graph), external_locations: ["weights"],
            recipe: [.range(offset: Int.max, length: 8)])
        do {
            _ = try NativePartitionWorkspace.materialize(source: source, stages: [bad],
                                                          weightsDirectory: scratch, scratchParent: scratch)
            fatalError("Accepted invalid range")
        } catch NativePartitionError.invalidRange {}
        let remaining = try files.contentsOfDirectory(atPath: scratch.path)
        precondition(remaining == ["weights"])
        let managed = try NativePartitionWorkspace.recoverScratch(in: scratch)
        let abandoned = managed.appendingPathComponent("abandoned")
        try files.linkItem(at: weight, to: abandoned)
        let recovered = try NativePartitionWorkspace.recoverScratch(in: scratch)
        precondition(recovered == managed)
        precondition(!files.fileExists(atPath: abandoned.path))
        let weightAfterRecovery = try Data(contentsOf: weight)
        precondition(weightAfterRecovery == original)
        let pinned = try NativePartitionRecipe.pinned(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
        precondition(pinned.stages.count == 3)
        print("Partition recipe, ranges and hard-link lifetime checks passed")
    }
}
