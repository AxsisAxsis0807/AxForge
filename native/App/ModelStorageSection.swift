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
            Button("Download, resume or repair model graphs") { prepare() }
                .disabled(operation != nil)
            if operation != nil {
                Button("Cancel model operation") { operation?.cancel() }
            }
            Button("Delete downloaded model graphs", role: .destructive) { confirmDeletion = true }
                .disabled(operation != nil)
        }
        .confirmationDialog("Delete downloaded model graphs?", isPresented: $confirmDeletion) {
            Button("Delete downloaded model graphs", role: .destructive) {
                run { store in
                    try await store.deleteGraphs()
                    return "Downloaded model graphs deleted."
                }
            }
        }
    }

    @MainActor
    private func prepare() {
        run { store in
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
            try await store.prepareGraphs { continuation.yield($0) }
            return "Model graphs and external weights verified."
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
