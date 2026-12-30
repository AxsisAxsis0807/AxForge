import SwiftUI

@main
struct AxForgeApp: App {
    var body: some Scene {
        WindowGroup { DiagnosticView() }
    }
}

struct DiagnosticView: View {
    @AppStorage("diagnosticCounter") private var counter = 0
    @State private var report = "Not tested"
    var body: some View {
        NavigationStack {
            Form {
                Section("Build") {
                    Text(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "Unknown")
                    Text(Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "Unknown")
                }
                Section("Persistence") {
                    Text("Saved counter: \(counter)")
                    Button("Increment saved counter") { counter += 1 }
                }
                Section("Diagnostics") {
                    Button("Run diagnostics") { report = Diagnostics.run() }
                    Text(report).textSelection(.enabled)
                }
            }.navigationTitle("AxForge Native")
        }
    }
}
