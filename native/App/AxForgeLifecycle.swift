import BackgroundTasks
import UIKit
import UserNotifications

@MainActor
final class AxForgeLifecycle: NSObject, UIApplicationDelegate {
    private var identifier: String {
        (Bundle.main.bundleIdentifier ?? "com.axsis.axforge.native") + ".inference.current"
    }
    private var registered = false
    private static let logKey = "AxForgeExecutionLog"
    static func log(_ message: String) {
        let defaults = UserDefaults.standard
        var lines = defaults.stringArray(forKey: logKey) ?? []
        lines.append("\(ISO8601DateFormatter().string(from: Date())) \(message)")
        defaults.set(Array(lines.suffix(200)), forKey: logKey)
    }
    static func executionLog() -> String {
        (UserDefaults.standard.stringArray(forKey: logKey) ?? []).joined(separator: "\n")
    }
    private var backgroundRequested = false
    private var active: UUID?
    private var expiring: UUID?
    private var totalUnits: Int64 = 0
    private var completedUnits: Int64 = 0
    private var progress: Progress?
    private var completeProcessing: ((Bool) -> Void)?

    static private(set) weak var shared: AxForgeLifecycle?

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        Self.shared = self
        Self.log("Runtime bundle=\(Bundle.main.bundleIdentifier ?? "missing"); permitted=\(Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") ?? "missing"); modes=\(Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") ?? "missing"); identifier=\(identifier)")
        restoreDownloads()
        return true
    }

    private func registerIfNeeded() {
        if #available(iOS 26.0, *), !registered {
            registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { [weak self] task in
                MainActor.assumeIsolated {
                    guard let self, let task = task as? BGContinuedProcessingTask, let id = self.active else {
                        task.setTaskCompleted(success: false)
                        return
                    }
                    task.progress.totalUnitCount = self.totalUnits
                    task.progress.completedUnitCount = self.completedUnits
                    Self.log("Background task actually started: \(id)")
                    self.progress = task.progress
                    self.completeProcessing = { task.setTaskCompleted(success: $0) }
                    task.expirationHandler = {
                        Task { @MainActor [weak self] in
                            guard let self, self.active == id else { return }
                            Self.log("Background expiration: \(id)")
                            self.expiring = id
                            await NativeInference.shared.pause(requestID: id, reason: "iOS ended background processing.")
                            if let saved = try? InferenceCheckpoint.read(), saved.request.id == id, saved.state == .paused {
                                self.notifyInterruption(id)
                            }
                            self.expiring = nil
                            self.finish(id, success: false)
                        }
                    }
                }
            }
        }
        Self.log("Background registration=\(registered); identifier=\(identifier)")
    }

    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        guard identifier == BackgroundModelTransfer.identifier else { completionHandler(); return }
        BackgroundModelTransfer.shared.attachEvents(completionHandler)
        restoreDownloads()
    }

    private func restoreDownloads() {
        Task {
            if let store = try? ModelStore.shared.get() { await store.resumeDownload() }
        }
    }

    func begin(_ id: UUID, totalUnits: Int, completedUnits: Int) -> String {
        Self.log("Begin \(id), saved tokens=\(completedUnits)/\(totalUnits)")
        active = id
        self.totalUnits = Int64(totalUnits)
        self.completedUnits = Int64(completedUnits)
        backgroundRequested = false
        Task {
            do {
                let allowed = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
                Self.log("Notification authorization: \(allowed)")
            } catch { Self.log("Notification authorization error: \(error)") }
        }
        registerIfNeeded()
        if #available(iOS 26.0, *), registered {
            let request = BGContinuedProcessingTaskRequest(identifier: identifier, title: "AxForge",
                                                           subtitle: "Generating with the fixed model")
            request.strategy = .fail
            do {
                try BGTaskScheduler.shared.submit(request)
                backgroundRequested = true
                Self.log("Background request accepted; awaiting handler")
                return "Generating… iOS background processing requested."
            } catch {
                let ns = error as NSError
                Self.log("Background submit rejected: \(ns.domain) code=\(ns.code) \(ns.localizedDescription)")
                return "Generating in foreground mode. iOS declined background processing: \(error.localizedDescription)"
            }
        }
        Self.log("Background unavailable; registered=\(registered)")
        return "Generating in foreground mode. Continued processing is unavailable."
    }

    func updateProgress(_ id: UUID, completedUnits: Int) {
        guard active == id else { return }
        self.completedUnits = max(self.completedUnits, Int64(completedUnits))
        progress?.completedUnitCount = self.completedUnits
    }

    func pauseForegroundFallback() {
        guard let id = active, !backgroundRequested else { return }
        Self.log("Foreground fallback interrupted at \(completedUnits)/\(totalUnits)")
        Task {
            await NativeInference.shared.pause(requestID: id, reason: "Foreground mode ended when the app moved to the background.")
            if let saved = try? InferenceCheckpoint.read(), saved.request.id == id, saved.state == .paused {
                Self.log("Paused checkpoint saved: \(saved.tokens.count) tokens")
                notifyInterruption(id)
            }
        }
    }

    func finish(_ id: UUID, success: Bool) {
        guard active == id, expiring != id else { return }
        Self.log("Finish \(id), success=\(success), tokens=\(completedUnits)")
        active = nil
        if #available(iOS 26.0, *), registered {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        }
        if success { progress?.completedUnitCount = totalUnits }
        completeProcessing?(success)
        completeProcessing = nil
        progress = nil
        if success {
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id.uuidString])
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id.uuidString])
        }
    }

    private func notifyInterruption(_ id: UUID) {
        let content = UNMutableNotificationContent()
        content.title = "AxForge"
        content.body = "AxForgeの処理が中断されました。アプリを開くと保存済みの地点から再開します。"
        content.sound = .default
        Task {
            do {
                try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id.uuidString, content: content, trigger: nil))
                Self.log("Interruption notification submitted: \(id)")
            } catch { Self.log("Notification submission failed: \(error)") }
        }
    }
}
