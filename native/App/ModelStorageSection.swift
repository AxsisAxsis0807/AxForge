import SwiftUI

struct ModelStorageSection: View {
    @State private var operation: Task<Void, Never>?
    @State private var progress: ModelStore.Progress?
    @State private var message = ""
    @State private var confirmDeletion = false

    var body: some View {
        Section("Fixed model files") {
            if let progress {
                ProgressView(value: Double(progress.receivedBytes), total: Double(progress.totalBytes))
                Text(progress.path).font(.caption)
            }
            if !message.isEmpty { Text(message) }
            Button("Download, resume or repair model files") { prepare() }
                .disabled(operation != nil)
            Button("Verify 15 tokenizer cases") { verifyTokenizer() }
                .disabled(operation != nil)
            if operation != nil {
                Button("Cancel model operation") { operation?.cancel() }
            }
            Button("Delete downloaded model files", role: .destructive) { confirmDeletion = true }
                .disabled(operation != nil)
        }
        .confirmationDialog("Delete downloaded model files?", isPresented: $confirmDeletion) {
            Button("Delete downloaded model files", role: .destructive) {
                run { _ in
                    try await NativeInference.shared.deleteModel()
                    return "Downloaded model files deleted."
                }
            }
        }
    }

    @MainActor
    private func prepare() {
        run { _ in
            let (updates, continuation) = AsyncStream.makeStream(
                of: ModelStore.Progress.self, bufferingPolicy: .bufferingNewest(1)
            )
            let display = Task {
                for await update in updates {
                    if Task.isCancelled { break }
                    progress = update
                }
            }
            defer {
                continuation.finish()
                display.cancel()
            }
            try await NativeInference.shared.prepareModel { continuation.yield($0) }
            return "Model weights, tokenizer and configuration verified."
        }
    }

    @MainActor
    private func verifyTokenizer() {
        run { store in
            let lease = try await store.acquireModel()
            do {
                try Task.checkCancellation()
                let check = Task.detached(priority: .userInitiated) {
                    guard let script = Bundle.main.url(forResource: "native-tokenizer", withExtension: "js"),
                          let reference = Bundle.main.url(forResource: "native-tokenizer-reference", withExtension: "json") else {
                        throw ModelStore.Failure.unavailable
                    }
                    try NativeTokenizer(directory: lease.directory, script: script).validateCases(reference: reference)
                }
                try await check.value
                try Task.checkCancellation()
            } catch {
                await store.relinquishModel(lease.id)
                throw error
            }
            await store.relinquishModel(lease.id)
            return "All 15 tokenizer cases match."
        }
    }

    @MainActor
    private func run(_ action: @escaping @MainActor (ModelStore) async throws -> String) {
        guard operation == nil else { return }
        message = ""
        progress = nil
        operation = Task {
            defer {
                operation = nil
                progress = nil
            }
            do {
                let modelStore = try ModelStore.shared.get()
                message = try await action(modelStore)
            } catch {
                message = Task.isCancelled ? "Model operation cancelled." : error.localizedDescription
            }
        }
    }
}
