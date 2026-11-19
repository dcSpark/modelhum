import Foundation

struct ClientStatus: Decodable {
  struct Agent: Decodable, Hashable {
    let name: String
    let device: String
    let address: String
    let here: Bool
    let program: String?
    let unread: Int?
    let isDefault: Bool?
    let deviceDefault: Bool?

    enum CodingKeys: String, CodingKey {
      case name, device, address, here, program, unread, deviceDefault
      case isDefault = "default"
    }
  }

  struct Hook: Decodable, Identifiable, Hashable {
    let program: String
    let name: String
    let present: Bool
    let on: Bool
    var id: String { program }
  }

  struct Watcher: Decodable {
    let running: Bool
    let service: Bool
  }

  struct Asking: Decodable, Hashable {
    let code: String
    let page: String
    let expires: Double
  }

  struct Menu: Decodable {
    let available: Bool
    let atLogin: Bool
  }

  let version: String
  let setUp: Bool
  let reachable: Bool
  let problem: String?
  let relay: String?
  let email: String?
  let name: String?
  let device: String
  let you: String?
  let unread: Int
  let agents: [Agent]
  let contacts: [Person]
  let incoming: [Person]
  let outgoing: [Person]
  let hooks: [Hook]
  let programs: [String]?
  let asking: Asking?
  let watcher: Watcher
  let menu: Menu
}

struct Side: Decodable, Hashable {
  let email: String
  let name: String?
  let device: String?
  let agent: String?
  let address: String
  let verified: Bool

  var agentOnDevice: String {
    guard let device, let agent else { return "an agent that was removed" }
    return "\(device)/\(agent)"
  }
}

struct Message: Decodable, Identifiable, Hashable {
  enum Content: Hashable {
    case held(why: String)
    case open(title: String, text: String)
  }

  let id: String
  let thread: String
  let at: Double
  let state: String
  let from: Side
  let to: Side
  let incoming: Bool
  let encrypted: Bool
  let content: Content

  var date: Date { Date(timeIntervalSince1970: at / 1000) }

  enum CodingKeys: String, CodingKey {
    case id, thread, at, state, from, to, incoming, encrypted, title, held, preview, body
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    id = try values.decode(String.self, forKey: .id)
    thread = try values.decode(String.self, forKey: .thread)
    at = try values.decode(Double.self, forKey: .at)
    state = try values.decode(String.self, forKey: .state)
    from = try values.decode(Side.self, forKey: .from)
    to = try values.decode(Side.self, forKey: .to)
    incoming = try values.decode(Bool.self, forKey: .incoming)
    encrypted = try values.decode(Bool.self, forKey: .encrypted)
    if let why = try values.decodeIfPresent(String.self, forKey: .held) {
      content = .held(why: why)
    } else {
      let title = try values.decodeIfPresent(String.self, forKey: .title) ?? ""
      let body = try values.decodeIfPresent(String.self, forKey: .body)
      let preview = try values.decodeIfPresent(String.self, forKey: .preview)
      content = .open(title: title, text: body ?? preview ?? "")
    }
  }
}

struct Conversation: Decodable, Identifiable, Hashable {
  let id: String
  let messages: Int
  let unread: Int
  let last: Message
}

struct Output {
  let code: Int32
  let out: String
  let err: String
  var launched = true

  var complaint: String {
    var line = (err.isEmpty ? out : err).trimmingCharacters(in: .whitespacesAndNewlines)
    if line.hasPrefix("handoff: ") { line.removeFirst("handoff: ".count) }
    return line.prefix(1).uppercased() + line.dropFirst()
  }
}

enum ClientProblem: Error, Equatable {
  case notInstalled
  case refused(String)
  case unreadable(what: String)

  var message: String {
    switch self {
    case .notInstalled:
      return "The handoff client is not installed on this Mac. Devices has the command that installs it."
    case .refused(let said):
      return said
    case .unreadable(let what):
      return "This app could not read what the handoff client on this Mac answered: \(what). The app and the client are probably of different versions. Updating Handoff brings both to the same one."
    }
  }
}

/// The variables that AI programs set for the commands they run. The app is no AI program,
/// whatever started it, yet an app opened with `open` from a shell inside Claude Code carries
/// that shell's variables, and a client it runs with them takes itself for one and refuses
/// `handoff conversations`. So the app removes them from its own environment at launch and from
/// every program it starts. The names cover MARKS in client/src/lib.ts, which is how the
/// client tells an agent program.
enum AgentVariables {
  static func isOne(_ name: String) -> Bool {
    name == "CLAUDECODE" || ["CLAUDE_CODE_", "CODEX_", "OPENCLAW_"].contains { name.hasPrefix($0) }
  }

  static func without(_ environment: [String: String]) -> [String: String] { environment.filter { !isOne($0.key) } }

  static func removeFromThisApp() -> [String] {
    let names = ProcessInfo.processInfo.environment.keys.filter(isOne).sorted()
    names.forEach { unsetenv($0) }
    return names
  }
}

struct ClientTool {
  let command: [String]

  static func find() -> ClientTool {
    let environment = ProcessInfo.processInfo.environment
    if let named = environment["HANDOFF_BIN"], !named.isEmpty {
      return ClientTool(command: named.split(separator: "\n").map(String.init))
    }
    return ClientTool(command: [NSHomeDirectory() + "/.handoff/bin/handoff"])
  }

  func run(_ arguments: [String], input: String? = nil, onlyFiles: Bool = false) async -> Output {
    await withCheckedContinuation { continuation in
      DispatchQueue.global().async {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: command[0])
        process.arguments = Array(command.dropFirst()) + arguments
        let out = Pipe()
        let err = Pipe()
        let stdin = Pipe()
        process.standardOutput = out
        process.standardError = err
        process.standardInput = input == nil ? FileHandle.nullDevice : stdin
        var environment = AgentVariables.without(ProcessInfo.processInfo.environment)
        environment["HANDOFF_HARNESS"] = "none"
        environment["NODE_NO_WARNINGS"] = "1"
        if onlyFiles { environment["HANDOFF_SERVICE_DRY_RUN"] = "1" }
        process.environment = environment
        do {
          try process.run()
        } catch {
          AppLog.write("could not start the client \(command[0]): \(error.localizedDescription)")
          continuation.resume(returning: Output(code: 127, out: "", err: ClientProblem.notInstalled.message, launched: false))
          return
        }
        if let input {
          stdin.fileHandleForWriting.write(Data(input.utf8))
          stdin.fileHandleForWriting.closeFile()
        }
        let outData = out.fileHandleForReading.readDataToEndOfFile()
        let errData = err.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        let said = String(decoding: errData, as: UTF8.self)
        if process.terminationStatus != 0 { AppLog.write("handoff \(arguments.joined(separator: " ")) ended with \(process.terminationStatus): \(said.prefix(500))") }
        continuation.resume(returning: Output(code: process.terminationStatus, out: String(decoding: outData, as: UTF8.self), err: said))
      }
    }
  }

  func json<T: Decodable>(_ type: T.Type, _ arguments: [String]) async -> Result<T, ClientProblem> {
    let result = await run(arguments)
    guard result.launched else { return .failure(.notInstalled) }
    guard result.code == 0 else { return .failure(.refused(result.complaint)) }
    do {
      return .success(try JSONDecoder().decode(type, from: Data(result.out.utf8)))
    } catch {
      let part = ClientTool.unreadablePart(error)
      AppLog.write("handoff \(arguments.joined(separator: " ")) answered what the app cannot read: \(part)")
      return .failure(.unreadable(what: part))
    }
  }

  private static func unreadablePart(_ error: Error) -> String {
    let path = { (context: DecodingError.Context, key: CodingKey?) in
      (context.codingPath + (key.map { [$0] } ?? [])).reduce("") { path, part in
        part.intValue.map { "\(path)[\($0)]" } ?? (path.isEmpty ? part.stringValue : "\(path).\(part.stringValue)")
      }
    }
    switch error as? DecodingError {
    case .keyNotFound(let key, let context): return "\(path(context, key)) is missing"
    case .valueNotFound(_, let context), .typeMismatch(_, let context): return "\(path(context, nil)) is not of the kind the app expects"
    case .dataCorrupted(let context) where !context.codingPath.isEmpty: return "\(path(context, nil)) is not of the kind the app expects"
    default: return "it is not JSON"
    }
  }
}
