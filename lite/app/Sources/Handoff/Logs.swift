// What the app keeps for whoever looks into a problem later, in ~/.handoff/logs (or
// $HANDOFF_HOME/logs). `handoff logs` prints it with the client's own log, and Settings exports it.
//
//   app.log          a line at launch, and one for each client command that failed
//   app-state.json   what the app last knew: the section on show, sign-in, setup, the last
//                    problem of each section and when, and the last refresh
//
// Nothing a message says goes in, and nothing secret: no title, no text, no token, no key.

import Foundation

enum AppLog {
  static let folder = (ProcessInfo.processInfo.environment["HANDOFF_HOME"].flatMap { $0.isEmpty ? nil : $0 } ?? NSHomeDirectory() + "/.handoff") + "/logs"
  /// The client runs on other threads, so lines are written one at a time.
  private static let queue = DispatchQueue(label: "io.dcspark.handoff.log")

  static func write(_ line: String) {
    let text = "\(Date().ISO8601Format()) \(line.split(whereSeparator: \.isNewline).joined(separator: " "))\n"
    queue.sync {
      let file = folder + "/app.log"
      let files = FileManager.default
      try? files.createDirectory(atPath: folder, withIntermediateDirectories: true)
      // Past about 1 MB the log moves to app.log.1, so that the two together stay small.
      if let size = (try? files.attributesOfItem(atPath: file))?[.size] as? Int, size > 1_000_000 {
        try? files.removeItem(atPath: file + ".1")
        try? files.moveItem(atPath: file, toPath: file + ".1")
      }
      if let handle = FileHandle(forWritingAtPath: file) {
        _ = try? handle.seekToEnd()
        try? handle.write(contentsOf: Data(text.utf8))
        try? handle.close()
      } else {
        try? Data(text.utf8).write(to: URL(fileURLWithPath: file))
      }
    }
  }

  static func saveState(_ state: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: state, options: [.prettyPrinted, .sortedKeys]) else { return }
    queue.sync {
      try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
      try? data.write(to: URL(fileURLWithPath: folder + "/app-state.json"), options: .atomic)
    }
  }
}
