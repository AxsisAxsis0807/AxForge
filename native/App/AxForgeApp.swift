import SwiftUI
import OnnxRuntimeBindings

@main
struct AxForgeApp: App {
    var body: some Scene {
        WindowGroup { DiagnosticView() }
    }
}

struct DiagnosticView: View {
    @AppStorage("diagnosticCounter") private var counter = 0
    @State private var report = "Not tested"
    @State private var ortReport = "Not tested"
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
                Section("ORT Test 01") {
                    Button("Check ORT runtime") {
                        do {
                            let env = try ORTEnv(loggingLevel: .warning)
                            let options = try ORTSessionOptions()
                            try options.setIntraOpNumThreads(2)
                            withExtendedLifetime(env) {}
                            ortReport = "PASS: ORT environment and session options initialized. Model execution not tested."
                        } catch {
                            ortReport = "FAIL: " + error.localizedDescription
                        }
                    }
                    Text(ortReport).textSelection(.enabled)
                }
                Section("Diagnostics") {
                    Button("Run diagnostics") { report = Diagnostics.run() }
                    Text(report).textSelection(.enabled)
                }
            }.navigationTitle("AxForge Native")
        }
    }
}
