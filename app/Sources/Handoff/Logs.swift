import Foundation

enum AppLog {
  static let folder = (ProcessInfo.processInfo.environment["HANDOFF_HOME"].flatMap { $0.isEmpty ? nil : $0 } ?? NSHomeDirectory() + "/.handoff") + "/logs"
  private static let queue = DispatchQueue(label: "io.dcspark.handoff.log")

  static func write(_ line: String) {
    let text = "\(Date().ISO8601Format()) \(line.split(whereSeparator: \.isNewline).joined(separator: " "))\n"
    queue.sync {
      let file = folder + "/app.log"
      let files = FileManager.default
      try? files.createDirectory(atPath: folder, withIntermediateDirectories: true)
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
