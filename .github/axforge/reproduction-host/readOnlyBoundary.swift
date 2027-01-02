@main
struct ReadOnlyBoundary {
    static func main() {
        precondition(!AgentPermission.allows(.writeBranch, role: .git, phase: .investigating))
        precondition(AgentPermission.allows(.read, role: .debugger, phase: .investigating))
        print("independent-investigation-read-only")
    }
}
