import Foundation

/// Runs the handoff client that is installed on this Mac.
struct ClientTool {
  let command: [String]
  static let home = ProcessInfo.processInfo.environment["HANDOFF_HOME"].flatMap { $0.isEmpty ? nil : $0 } ?? NSHomeDirectory() + "/.handoff"

  /// The client next to this app's settings, or the one a test names.
  static func find() -> ClientTool {
    let environment = ProcessInfo.processInfo.environment
    if let named = environment["HANDOFF_BIN"], !named.isEmpty {
      // A test can name a runtime and a script, separated by a newline.
      return ClientTool(command: named.split(separator: "\n").map(String.init))
    }
    return ClientTool(command: [home + "/bin/handoff"])
  }
}
