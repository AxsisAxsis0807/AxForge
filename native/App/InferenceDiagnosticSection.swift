import SwiftUI
import UIKit

/// A diagnostic entry point for Checkpoints B and C.
struct InferenceDiagnosticSection: View {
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
            if let id = requestID {
                Button("Stop generation") {
                    Task { await NativeInference.shared.stop(requestID: id) }
                }
            }
            Button("Release sessions") { release() }
                .disabled(!ready || loading)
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
            Button("Read last inference stage") { readLastPhase() }
            if !metrics.isEmpty {
                Text(metrics.joined(separator: "\n")).font(.caption.monospaced()).textSelection(.enabled)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
            stopForResourcePressure()
        }
        .onReceive(NotificationCenter.default.publisher(for: ProcessInfo.thermalStateDidChangeNotification)) { _ in
            if ProcessInfo.processInfo.thermalState == .critical { stopForResourcePressure() }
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
        let id = UUID()
        requestID = id
        output = ""
        result = "Generating…"
        tokenCount = 0
        steps.removeAll()
        inputIDs.removeAll()
        runLimit = count
        firstTokenSeconds = nil
        let request = GenerationRequest(id: id, messages: [ModelMessage(role: .user, content: prompt)],
                                        maxNewTokens: count, contextLimit: 512, includeInputIDs: true)
        Task {
            defer { requestID = nil }
            do {
                let stream = await NativeInference.shared.generate(request)
                for try await event in stream {
                    switch event {
                    case .inputIDs(let ids): inputIDs = ids
                    case .token(let token, let count, let elapsed, _, let logit, let margin):
                        steps.append(Step(token: token, logit: logit, margin: margin))
                        tokenCount = count
                        if count == 1 { firstTokenSeconds = elapsed }
                    case .textDelta(let text): output += text
                    case .finished(let reason):
                        switch reason {
                        case .eos: result = "Finished at EOS."
                        case .limit: result = "Finished at the generation limit."
                        case .cancelled: result = "Stopped. Output is incomplete."
                        case .failed(let error): result = "Generation failed. Output is incomplete. \(error)"
                        }
                    }
                }
            } catch {
                result = error.localizedDescription
            }
            metrics = (try? await NativeInference.shared.measurements()) ?? []
        }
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

    private func stopForResourcePressure() {
        Task {
            if await NativeInference.shared.handleResourcePressure() {
                ready = false
                result = "Sessions released after a memory or thermal warning. Any stopped output is incomplete."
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
