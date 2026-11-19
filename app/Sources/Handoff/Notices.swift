import AppKit
import UserNotifications

enum Notices {
  static var live: Bool {
    let arguments = CommandLine.arguments
    let log = ProcessInfo.processInfo.environment["HANDOFF_NOTIFY_LOG"] ?? ""
    return Bundle.main.bundleIdentifier != nil && log.isEmpty && !arguments.contains("--do") && !arguments.contains("--picture")
  }

  static func show(_ text: String) -> Never {
    guard !text.isEmpty else { end(1, "usage: Handoff --notify <text>") }
    if let log = ProcessInfo.processInfo.environment["HANDOFF_NOTIFY_LOG"], !log.isEmpty {
      let line = Data((text + "\n").utf8)
      if let handle = FileHandle(forWritingAtPath: log) {
        handle.seekToEndOfFile()
        handle.write(line)
        try? handle.close()
      } else if (try? line.write(to: URL(fileURLWithPath: log))) == nil {
        end(2, "could not write \(log)")
      }
      end(0, "written to \(log)")
    }
    guard Bundle.main.bundleIdentifier != nil else { end(2, "this program is not inside the Handoff app, so it has no name to notify under") }

    // macOS lets an app show notifications, and a bare program not. This run is the app, with
    // nothing on show: no window, no item in the menu bar, and no place in the Dock.
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    let center = UNUserNotificationCenter.current()
    // macOS asks the person once whether Handoff may show notifications. The watcher is not
    // kept waiting for the answer.
    DispatchQueue.global().asyncAfter(deadline: .now() + 20) { end(2, "macOS has not answered yet") }
    center.getNotificationSettings { settings in
      switch settings.authorizationStatus {
      case .denied:
        end(0, "notifications for Handoff are switched off in System Settings")
      case .notDetermined:
        center.requestAuthorization(options: [.alert]) { granted, error in
          if granted { return post(text, to: center) }
          if let error { end(2, "macOS did not allow a notification: \(error.localizedDescription)") }
          center.getNotificationSettings { now in
            if now.authorizationStatus == .denied { end(0, "the person did not allow notifications for Handoff") }
            end(2, "the person has not answered macOS's question yet")
          }
        }
      default:
        post(text, to: center)
      }
    }
    app.run()
    exit(2)
  }

  private static func post(_ text: String, to center: UNUserNotificationCenter) {
    let content = UNMutableNotificationContent()
    content.title = "Handoff"
    content.body = text
    content.threadIdentifier = "messages"
    center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { error in
      if let error { end(2, "macOS did not take the notification: \(error.localizedDescription)") }
      end(0, "shown")
    }
  }

  private static func end(_ code: Int32, _ how: String) -> Never {
    AppDelegate.trace("notify: \(how)")
    FileHandle.standardError.write(Data((how + "\n").utf8))
    exit(code)
  }

  /// Starts hearing about clicks on notifications. Called before the app finishes starting, so
  /// that a click that opened the app is heard too.
  static func listen() {
    guard live else { return }
    UNUserNotificationCenter.current().delegate = Listener.shared
  }

  static func ask() async {
    guard live else { return }
    let center = UNUserNotificationCenter.current()
    guard await center.notificationSettings().authorizationStatus == .notDetermined else { return }
    _ = try? await center.requestAuthorization(options: [.alert])
  }

  static func switchedOff() async -> Bool {
    guard live else { return false }
    return await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied
  }

  static func openSettings() {
    let id = Bundle.main.bundleIdentifier ?? ""
    if let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(id)") { NSWorkspace.shared.open(url) }
  }

  final class Listener: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Listener()

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
      done([.banner, .list])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
      Task { @MainActor in
        AppDelegate.trace("a notification was clicked")
        AppDelegate.model.section = .conversations
        AppDelegate.showWindow()
        done()
        await AppDelegate.model.refresh()
      }
    }
  }
}
