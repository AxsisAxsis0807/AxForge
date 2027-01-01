import SwiftUI
import UIKit

/// A diagnostic entry point for Checkpoints B and C.
struct InferenceDiagnosticSection: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var prompt = "Explain in one paragraph how a seed grows into a plant."
    @State private var count = 16
    @State private var requestID: UUID?
    @State private var loading = false
    @State private var ready = false
    @State private var output = ""
    @State private var result = ""
    @State private var tokenCount = 0
    @State private var firstTokenSeconds: TimeInterval?
    @State private var metrics: [String] = []
    @State private var steps: [Step] = []
    @State private var inputIDs: [Int64] = []
    @State private var runLimit = 0
    @State private var executionLog = ""

    private struct Comparison: Encodable {
        let inputIDs: [Int64]
        let limit: Int
        let steps: [Step]
    }

    private struct Step: Codable {
        let token: Int64
        let logit: Double
        let margin: Double
    }

    var body: some View {
        Section("CPU inference diagnostics") {
            Button("Load verified model") { load() }
                .disabled(loading || ready || requestID != nil)
            TextField("Prompt", text: $prompt, axis: .vertical)
            Picker("Generation limit", selection: $count) {
                Text("1 token").tag(1)
                Text("16 tokens").tag(16)
            }
            Text("Diagnostic context limit: 512 tokens")
            Button("Generate") { generate() }
                .disabled(!ready || loading || requestID != nil || prompt.isEmpty)
            if let id = requestID, ready {
                Button("Stop generation") {
                    Task {
                        do { try await NativeInference.shared.stop(requestID: id) }
                        catch { result = "Could not persist stop: \(error.localizedDescription)" }
                    }
                }
            }
            Button("Release sessions") { release() }
                .disabled(!ready || loading || requestID != nil)
            Text("Sudden process termination may prevent an immediate notification. Dispatch and runtime are controlled by iOS.").font(.caption)
            if !output.isEmpty { Text(output).textSelection(.enabled) }
            if !result.isEmpty { Text(result).textSelection(.enabled) }
            if let firstTokenSeconds {
                Text("Tokens: \(tokenCount) · First token: \(firstTokenSeconds, specifier: "%.3f") s")
            }
            if !steps.isEmpty {
                Button("Copy token comparison data") {
                    let comparison = Comparison(inputIDs: inputIDs, limit: runLimit, steps: steps)
                    if let data = try? JSONEncoder().encode(comparison) {
                        UIPasteboard.general.string = String(decoding: data, as: UTF8.self)
                    }
                }
                .disabled(requestID != nil)
            }
            Button("Read execution log") { executionLog = AxForgeLifecycle.executionLog() }
            Button("Copy execution log") {
                executionLog = AxForgeLifecycle.executionLog()
                UIPasteboard.general.string = executionLog
            }
            if !executionLog.isEmpty {
                Text(executionLog).font(.caption.monospaced()).textSelection(.enabled)
            }
            Button("Read last inference stage") { readLastPhase() }
            if !metrics.isEmpty {
                Text(metrics.joined(separator: "\n")).font(.caption.monospaced()).textSelection(.enabled)
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { AxForgeLifecycle.shared?.pauseForegroundFallback() }
        }
        .task(id: scenePhase) {
            if scenePhase == .active { await recover() }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
            stopForResourcePressure(reason: "memory warning")
        }
        .onReceive(NotificationCenter.default.publisher(for: ProcessInfo.thermalStateDidChangeNotification)) { _ in
            if ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue {
                stopForResourcePressure(reason: "thermal warning")
            } else if scenePhase == .active {
                Task { await recover() }
            }
        }
    }

    @MainActor
    private func load() {
        loading = true
        result = "Loading verified CPU sessions…"
        Task {
            defer { loading = false }
            do {
                try await NativeInference.shared.load()
                ready = true
                result = "CPU sessions loaded."
            } catch {
                result = error.localizedDescription
            }
            metrics = (try? await NativeInference.shared.measurements()) ?? []
        }
    }

    @MainActor
    private func generate() {
        let request = GenerationRequest(id: UUID(), messages: [ModelMessage(role: .user, content: prompt)],
                                        maxNewTokens: count, contextLimit: 512, includeInputIDs: true)
        requestID = request.id
        Task { await run(request, recovering: nil) }
    }

    @MainActor
    private func recover() async {
        guard requestID == nil, !loading else { return }
        do {
            guard var record = try InferenceCheckpoint.read() else { return }
            AxForgeLifecycle.log("Recovery check: \(record.state.rawValue), \(record.stage), tokens=\(record.tokens.count), attempt=\(record.attempts)")
            output = record.text
            guard record.state == .running || record.state == .paused else {
                if record.state == .failed || record.state == .stopped {
                    result = "\(record.state.rawValue): \(record.error ?? "Stopped by user.") · \(record.stage), \(record.tokens.count) tokens."
                }
                return
            }
            guard ProcessInfo.processInfo.thermalState.rawValue < ProcessInfo.ThermalState.serious.rawValue else {
                result = "Recovery paused due to device temperature."
                return
            }
            if record.attempts >= InferenceCheckpoint.maximumRecoveryAttempts {
                record.state = .failed
                record.error = record.error ?? "The process ended repeatedly before recovery completed. iOS did not report a cause."
                try record.save()
                result = "\(record.error ?? "") · \(record.stage), \(record.tokens.count) tokens."
                return
            }
            record.attempts += 1
            record.stage = "Recovery from \(record.stage)"
            try record.save()
            let id = record.request.id
            requestID = id
            prompt = record.request.messages.last?.content ?? prompt
            count = record.request.maxNewTokens
            // Keep a foreground-started recovery independent of SwiftUI scene task cancellation.
            let checkpoint = record
            Task {
                if !ready {
                    do {
                        try await NativeInference.shared.load()
                        ready = true
                    } catch {
                        var failed = checkpoint
                        failed.error = error.localizedDescription
                        failed.state = failed.attempts >= InferenceCheckpoint.maximumRecoveryAttempts ? .failed : .paused
                        do { try failed.save() } catch { result = error.localizedDescription; requestID = nil; return }
                        result = "Recovery load failed: \(failed.error ?? "") · \(failed.stage), \(failed.tokens.count) tokens."
                        requestID = nil
                        return
                    }
                }
                await run(checkpoint.request, recovering: checkpoint)
            }
        } catch {
            result = "Checkpoint could not be read or saved: \(error.localizedDescription)"
        }
    }

    @MainActor
    private func run(_ request: GenerationRequest, recovering checkpoint: InferenceCheckpoint?) async {
        output = checkpoint?.text ?? ""
        tokenCount = checkpoint?.tokens.count ?? 0
        steps.removeAll()
        inputIDs.removeAll()
        runLimit = request.maxNewTokens
        firstTokenSeconds = nil
        var success = false
        defer {
            AxForgeLifecycle.shared?.finish(request.id, success: success)
            requestID = nil
            AxForgeLifecycle.log("Run ended: \(result), tokens=\(tokenCount)")
            if !success && scenePhase == .active,
               let saved = try? InferenceCheckpoint.read(), saved.state == .paused,
               saved.error == "Foreground mode ended when the app moved to the background." {
                Task { await recover() }
            }
        }
        do {
            let stream = await NativeInference.shared.generate(request, restoring: checkpoint)
            result = AxForgeLifecycle.shared?.begin(request.id, totalUnits: request.maxNewTokens,
                                                     completedUnits: tokenCount) ?? "Generating in foreground mode."
            for try await event in stream {
                switch event {
                case .inputIDs(let ids): inputIDs = ids
                case .token(let token, let count, let elapsed, _, let logit, let margin):
                    steps.append(Step(token: token, logit: logit, margin: margin))
                    tokenCount = max(tokenCount, count)
                    AxForgeLifecycle.log("Token event: \(count)/\(runLimit)")
                    AxForgeLifecycle.shared?.updateProgress(request.id, completedUnits: tokenCount)
                    if count == 1 { firstTokenSeconds = elapsed }
                case .textDelta(let text): output += text
                case .finished(let reason):
                    switch reason {
                    case .eos: success = true; result = "Finished at EOS."
                    case .limit: success = true; result = "Finished at the generation limit."
                    case .cancelled:
                        if let saved = try? InferenceCheckpoint.read(), saved.request.id == request.id {
                            result = "\(saved.state.rawValue) at \(saved.stage), \(saved.tokens.count) tokens. \(saved.error ?? "")"
                        } else {
                            result = "Generation interrupted."
                        }
                    case .failed(let error): result = "Generation failed at token \(tokenCount): \(error)"
                    }
                }
            }
        } catch {
            result = error.localizedDescription
        }
        metrics = (try? await NativeInference.shared.measurements()) ?? []
        AxForgeLifecycle.log(metrics.joined(separator: " | "))
    }

    @MainActor
    private func release() {
        loading = true
        Task {
            defer { loading = false }
            do {
                try await NativeInference.shared.release()
                ready = false
                result = "CPU sessions released."
            } catch {
                result = error.localizedDescription
            }
            metrics = (try? await NativeInference.shared.measurements()) ?? []
        }
    }

    private func stopForResourcePressure(reason: String) {
        AxForgeLifecycle.log("Resource pressure: \(reason); scene=\(scenePhase); thermal=\(ProcessInfo.processInfo.thermalState.rawValue)")
        Task {
            if await NativeInference.shared.handleResourcePressure() {
                ready = false
                result = "Sessions released after \(reason). Any stopped output is incomplete."
                metrics = (try? await NativeInference.shared.measurements()) ?? []
            }
        }
    }

    private func readLastPhase() {
        do {
            let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                        appropriateFor: nil, create: false)
            let path = directory.appendingPathComponent("AxForgeLastInferencePhase.txt")
            metrics = [try String(contentsOf: path, encoding: .utf8)]
        } catch {
            result = error.localizedDescription
        }
    }
}
