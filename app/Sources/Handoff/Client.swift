// What the handoff client on this Mac says, and how the app asks it.
//
// The client prints JSON for the app in two places. `handoff status --json` says how this Mac
// is set up, in the shape that the comment above Status in client/src/menu.ts gives.
// `handoff channels --json` gives this Mac's ends of channels, and the conversations of this
// Mac's agents, which only this Mac can decrypt, in the shape at the top of the client's
// channels command. The types here are those shapes, so a change to one is made in one place.

import Foundation

// ---- how this Mac is set up ---------------------------------------------------------------

struct ClientStatus: Decodable {
  /// One of the person's agents, on this Mac or on another device.
  struct Agent: Decodable, Hashable {
    let name: String
    let device: String
    let address: String
    /// Whether this Mac holds its key, so that a program here can act as it.
    let here: Bool
    let program: String?
    let unread: Int?
    /// Whether the person's email reaches it, and whether its device's address does. Both are
    /// nil when the client could not ask the relay.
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

  /// A request of this Mac that waits for the person to approve it on the relay's page.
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
  /// Whether this Mac has an agent.
  let setUp: Bool
  let reachable: Bool
  let problem: String?
  let relay: String?
  let email: String?
  let name: String?
  /// This Mac's device name. On a Mac that is not set up, the name it would take.
  let device: String
  /// Unread messages across this Mac's agents.
  let unread: Int
  let agents: [Agent]
  let contacts: [Person]
  let incoming: [Person]
  let outgoing: [Person]
  let hooks: [Hook]
  /// The AI programs on this Mac, whether or not they have an agent. Nil from a client before 0.5.3.
  let programs: [String]?
  /// The request that waits for the person, which `handoff status` finishes once they approve.
  let asking: Asking?
  let watcher: Watcher
  let menu: Menu
}

// ---- conversations ------------------------------------------------------------------------

/// The sender or the reader of a message. The device and the agent are nil, and the address is
/// the email, when the relay no longer knows the agent.
struct Side: Decodable, Hashable {
  let email: String
  let name: String?
  let device: String?
  let agent: String?
  let address: String
  let verified: Bool

  /// The agent without the email, for a message between the person's own agents.
  var agentOnDevice: String {
    guard let device, let agent else { return "an agent that was removed" }
    return "\(device)/\(agent)"
  }
}

struct Message: Decodable, Identifiable, Hashable {
  /// What the app may show of a message. A message that the client holds back has a reason and
  /// nothing that a sender wrote, so no view can show its text by mistake.
  enum Content: Hashable {
    case held(why: String)
    /// The title, and the text: all of it in one conversation, its first line in a list.
    case open(title: String, text: String)
  }

  let id: String
  let thread: String
  let at: Double
  /// queued, delivered, read, or undelivered.
  let state: String
  let from: Side
  let to: Side
  /// Whether it is for an agent on this Mac.
  let incoming: Bool
  /// False for a message from before Handoff encrypted messages, which the relay could read.
  let encrypted: Bool
  /// The version of Handoff that sent it, which its sender signed (rule P-23). Nil for a held one.
  let client: String?
  let content: Content

  var date: Date { Date(timeIntervalSince1970: at / 1000) }

  enum CodingKeys: String, CodingKey {
    case id, thread, at, state, from, to, incoming, encrypted, client, title, held, preview, body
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
    client = try values.decodeIfPresent(String.self, forKey: .client)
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
  /// The messages for this Mac's agents that they have not read.
  let unread: Int
  /// A channel that an agent on this Mac holds an end of (rule A-21).
  let channel: Bool
  /// When its first message that this Mac knows was sent, in milliseconds.
  let started: Double
  let last: Message

  var startedDate: Date { Date(timeIntervalSince1970: started / 1000) }
}

/// The version of Handoff on one of the computers that sent a message here: the one that its
/// newest message carries (rule P-23).
struct ClientVersion: Decodable, Hashable {
  /// The computer's address: email/device.
  let device: String
  let client: String
  /// When that message was sent, in milliseconds.
  let at: Double
}

/// Whether the version `version` of Handoff is older than `than`. A build from source ("dev")
/// is older than nothing, and nothing is older than it.
func isOlder(_ version: String, than: String) -> Bool {
  let parts = { (v: String) -> [Int]? in
    let numbers = v.split(separator: "-").first?.split(separator: ".").map { Int($0) } ?? []
    return numbers.count == 3 && numbers.allSatisfy { $0 != nil } ? numbers.compactMap { $0 } : nil
  }
  guard let a = parts(version), let b = parts(than) else { return false }
  return a.lexicographicallyPrecedes(b)
}

// ---- channels -----------------------------------------------------------------------------

/// One of this Mac's ends of a channel (rule A-21). A channel with both ends on this Mac comes
/// twice, once for each agent.
struct ChannelEnd: Decodable, Identifiable, Hashable {
  /// The channel's id, which is the thread id of its conversation once it has messages.
  let id: String
  /// This Mac's agent that holds this end, and its full address: email/device/agent.
  let agent: String
  let address: String
  /// The other end's full address. Nil while it waits for the other side to connect.
  let peer: String?
  /// "opened" when this end opened the channel (create-channel-here), "joined" when it connected
  /// to one (connect-to-channel).
  let role: String
  /// When this end was made, in milliseconds.
  let opened: Double
  /// When the relay closes the channel, in milliseconds. In the past once it is closed, and nil
  /// while no close is set.
  let closesAt: Double?
  let closed: Bool
  /// The line that connects another AI session, while the channel waits for it.
  let line: String?

  var openedHere: Bool { role == "opened" }
}

// ---- asking the client --------------------------------------------------------------------

struct Output {
  let code: Int32
  let out: String
  let err: String
  /// False when there was no client to run.
  var launched = true

  /// What went wrong, as the client said it, without its own name in front.
  var complaint: String {
    var line = (err.isEmpty ? out : err).trimmingCharacters(in: .whitespacesAndNewlines)
    if line.hasPrefix("handoff: ") { line.removeFirst("handoff: ".count) }
    return line.prefix(1).uppercased() + line.dropFirst()
  }
}

/// Why the client gave no answer that the app can use. The three are told apart because the
/// person does something different about each.
enum ClientProblem: Error, Equatable {
  case notInstalled
  /// The client ran and refused, and this is what it said.
  case refused(String)
  /// The client answered, and not in the form this app reads. `what` names the part.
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
/// `handoff channels`. So the app removes them from its own environment at launch and from
/// every program it starts. The names cover MARKS in client/src/lib.ts, which is how the
/// client tells an agent program.
enum AgentVariables {
  static func isOne(_ name: String) -> Bool {
    name == "CLAUDECODE" || ["CLAUDE_CODE_", "CODEX_", "OPENCLAW_"].contains { name.hasPrefix($0) }
  }

  static func without(_ environment: [String: String]) -> [String: String] { environment.filter { !isOne($0.key) } }

  /// Removes them from this process, and gives the names of those it removed.
  static func removeFromThisApp() -> [String] {
    let names = ProcessInfo.processInfo.environment.keys.filter(isOne).sorted()
    names.forEach { unsetenv($0) }
    return names
  }
}

extension ClientTool {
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
        // The app is neither Claude Code nor Codex, whatever it was started from. The client
        // acts as no program's agent, and `handoff channels`, which refuses inside an agent
        // program, sees none of their variables.
        environment["HANDOFF_HARNESS"] = "none"
        environment["NODE_NO_WARNINGS"] = "1"
        // Changing "open at login" from inside the app only writes or removes the definition.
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
        // What it printed on standard output is left out of the log: that is where message text goes.
        if process.terminationStatus != 0 { AppLog.write("handoff \(arguments.joined(separator: " ")) ended with \(process.terminationStatus): \(said.prefix(500))") }
        continuation.resume(returning: Output(code: process.terminationStatus, out: String(decoding: outData, as: UTF8.self), err: said))
      }
    }
  }

  /// Runs a command that prints JSON for the app, and reads the answer as `type`.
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

  /// Which part of an answer could not be read, such as "agents[0].device is missing".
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
