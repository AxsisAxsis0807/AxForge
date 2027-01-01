import Foundation

enum GenerationFinish: Sendable {
    case eos, limit, cancelled, failed(String)
}

enum GenerationEvent: Sendable {
    case inputIDs([Int64])
    case token(Int64, count: Int, elapsed: TimeInterval, tokensPerSecond: Double, logit: Double, margin: Double)
    case textDelta(String)
    case finished(GenerationFinish)
}

enum InferenceStatus: Sendable {
    case idle, preparing, loading, ready, generating(UUID), stopping(UUID), releasing, deleting, failed(String)
}

struct InferenceFailure: LocalizedError {
    let detail: String
    var errorDescription: String? { detail }
}

/// UIKit and future inference callers use the same serialized model lifecycle.
actor NativeInference {
    static let shared = NativeInference()
    private let worker = CPUExecutor()
    private(set) var status = InferenceStatus.idle
    private var lease: UUID?
    private var discardLoadingSession = false
    private var active: (id: UUID, control: RunControl, task: Task<Void, Never>, persistsCheckpoint: Bool)?

    private init() {}

    func prepareModel(progress: @Sendable (ModelStore.Progress) -> Void) async throws {
        guard canPrepare else { throw InferenceFailure(detail: "Model is in use.") }
        status = .preparing
        do {
            try await ModelStore.shared.get().prepareModel(progress: progress)
            status = .idle
        } catch {
            status = .failed(error.localizedDescription)
            throw error
        }
    }

    static let sequentialPreference = "nativeSequentialCPU"
    static let partitionPreference = "nativePartitionedCPU"

    func load() async throws {
        let partitioned = UserDefaults.standard.bool(forKey: Self.partitionPreference)
        let sequential = UserDefaults.standard.bool(forKey: Self.sequentialPreference)
        guard canPrepare else { throw InferenceFailure(detail: "Model is in use.") }
        discardLoadingSession = false
        status = .loading
        do {
            let store = try ModelStore.shared.get()
            let acquired = try await store.acquireModel()
            do {
                try await worker.load(directory: acquired.directory, partitioned: partitioned, sequential: sequential)
                try Task.checkCancellation()
                if discardLoadingSession {
                    throw InferenceFailure(detail: "CPU sessions were released after a resource warning during loading.")
                }
            } catch {
                await worker.unload()
                await store.relinquishModel(acquired.id)
                throw error
            }
            lease = acquired.id
            status = .ready
        } catch {
            status = .failed(error.localizedDescription)
            throw error
        }
    }

    func generate(_ request: GenerationRequest, restoring saved: InferenceCheckpoint? = nil,
                  persistsCheckpoint: Bool = true, mandatoryOnlyMessages: [ModelMessage]? = nil) -> AsyncThrowingStream<GenerationEvent, Error> {
        let (stream, continuation) = AsyncThrowingStream.makeStream(of: GenerationEvent.self)
        guard case .ready = status else {
            continuation.finish(throwing: InferenceFailure(detail: "Load the model and wait for it to be ready."))
            return stream
        }
        guard request.maxNewTokens > 0, request.maxNewTokens <= request.contextLimit,
              (1...262_144).contains(request.contextLimit), !request.messages.isEmpty,
              mandatoryOnlyMessages == nil || (!persistsCheckpoint && saved == nil),
              saved == nil || (persistsCheckpoint && saved?.request.id == request.id) else {
            continuation.finish(throwing: InferenceFailure(detail: "The requested input or context limit is invalid."))
            return stream
        }

        var record = saved ?? InferenceCheckpoint(request: request)
        do {
            record.state = .running
            record.stage = record.tokens.isEmpty ? "Prefill" : "Rebuilding decoder state"
            if persistsCheckpoint { try record.save() }
        } catch {
            continuation.finish(throwing: error)
            return stream
        }
        let checkpoint = record
        let control = RunControl()
        continuation.onTermination = { @Sendable _ in
            control.cancel()
        }
        status = .generating(request.id)
        let task = Task {
            let reason = await worker.generate(checkpoint, control: control, persistsCheckpoint: persistsCheckpoint,
                                               mandatoryOnlyMessages: mandatoryOnlyMessages, continuation: continuation)
            active = nil
            if case .releasing = status {} else { status = .ready }
            continuation.yield(.finished(reason))
            continuation.finish()
        }
        active = (request.id, control, task, persistsCheckpoint)
        return stream
    }

    func stop(requestID: UUID) async throws {
        guard let active, active.id == requestID else { return }
        if active.persistsCheckpoint { try InferenceCheckpoint.markStopped(requestID) }
        await pause(requestID: requestID, reason: "Stopped by user.")
    }

    func pause(requestID: UUID, reason: String) async {
        guard let run = active, run.id == requestID else { return }
        if case .releasing = status {} else { status = .stopping(requestID) }
        run.control.cancel(reason: reason)
        await run.task.value
    }

    func release() async throws {
        if canPrepare { return }
        guard let lease else {
            throw InferenceFailure(detail: "The model cannot be released during the current operation.")
        }
        if case .releasing = status {
            throw InferenceFailure(detail: "Model release is in progress.")
        }
        let store = try ModelStore.shared.get()
        status = .releasing
        if let run = active {
            run.control.cancel(reason: "CPU sessions released.")
            await run.task.value
        }
        await worker.unload()
        await store.relinquishModel(lease)
        self.lease = nil
        status = .idle
    }

    func deleteModel() async throws {
        guard canPrepare else { throw InferenceFailure(detail: "Release the model before deleting it.") }
        status = .deleting
        do {
            try await ModelStore.shared.get().deleteModel()
            status = .idle
        } catch {
            status = .failed(error.localizedDescription)
            throw error
        }
    }

    func measurements() async throws -> [String] {
        guard active == nil else { throw InferenceFailure(detail: "Measurements are available after generation.") }
        return await worker.measurements()
    }

    func handleResourcePressure() async -> Bool {
        if case .loading = status {
            discardLoadingSession = true
            return false
        }
        if case .releasing = status { return false }
        guard lease != nil else { return false }
        do {
            if let run = active {
                await pause(requestID: run.id, reason: "CPU inference interrupted by memory or thermal pressure.")
            }
            try await release()
            return true
        } catch {
            return false
        }
    }

    private var canPrepare: Bool {
        switch status {
        case .idle, .failed: return lease == nil
        default: return false
        }
    }
}

/// Only cancellation may call into the bridge from outside the worker queue.
private final class RunControl: @unchecked Sendable {
    private let lock = NSLock()
    private var cpu: AxForgeCPU?
    private var cancellationReason: String?

    var reason: String? {
        lock.lock()
        defer { lock.unlock() }
        return cancellationReason
    }

    func attach(_ cpu: AxForgeCPU?) {
        lock.lock()
        defer { lock.unlock() }
        self.cpu = cpu
        if cancellationReason != nil { cpu?.cancel() }
    }

    func cancel(reason: String = "Generation consumer ended.") {
        lock.lock()
        defer { lock.unlock() }
        if cancellationReason == nil { cancellationReason = reason }
        cpu?.cancel()
    }

    func check() throws {
        lock.lock()
        defer { lock.unlock() }
        if cancellationReason != nil { throw CancellationError() }
    }
}

/// Owns all JavaScriptCore values and all non-cancellation calls to ORT.
private final class CPUExecutor: @unchecked Sendable {
    private let queue = DispatchQueue(label: "org.axforge.native.cpu", qos: .userInitiated)
    private var tokenizer: NativeTokenizer?
    private let cpu = AxForgeCPU()
    private var partitionWorkspace: NativePartitionWorkspace?

    func load(directory: URL, partitioned: Bool, sequential: Bool) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                do {
                    guard let script = Bundle.main.url(forResource: "native-tokenizer", withExtension: "js") else {
                        throw ModelStore.Failure.unavailable
                    }
                    let tokenizer = try NativeTokenizer(directory: directory, script: script)
                    _ = try tokenizer.stopIDs()
                    let embedding = directory.appendingPathComponent(PinnedModel.embeddings).path
                    let scratch: URL?
                    do {
                        scratch = try NativePartitionWorkspace.recoverScratch()
                    } catch {
                        if partitioned { throw error }
                        scratch = nil
                    }
                    let error: String?
                    if partitioned {
                        guard let scratch, let recipe = Bundle.main.url(forResource: "qwenRecipe", withExtension: "json") else {
                            throw InferenceFailure(detail: "The pinned partition recipe is missing.")
                        }
                        let workspace = try NativePartitionWorkspace.prepare(
                            verifiedModelDirectory: directory, recipeData: Data(contentsOf: recipe),
                            scratchParent: scratch
                        )
                        self.partitionWorkspace = workspace
                        error = self.cpu.loadEmbedding(embedding, decoderStages: workspace.graphs.map(\.path),
                                                       sequential: sequential)
                    } else {
                        let decoder = directory.appendingPathComponent(PinnedModel.decoder).path
                        error = self.cpu.loadEmbedding(embedding, decoder: decoder)
                    }
                    if let error { throw InferenceFailure(detail: error) }
                    self.tokenizer = tokenizer
                    continuation.resume()
                } catch {
                    self.cpu.unload()
                    self.partitionWorkspace = nil
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    func generate(_ checkpoint: InferenceCheckpoint, control: RunControl, persistsCheckpoint: Bool,
                  mandatoryOnlyMessages: [ModelMessage]?,
                  continuation: AsyncThrowingStream<GenerationEvent, Error>.Continuation) async -> GenerationFinish {
        await withCheckedContinuation { completion in
            queue.async {
                var record = checkpoint
                let outcome: GenerationFinish
                do {
                    outcome = try self.run(&record, control, continuation, persistsCheckpoint: persistsCheckpoint,
                                           mandatoryOnlyMessages: mandatoryOnlyMessages)
                } catch is CancellationError {
                    record.state = .paused
                    record.error = control.reason ?? "Generation was interrupted."
                    outcome = .cancelled
                } catch {
                    record.state = .failed
                    record.error = error.localizedDescription
                    outcome = .failed(error.localizedDescription)
                }
                do {
                    if persistsCheckpoint { try record.save() }
                    completion.resume(returning: outcome)
                } catch {
                    completion.resume(returning: .failed("Checkpoint save failed: \(error.localizedDescription)"))
                }
            }
        }
    }

    private func run(_ record: inout InferenceCheckpoint, _ control: RunControl,
                     _ continuation: AsyncThrowingStream<GenerationEvent, Error>.Continuation,
                     persistsCheckpoint: Bool, mandatoryOnlyMessages: [ModelMessage]?) throws -> GenerationFinish {
        let request = record.request
        guard let tokenizer else { throw InferenceFailure(detail: "Tokenizer is not loaded.") }
        let started = ProcessInfo.processInfo.systemUptime
        try control.check()
        let preferred = try tokenizer.encode(tokenizer.format(request.messages))
        let input: [Int64]
        do {
            input = try AgentTokenBudget.select(preferred: preferred, contextLimit: request.contextLimit,
                                                maximumNewTokens: request.maxNewTokens) {
                try control.check()
                guard let mandatoryOnlyMessages else { return nil }
                return try tokenizer.encode(tokenizer.format(mandatoryOnlyMessages))
            }
        } catch AgentKnowledgeError.budgetExceeded {
            throw InferenceFailure(detail: "Input and generation exceed the explicitly requested context limit.")
        }
        if request.includeInputIDs { continuation.yield(.inputIDs(input)) }
        let eos = try tokenizer.stopIDs()
        try control.check()
        if let error = cpu.beginGeneration() {
            throw InferenceFailure(detail: error)
        }
        control.attach(cpu)
        defer {
            control.attach(nil)
            cpu.finishGeneration()
        }

        var window = input
        var tokens: [Int64] = []
        var text = ""
        let replay = record.tokens
        let savedText = record.text
        for count in 1...request.maxNewTokens {
            try control.check()
            let result = autoreleasepool { cpu.step(window.map { NSNumber(value: $0) }) }
            try control.check()
            if result["cancelled"] as? Bool == true { throw CancellationError() }
            if let error = result["error"] as? String { throw InferenceFailure(detail: error) }
            guard let token = (result["token"] as? NSNumber)?.int64Value,
                  let logit = (result["logit"] as? NSNumber)?.doubleValue,
                  let margin = (result["margin"] as? NSNumber)?.doubleValue else {
                throw InferenceFailure(detail: "CPU decoder did not select a token.")
            }
            let elapsed = ProcessInfo.processInfo.systemUptime - started
            let atEOS = eos.contains(token)
            let atLimit = count == request.maxNewTokens
            if !atEOS { tokens.append(token) }
            let decoded = try tokenizer.decode(tokens)
            // Byte-level decoding can temporarily end in a replacement scalar.
            var stable = decoded
            if !atEOS && !atLimit {
                while stable.unicodeScalars.last?.value == 0xFFFD { stable.unicodeScalars.removeLast() }
            }
            guard stable.utf8.starts(with: text.utf8) else {
                throw InferenceFailure(detail: "Incremental decoding changed an already emitted prefix.")
            }
            let delta = String(decoding: stable.utf8.dropFirst(text.utf8.count), as: UTF8.self)
            try control.check()
            if count <= replay.count {
                guard replay[count - 1] == token, !atEOS, !atLimit,
                      count != replay.count || stable.utf8.elementsEqual(savedText.utf8) else {
                    throw InferenceFailure(detail: "Checkpoint replay diverged at token \(count).")
                }
            } else {
                var next = record
                next.tokens = tokens
                next.text = stable
                next.stage = atEOS ? "EOS" : atLimit ? "Generation limit" : "Decode"
                next.state = atEOS || atLimit ? .finished : .running
                next.error = nil
                if persistsCheckpoint { try next.save() }
                record = next
            }
            continuation.yield(.token(token, count: count, elapsed: elapsed,
                                      tokensPerSecond: Double(count) / max(elapsed, .leastNonzeroMagnitude),
                                      logit: logit, margin: margin))
            if count > replay.count, !delta.isEmpty { continuation.yield(.textDelta(delta)) }
            text = stable
            if atEOS { return .eos }
            if atLimit { return .limit }
            window = [token]
        }
        return .limit
    }

    func unload() async {
        await withCheckedContinuation { (completion: CheckedContinuation<Void, Never>) in
            queue.async {
                self.cpu.unload()
                self.partitionWorkspace = nil
                self.tokenizer = nil
                completion.resume()
            }
        }
    }

    func measurements() async -> [String] {
        await withCheckedContinuation { completion in
            queue.async { completion.resume(returning: self.cpu.measurements()) }
        }
    }
}
