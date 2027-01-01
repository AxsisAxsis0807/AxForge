import SwiftUI
import Foundation
import UIKit

@main
struct AxForgeApp: App {
    @UIApplicationDelegateAdaptor(AxForgeLifecycle.self) private var lifecycle
    @AppStorage("nativeStartupModelLoad") private var startupModelLoad = false
    @AppStorage("nativeAppearance") private var appearance = "system"
    @State private var startupLoadStatus = ""
    @State private var recoveryFailed = false

    var body: some Scene {
        WindowGroup {
            DiagnosticView(startupLoadStatus: startupLoadStatus)
                .preferredColorScheme(appearance == "dark" ? .dark : appearance == "light" ? .light : nil)
                .task {
                    guard startupModelLoad else { return }
                    startupLoadStatus = "保存済みモデルを読み込み中"
                    do {
                        try await NativeInference.shared.load()
                        startupLoadStatus = "モデル読み込み済み"
                    } catch is CancellationError {
                        startupLoadStatus = "モデル読み込みを中断しました"
                    } catch {
                        startupLoadStatus = "起動時にモデルを読み込めませんでした。モデル診断から再試行できます。"
                    }
                }
                .task {
                    do {
                        recoveryFailed = try await AgentTaskStore.application.recoverUnfinishedRoles() > 0
                    } catch {
                        recoveryFailed = true
                    }
                }
                .alert("タスク履歴を復旧できませんでした", isPresented: $recoveryFailed) {
                    Button("閉じる", role: .cancel) {}
                }
        }
    }
}

struct DiagnosticView: View {
    var startupLoadStatus = ""
    @AppStorage("nativeStartupModelLoad") private var startupModelLoad = false
    @AppStorage("nativeAppearance") private var appearance = "system"
    @AppStorage("diagnosticCounter") private var counter = 0
    @AppStorage(NativeInference.sequentialPreference) private var sequentialCPU = false
    @AppStorage(NativeInference.partitionPreference) private var partitionedCPU = false
    @State private var comparison: Task<Void, Never>?
    @State private var comparisonReport = ""
    @State private var comparisonStatus = ""
    @State private var report = "Not tested"
    @State private var showConversations = false
    @State private var showTasks = false
    @State private var pending = Set<ORTTest>()
    @State private var running: ORTTest?
    @State private var results: [ORTTest: ORTResult] = [:]

    private enum ORTTest: String, CaseIterable, Sendable {
        case version, cpu_add, causal_conv, linear_attention

        var title: String {
            switch self {
            case .version: return "ORT version"
            case .cpu_add: return "CPU Add"
            case .causal_conv: return "CausalConvWithState"
            case .linear_attention: return "LinearAttention"
            }
        }
    }

    private struct ORTResult: Sendable {
        let passed: Bool
        let detail: String
    }

    @MainActor private func run(_ tests: [ORTTest]) {
        guard pending.isEmpty else { return }
        pending = Set(tests)
        for test in tests { results.removeValue(forKey: test) }
        Task {
            for test in tests {
                running = test
                let result = await Task.detached(priority: .userInitiated) {
                    let report = axforgeORTTest(test.rawValue)
                    return ORTResult(passed: report["passed"] as? Bool == true,
                                     detail: report["detail"] as? String ?? "Report unavailable")
                }.value
                results[test] = result
                running = nil
                pending.remove(test)
            }
        }
    }

    private func status(_ test: ORTTest) -> String {
        if running == test { return "Running" }
        if pending.contains(test) { return "Not tested (queued)" }
        guard let result = results[test] else { return "Not tested" }
        return result.passed ? "PASS" : "FAIL"
    }

    private var copiedResults: String {
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "Unknown"
        let header = "AxForge Native build \(build)\n" + Diagnostics.run()
        return ([header] + ORTTest.allCases.map { test in
            "\(test.title) — \(status(test))\n\(results[test]?.detail ?? "")"
        }).joined(separator: "\n\n")
    }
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
                Section("設定") {
                    Toggle("起動時に保存済みモデルを読み込む", isOn: $startupModelLoad)
                    if !startupLoadStatus.isEmpty { Text(startupLoadStatus).font(.caption) }
                    Picker("外観", selection: $appearance) {
                        Text("端末設定").tag("system")
                        Text("ライト").tag("light")
                        Text("ダーク").tag("dark")
                    }
                }
                ModelStorageSection()
                Section("CPU推論方式") {
                    Toggle("分割セッションを使う", isOn: $partitionedCPU)
                    Toggle("ステージごとにセッションを解放", isOn: $sequentialCPU)
                        .disabled(!partitionedCPU)
                    Text("設定は次回のモデル読み込み時に適用します。")
                        .font(.caption)
                }
                Section("CPU方式の比較") {
                    if comparison != nil {
                        Button("比較を停止") { comparison?.cancel() }
                    } else {
                        Button("全体・分割保持・逐次解放を比較") {
                            comparisonStatus = "比較中"
                            comparisonReport = ""
                            comparison = Task { @MainActor in
                                defer { comparison = nil }
                                do {
                                    comparisonReport = try await NativeInference.shared.compareCPU()
                                    comparisonStatus = "比較結果を保存できます"
                                } catch is CancellationError {
                                    comparisonStatus = "比較を停止しました"
                                } catch {
                                    comparisonStatus = error.localizedDescription
                                }
                            }
                        }
                    }
                    if !comparisonStatus.isEmpty { Text(comparisonStatus) }
                    if !comparisonReport.isEmpty {
                        ShareLink(item: comparisonReport) { Label("比較結果を共有", systemImage: "square.and.arrow.up") }
                    }
                }
                InferenceDiagnosticSection()
                Section("ORT Test 01") {
                    Button("Run all tests") { run(ORTTest.allCases) }
                        .disabled(!pending.isEmpty)
                    ForEach(ORTTest.allCases, id: \.self) { test in
                        Button("Run \(test.title)") { run([test]) }
                            .disabled(!pending.isEmpty)
                        Text(status(test))
                        if let result = results[test] {
                            Text(result.detail).font(.caption.monospaced()).textSelection(.enabled)
                        }
                    }
                    Button("Copy test results") { UIPasteboard.general.string = copiedResults }
                        .disabled(results.isEmpty)
                }
                Section("Diagnostics") {
                    Button("Run diagnostics") { report = Diagnostics.run() }
                    Text(report).textSelection(.enabled)
                }
            }
            .navigationTitle("AxForge Native")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("会話", systemImage: "bubble.left.and.bubble.right") { showConversations = true }
                    Button("タスク", systemImage: "list.bullet.rectangle") { showTasks = true }
                }
            }
            .sheet(isPresented: $showConversations) { NativeConversationLibraryView() }
            .sheet(isPresented: $showTasks) { AgentTaskBrowser() }
        }
    }
}
