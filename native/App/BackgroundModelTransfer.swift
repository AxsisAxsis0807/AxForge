import Foundation

final class BackgroundModelTransfer: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    static let identifier = "com.axsis.axforge.native.model-transfer"
    static let shared = BackgroundModelTransfer()

    struct Range: Codable, Equatable, Sendable {
        let path: String
        let start: Int64
        let length: Int64
        let total: Int64

        var end: Int64 { start + length - 1 }
        var key: String { "\(path.replacingOccurrences(of: "/", with: "!"))-\(start)-\(length)" }
        var description: String { String(decoding: (try? JSONEncoder().encode(self)) ?? Data(), as: UTF8.self) }

        static func read(_ task: URLSessionTask) -> Self? {
            guard let description = task.taskDescription else { return nil }
            return try? JSONDecoder().decode(Self.self, from: Data(description.utf8))
        }
    }

    private let lock = NSLock()
    private var waiters: [Int: CheckedContinuation<Void, Error>] = [:]
    private var staged: [Int: Result<Void, Error>] = [:]
    private var awaitingHandoff = false
    private var eventsFinished = false
    private var results: [Int: Result<Void, Error>] = [:]
    private var eventHandler: (() -> Void)?
    private let directory = URL.applicationSupportDirectory.appendingPathComponent("AxForgeBackgroundTransfers")

    private var storage: URLSession?
    var session: URLSession {
        lock.lock()
        defer { lock.unlock() }
        if let storage { return storage }
        let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
        config.httpCookieStorage = nil
        config.timeoutIntervalForResource = 24 * 60 * 60
        let created = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        storage = created
        return created
    }

    func incoming(_ range: Range) -> URL { directory.appendingPathComponent(range.key) }

    func attachEvents(_ handler: @escaping () -> Void) {
        lock.lock()
        eventHandler = handler
        let completion = takeEventHandler()
        lock.unlock()
        if let completion { DispatchQueue.main.async(execute: completion) }
        _ = session
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        lock.lock()
        eventsFinished = true
        let handler = takeEventHandler()
        lock.unlock()
        if let handler { DispatchQueue.main.async(execute: handler) }
    }

    // Keep the relaunch window open until the model store queues the next range
    // or records the end of preparation.
    func settled() {
        lock.lock()
        awaitingHandoff = false
        let handler = takeEventHandler()
        lock.unlock()
        if let handler { DispatchQueue.main.async(execute: handler) }
    }

    private func takeEventHandler() -> (() -> Void)? {
        guard eventsFinished, !awaitingHandoff, let handler = eventHandler else { return nil }
        eventHandler = nil
        eventsFinished = false
        return handler
    }

    func fetch(_ range: Range) async throws -> URL {
        let destination = incoming(range)
        let tasks = await session.allTasks
        let matching = tasks.compactMap { $0 as? URLSessionDownloadTask }.filter { Range.read($0) == range }
        for task in tasks where task.taskIdentifier != matching.first?.taskIdentifier { task.cancel() }
        if FileManager.default.fileExists(atPath: destination.path) {
            matching.first?.cancel()
            return destination
        }
        try Task.checkCancellation()
        var request = URLRequest(url: PinnedModel.source.appendingPathComponent(range.path))
        request.setValue("bytes=\(range.start)-\(range.end)", forHTTPHeaderField: "Range")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let task = matching.first ?? session.downloadTask(with: request)
        task.taskDescription = range.description
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (waiter: CheckedContinuation<Void, Error>) in
                lock.lock()
                let result = results.removeValue(forKey: task.taskIdentifier)
                if result == nil { waiters[task.taskIdentifier] = waiter }
                lock.unlock()
                if let result {
                    waiter.resume(with: result)
                } else {
                    task.resume()
                    settled()
                }
            }
        } onCancel: {
            task.cancel()
        }
        return destination
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {
        guard let range = Range.read(downloadTask) else { return }
        let result = Result<Void, Error> {
            guard let http = downloadTask.response as? HTTPURLResponse, http.url?.scheme == "https",
                  (http.statusCode == 206 && http.value(forHTTPHeaderField: "Content-Range") == "bytes \(range.start)-\(range.end)/\(range.total)"
                   || http.statusCode == 200 && range.start == 0 && range.length == range.total),
                  try location.resourceValues(forKeys: [.fileSizeKey]).fileSize.map(Int64.init) == range.length else {
                throw ModelStore.Failure.response(range.path)
            }
            let files = FileManager.default
            try files.createDirectory(at: directory, withIntermediateDirectories: true,
                                      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
            var folder = directory
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try folder.setResourceValues(values)
            try files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                                    ofItemAtPath: location.path)
            let destination = incoming(range)
            if !files.fileExists(atPath: destination.path) { try files.moveItem(at: location, to: destination) }
        }
        lock.lock()
        staged[downloadTask.taskIdentifier] = result
        lock.unlock()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let id = task.taskIdentifier
        let result = staged.removeValue(forKey: id) ?? .failure(error ?? ModelStore.Failure.response(Range.read(task)?.path ?? "unknown"))
        let waiter = waiters.removeValue(forKey: id)
        if waiter != nil { awaitingHandoff = true }
        results[id] = waiter == nil ? result : nil
        lock.unlock()
        waiter?.resume(with: result)
    }
}
