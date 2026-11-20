// Desktop notifications, shown as the Handoff app.
//
// The watcher is the handoff client running in the background. When it learns of a new message
// it runs this app's program with --notify and the text. That run hands the notification to
// macOS and ends, without the app's window or its item in the menu bar. Because the program is
// the app's own, macOS shows the notification with the app's name and icon, lists it under
// Handoff in System Settings, and opens the app when the person clicks it.
//
// The client builds the text from counts and addresses. Nothing a sender wrote
// is in it.
//
// The running app shows notifications of its own too: one for each computer that asks to join
// with a line from Add an AI, which names the computer and the AI, as names go (rule A-11).

import AppKit
import UserNotifications

enum Notices {
  /// Whether this run may talk to macOS's notification service. A run for a test does not, and
  /// a program outside an app has no name to show a notification under.
  static var live: Bool {
    let arguments = CommandLine.arguments
    let log = ProcessInfo.processInfo.environment["HANDOFF_NOTIFY_LOG"] ?? ""
    return Bundle.main.bundleIdentifier != nil && log.isEmpty && !arguments.contains("--do") && !arguments.contains("--picture")
  }

  // ---- Handoff --notify <text> ----

  /// Shows one notification and ends the program. The exit code is 0 when macOS took the
  /// notification, and also when the person has switched Handoff's notifications off, which is
  /// theirs to decide. It is 2 when the notification could not be shown, and the watcher then
  /// shows it the way it does on a Mac without the app.
  static func show(_ text: String) -> Never {
    guard !text.isEmpty else { end(1, "usage: Handoff --notify <text>") }
    // Tests collect notifications in a file instead of showing them, as the client does.
    if let log = testLog {
      guard write(text, to: log) else { end(2, "could not write \(log)") }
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
          // Not allowed: either the person said no, or they have not answered.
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
    // Notifications about messages stack together in Notification Centre.
    content.threadIdentifier = "messages"
    center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { error in
      if let error { end(2, "macOS did not take the notification: \(error.localizedDescription)") }
      end(0, "shown")
    }
  }

  /// The file that a test names to collect notifications in, instead of showing them.
  private static var testLog: String? { ProcessInfo.processInfo.environment["HANDOFF_NOTIFY_LOG"].flatMap { $0.isEmpty ? nil : $0 } }

  private static func write(_ text: String, to log: String) -> Bool {
    let line = Data((text + "\n").utf8)
    guard let handle = FileHandle(forWritingAtPath: log) else { return (try? line.write(to: URL(fileURLWithPath: log))) != nil }
    handle.seekToEndOfFile()
    handle.write(line)
    try? handle.close()
    return true
  }

  /// Says on standard error how the run went, for a person who runs it by hand, and ends it.
  private static func end(_ code: Int32, _ how: String) -> Never {
    AppDelegate.trace("notify: \(how)")
    FileHandle.standardError.write(Data((how + "\n").utf8))
    exit(code)
  }

  // ---- in the running app ----

  /// Starts hearing about clicks on notifications. Called before the app finishes starting, so
  /// that a click that opened the app is heard too.
  static func listen() {
    guard live else { return }
    UNUserNotificationCenter.current().delegate = Listener.shared
  }

  /// Shows a notification from the running app, such as for a computer that asks to join, which
  /// opens the window on `section` when clicked. `id` names it, so it is shown once however often
  /// it is handed over. A test's file gets the text instead. Says whether it was handed over, or
  /// left out because the person switched Handoff's notifications off, which is theirs to decide.
  static func tell(_ text: String, id: String, opens section: Section) async -> Bool {
    if let log = testLog { return write(text, to: log) }
    guard live else { return false }
    let center = UNUserNotificationCenter.current()
    switch await center.notificationSettings().authorizationStatus {
    case .denied: return true
    case .notDetermined:
      guard (try? await center.requestAuthorization(options: [.alert])) == true else { return false }
    default: break
    }
    let content = UNMutableNotificationContent()
    content.title = "Handoff"
    content.body = text
    content.userInfo = ["section": section.rawValue]
    do {
      try await center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
      return true
    } catch {
      AppLog.write("macOS did not take a notification: \(error.localizedDescription)")
      return false
    }
  }

  /// Has macOS ask the person whether Handoff may show notifications, if it has not asked yet.
  static func ask() async {
    guard live else { return }
    let center = UNUserNotificationCenter.current()
    guard await center.notificationSettings().authorizationStatus == .notDetermined else { return }
    _ = try? await center.requestAuthorization(options: [.alert])
  }

  /// Whether the person switched Handoff's notifications off in System Settings.
  static func switchedOff() async -> Bool {
    guard live else { return false }
    return await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied
  }

  /// Opens the page of System Settings where Handoff's notifications are switched on and off.
  static func openSettings() {
    let id = Bundle.main.bundleIdentifier ?? ""
    if let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(id)") { NSWorkspace.shared.open(url) }
  }

  final class Listener: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Listener()

    /// A notification also shows while the app is in front. The window may be on another section.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
      done([.banner, .list])
    }

    /// The person clicked a notification: the window opens on the section it names, else on their
    /// channels, which is where a message is.
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
      let named = response.notification.request.content.userInfo["section"] as? String
      Task { @MainActor in
        AppDelegate.trace("a notification was clicked")
        AppDelegate.model.section = named.flatMap(Section.init(rawValue:)) ?? .channels
        AppDelegate.showWindow()
        done()
        await AppDelegate.model.refresh()
      }
    }
  }
}
