// Opening at login. `handoff menu install` writes a launchd definition to ~/Library/LaunchAgents
// that starts this app with --background at each login. macOS lists it in System Settings,
// General, Login Items, under Allow in the Background, where the person can switch it off. launchd
// then does not start it, and only that page switches it back on.

import AppKit
import ServiceManagement

enum LoginItem {
  /// The definition that `handoff menu install` writes, in the home that the client uses.
  static var definition: URL {
    let home = ProcessInfo.processInfo.environment["HOME"] ?? NSHomeDirectory()
    return URL(fileURLWithPath: home + "/Library/LaunchAgents/io.dcspark.handoff.menu.plist")
  }

  /// Handoff is set to open at login, and macOS keeps it from doing so until the person allows it.
  static var switchedOff: Bool {
    FileManager.default.fileExists(atPath: definition.path) && SMAppService.statusForLegacyPlist(at: definition) == .requiresApproval
  }

  static func openSettings() { SMAppService.openSystemSettingsLoginItems() }
}
