import BackgroundTasks
import UIKit
import UserNotifications

@MainActor
final class AxForgeLifecycle: NSObject, UIApplicationDelegate {
    private let identifier = "com.axsis.axforge.native.inference.current"
    private var registered = false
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
        if #available(iOS 26.0, *) {
            registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { [weak self] task in
                MainActor.assumeIsolated {
                    guard let self, let task = task as? BGContinuedProcessingTask, let id = self.active else {
                        task.setTaskCompleted(success: false)
                        return
                    }
                    task.progress.totalUnitCount = self.totalUnits
                    task.progress.completedUnitCount = self.completedUnits
                    self.progress = task.progress
                    self.completeProcessing = { task.setTaskCompleted(success: $0) }
                    task.expirationHandler = {
                        Task { @MainActor [weak self] in
                            guard let self, self.active == id else { return }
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
        restoreDownloads()
        return true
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
        active = id
        self.totalUnits = Int64(totalUnits)
        self.completedUnits = Int64(completedUnits)
        backgroundRequested = false
        Task {
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        }
        if #available(iOS 26.0, *), registered {
            let request = BGContinuedProcessingTaskRequest(identifier: identifier, title: "AxForge",
                                                           subtitle: "Generating with the fixed model")
            request.strategy = .fail
            do {
                try BGTaskScheduler.shared.submit(request)
                backgroundRequested = true
                return "Generating… iOS background processing requested."
            } catch {
                return "Generating in foreground mode. iOS declined background processing: \(error.localizedDescription)"
            }
        }
        return "Generating in foreground mode. Continued processing is unavailable."
    }

    func updateProgress(_ id: UUID, completedUnits: Int) {
        guard active == id else { return }
        self.completedUnits = max(self.completedUnits, Int64(completedUnits))
        progress?.completedUnitCount = self.completedUnits
    }

    func pauseForegroundFallback() {
        guard let id = active, !backgroundRequested else { return }
        Task { await NativeInference.shared.pause(requestID: id, reason: "Foreground mode ended when the app moved to the background.") }
    }

    func finish(_ id: UUID, success: Bool) {
        guard active == id, expiring != id else { return }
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
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id.uuidString, content: content, trigger: nil))
    }
}
