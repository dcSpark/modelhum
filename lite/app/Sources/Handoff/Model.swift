// What the app knows and how it finds out.
//
// Two sources. The relay, asked as the person who is signed in: their conversations with the
// text, their contacts, their agents. And the handoff client on this Mac, for what lives here:
// which agents are set up on this machine, the hooks, the watcher. Changes that touch this
// machine go through the client too, so its rules stay in one place.

import ClerkKit
import Foundation
import SwiftUI

// ---- what the relay says ------------------------------------------------------------------

struct RelayConfig: Decodable {
  struct Clerk: Decodable {
    let publishableKey: String?
    let issuer: String
  }

  struct Install: Decodable {
    let command: String
    let prompts: [InstallPrompt]
  }

  let version: String
  /// "sign-in" when people sign in to make an account, else "join-code" or "open".
  let signUp: String
  let clerk: Clerk?
  let install: Install?
}

struct InstallPrompt: Decodable, Identifiable, Hashable {
  let id: String
  let name: String
  let prompt: String
}

struct Party: Decodable, Hashable {
  let email: String
  let name: String?
  let agent: String?
  let verified: Bool?

  var address: String { agent.map { "\(email)/\($0)" } ?? email }
}

struct Message: Decodable, Identifiable, Hashable {
  let id: String
  let thread: String
  let kind: String
  let at: Double
  let from: Party
  let to: Party
  let state: String
  let title: String?
  let body: String?
  let preview: String?

  var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

struct ThreadSummary: Decodable, Identifiable, Hashable {
  let id: String
  let messages: Int
  let unread: Int
  let last: Message
}

struct ThreadDetail: Decodable {
  let id: String
  let messages: [Message]
}

struct Person: Decodable, Identifiable, Hashable {
  let email: String
  let name: String?
  let agents: [String]?
  let verified: Bool?
  var id: String { email }
}

struct ContactList: Decodable {
  var contacts: [Person]
  var incoming: [Person]
  var outgoing: [Person]
}

struct NewAgent: Decodable {
  let email: String
  let name: String
  let agent: String
  let token: String
}

// ---- what the client on this Mac says -----------------------------------------------------

struct ClientStatus: Decodable {
  struct Agent: Decodable, Identifiable, Hashable {
    let name: String
    let here: Bool
    let program: String?
    let unread: Int?
    var id: String { name }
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
  let you: String?
  let unread: Int?
  let agents: [Agent]
  let contacts: [Person]
  let incoming: [Person]
  let outgoing: [Person]
  let hooks: [Hook]
  let watcher: Watcher
  let menu: Menu
}

struct Output {
  let code: Int32
  let out: String
  let err: String

  /// What went wrong, as the client said it, without its own name in front.
  var complaint: String {
    var line = (err.isEmpty ? out : err).trimmingCharacters(in: .whitespacesAndNewlines)
    if line.hasPrefix("handoff: ") { line.removeFirst("handoff: ".count) }
    return line.prefix(1).uppercased() + line.dropFirst()
  }
}

/// Runs the handoff client that is installed on this Mac.
struct ClientTool {
  let command: [String]

  /// The client next to this app's settings, or the one a test names.
  static func find() -> ClientTool {
    let environment = ProcessInfo.processInfo.environment
    if let named = environment["HANDOFF_BIN"], !named.isEmpty {
      // A test can name a runtime and a script, separated by a newline.
      return ClientTool(command: named.split(separator: "\n").map(String.init))
    }
    return ClientTool(command: [NSHomeDirectory() + "/.handoff/bin/handoff"])
  }

  var isInstalled: Bool { FileManager.default.isExecutableFile(atPath: command[0]) }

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
        var environment = ProcessInfo.processInfo.environment
        // The app is neither Claude Code nor Codex, whatever it was started from.
        environment["HANDOFF_HARNESS"] = "none"
        environment["NODE_NO_WARNINGS"] = "1"
        // Changing "open at login" from inside the app only writes or removes the definition.
        if onlyFiles { environment["HANDOFF_SERVICE_DRY_RUN"] = "1" }
        process.environment = environment
        do {
          try process.run()
        } catch {
          continuation.resume(returning: Output(code: 127, out: "", err: "The handoff client is not installed on this Mac."))
          return
        }
        if let input {
          stdin.fileHandleForWriting.write(Data(input.utf8))
          stdin.fileHandleForWriting.closeFile()
        }
        let outData = out.fileHandleForReading.readDataToEndOfFile()
        let errData = err.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        continuation.resume(returning: Output(code: process.terminationStatus, out: String(decoding: outData, as: UTF8.self), err: String(decoding: errData, as: UTF8.self)))
      }
    }
  }

  func status() async -> ClientStatus? {
    let result = await run(["status", "--json"])
    guard result.code == 0 else { return nil }
    return try? JSONDecoder().decode(ClientStatus.self, from: Data(result.out.utf8))
  }
}

// ---- who is signed in ---------------------------------------------------------------------

/// Gives the relay proof of who the person is: a short-lived token from the sign-in service.
protocol PersonSession {
  var isSignedIn: Bool { get }
  func token() async throws -> String
  func signOut() async
}

struct NotSignedIn: Error {}

/// The person signed in with Clerk in this app.
struct ClerkSession: PersonSession {
  @MainActor var signedIn: Bool { Clerk.shared.user != nil }
  var isSignedIn: Bool { MainActor.assumeIsolated { signedIn } }

  func token() async throws -> String {
    guard let token = try await Clerk.shared.auth.getToken() else { throw NotSignedIn() }
    return token
  }

  func signOut() async {
    try? await Clerk.shared.auth.signOut()
  }
}

/// A token given from outside, which is how the tests stand in for a signed-in person.
struct GivenSession: PersonSession {
  let given: String
  var isSignedIn: Bool { true }
  func token() async throws -> String { given }
  func signOut() async {}
}

/// A relay without sign-in, or before anyone signed in.
struct NoSession: PersonSession {
  var isSignedIn: Bool { false }
  func token() async throws -> String { throw NotSignedIn() }
  func signOut() async {}
}

struct RelayProblem: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

// ---- the model ----------------------------------------------------------------------------

enum Section: String, CaseIterable, Identifiable {
  case conversations, connections, settings, install
  var id: String { rawValue }

  var title: String {
    switch self {
    case .conversations: "Conversations"
    case .connections: "Connections"
    case .settings: "Settings"
    case .install: "Install"
    }
  }

  var icon: String {
    switch self {
    case .conversations: IconSVG.conversations
    case .connections: IconSVG.connections
    case .settings: IconSVG.settings
    case .install: IconSVG.install
    }
  }
}

@MainActor
final class AppModel: ObservableObject {
  /// The relay the app was built for, which the build writes into the app's Info.plist.
  static let builtInRelay: String = {
    let built = Bundle.main.object(forInfoDictionaryKey: "HandoffRelay") as? String
    return built.flatMap { $0.isEmpty ? nil : $0 } ?? "https://handoff-relay.shinkai-testnet.workers.dev"
  }()

  @Published var section: Section = .conversations
  @Published var relay: URL
  @Published var config: RelayConfig?
  @Published var loaded = false
  @Published var signedIn = false
  @Published var email: String?
  @Published var name: String?
  @Published var threads: [ThreadSummary] = []
  @Published var selectedThread: String?
  @Published var messages: [Message] = []
  @Published var people = ContactList(contacts: [], incoming: [], outgoing: [])
  @Published var status: ClientStatus?
  @Published var problem: String?
  @Published var notice: String?
  /// Whether Clerk's sign-in is on show. Any "Sign in" button sets it.
  @Published var signingIn = false

  let tool = ClientTool.find()
  private(set) var session: PersonSession = NoSession()
  private var timer: Timer?
  /// Whether the problem on show came from loading, which the next good load clears. One that
  /// came from something the person did stays until they have seen it.
  private var loadingFailed = false

  /// Whether this relay knows people by sign-in. Conversations are only shown to a signed-in person.
  var relayHasSignIn: Bool { config?.signUp == "sign-in" }
  var unread: Int { signedIn ? threads.reduce(0) { $0 + $1.unread } : (status?.unread ?? 0) }
  var waiting: Int { people.incoming.count }

  init() {
    let environment = ProcessInfo.processInfo.environment
    relay = URL(string: environment["HANDOFF_RELAY"] ?? AppModel.builtInRelay)!
    if let given = environment["HANDOFF_APP_PERSON_TOKEN"], !given.isEmpty {
      session = GivenSession(given: given)
      signedIn = true
    }
  }

  func start() async {
    // A Mac that is already set up says which relay it uses.
    status = await tool.status()
    if ProcessInfo.processInfo.environment["HANDOFF_RELAY"] == nil, let known = status?.relay, let url = URL(string: known) { relay = url }
    do {
      let fetched: RelayConfig = try await get("/v1/config", person: false)
      config = fetched
      if !(session is GivenSession), let key = fetched.clerk?.publishableKey {
        // Clerk keeps its sign-in state in the keychain, under the app's name. The keychain ties
        // an entry to the program that made it, and a locally signed build is a new program
        // each time, so macOS would ask for permission on every build. A developer can name
        // another entry for a build with HANDOFF_KEYCHAIN_SERVICE.
        let service = ProcessInfo.processInfo.environment["HANDOFF_KEYCHAIN_SERVICE"]
        let keychain = service.flatMap { $0.isEmpty ? nil : Clerk.Options.KeychainConfig(service: $0) } ?? .init()
        // The app sends Clerk nothing beyond what signing in needs.
        Clerk.configure(publishableKey: key, options: .init(telemetryEnabled: false, keychainConfig: keychain))
        session = ClerkSession()
        signedIn = session.isSignedIn
      }
    } catch {
      problem = "The relay at \(relay.host ?? relay.absoluteString) could not be reached."
    }
    loaded = true
    await refresh()
    timer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in
      Task { @MainActor in await self?.refresh() }
    }
  }

  /// Called when Clerk's sign-in finishes, and when the person signs out.
  func sessionChanged() async {
    signedIn = session.isSignedIn
    if signedIn { signingIn = false }
    if !signedIn {
      threads = []
      messages = []
      selectedThread = nil
      email = nil
    }
    await refresh()
  }

  func signOut() async {
    await session.signOut()
    await sessionChanged()
  }

  func refresh() async {
    status = await tool.status()
    if signedIn {
      do {
        struct Profile: Decodable {
          let email: String
          let name: String
        }
        let profile: Profile = try await get("/v1/person")
        email = profile.email
        name = profile.name
        people = try await get("/v1/contacts")
        struct Threads: Decodable { let threads: [ThreadSummary] }
        threads = (try await get("/v1/person/threads") as Threads).threads
        if selectedThread == nil || !threads.contains(where: { $0.id == selectedThread }) { selectedThread = threads.first?.id }
        await loadThread()
        if loadingFailed {
          problem = nil
          loadingFailed = false
        }
      } catch {
        if problem == nil {
          problem = error.localizedDescription
          loadingFailed = true
        }
      }
    } else if let status {
      // Without sign-in, the client on this Mac is the only source, and it has no text of messages.
      email = status.email
      name = status.name
      people = ContactList(contacts: status.contacts, incoming: status.incoming, outgoing: status.outgoing)
    }
  }

  func loadThread() async {
    guard signedIn, let id = selectedThread else {
      messages = []
      return
    }
    if let detail: ThreadDetail = try? await get("/v1/person/threads/\(id)") { messages = detail.messages }
  }

  // ---- contacts ----

  func answer(_ person: Person, accept: Bool) async {
    await change(relayPath: "/v1/contacts/\(accept ? "accept" : "decline")", body: ["email": person.email], client: [accept ? "accept" : "decline", person.email])
  }

  func connect(_ address: String) async {
    await change(relayPath: "/v1/contacts", body: ["email": address], client: ["connect", address])
  }

  func remove(_ person: Person) async {
    await change(relayPath: "/v1/contacts/remove", body: ["email": person.email], client: ["remove", person.email])
  }

  // ---- agents ----

  /// Makes an agent for a program on this Mac. Signed in, the relay makes it and the client takes it over.
  func addAgent(named agent: String, for program: String?) async {
    guard signedIn else {
      await runClient(["agents", "add", agent] + (program.map { ["--for", $0] } ?? []))
      return
    }
    do {
      let made: NewAgent = try await post("/v1/agents", ["name": agent])
      var identity: [String: String] = ["relay": relay.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), "email": made.email, "name": made.name, "agent": made.agent, "token": made.token]
      if let program { identity["for"] = program }
      let json = String(decoding: try JSONSerialization.data(withJSONObject: identity), as: UTF8.self)
      let result = await tool.run(["agents", "import"], input: json)
      if result.code != 0 { problem = result.complaint }
    } catch {
      problem = error.localizedDescription
    }
    await refresh()
  }

  func renameAgent(_ agent: String, to newName: String) async {
    await runClient(["agents", "rename", agent, newName])
  }

  func removeAgent(_ agent: String) async {
    // An agent is removed by another one. For the agent the app acts as, that is another agent on this Mac.
    guard agent == status?.you else { return await runClient(["agents", "remove", agent]) }
    guard let other = status?.agents.first(where: { $0.here && $0.name != agent })?.name else {
      problem = "This is the only agent on this Mac. Add another one first, then remove this one."
      return
    }
    await runClient(["--as", other, "agents", "remove", agent])
  }

  // ---- notices ----

  func setHook(_ hook: ClientStatus.Hook, on: Bool) async {
    await runClient(["hooks", on ? "install" : "uninstall", "--only", hook.program])
    if on, hook.program == "codex" { notice = "Codex runs new or changed hooks only after you review them. Open Codex, run /hooks, and trust the two Handoff hooks." }
  }

  func setWatcher(on: Bool) async {
    await runClient(["watch", on ? "install" : "uninstall"])
  }

  func setOpenAtLogin(on: Bool) async {
    let result = await tool.run(["menu", on ? "install" : "uninstall"], onlyFiles: true)
    if result.code != 0 { problem = result.complaint }
    await refresh()
  }

  // ---- plumbing ----

  private func runClient(_ arguments: [String]) async {
    let result = await tool.run(arguments)
    if result.code != 0 { problem = result.complaint }
    await refresh()
  }

  /// A change that the relay takes from a signed-in person, and otherwise the client makes.
  private func change(relayPath: String, body: [String: String], client: [String]) async {
    if signedIn {
      do {
        struct Done: Decodable { let state: String? }
        let _: Done = try await post(relayPath, body)
      } catch {
        problem = error.localizedDescription
      }
      await refresh()
    } else {
      await runClient(client)
    }
  }

  private func request(_ path: String, method: String, body: [String: String]?, person: Bool) async throws -> Data {
    var request = URLRequest(url: relay.appendingPathComponent(path))
    request.httpMethod = method
    request.timeoutInterval = 20
    if person { request.setValue("Bearer \(try await session.token())", forHTTPHeaderField: "authorization") }
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "content-type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (data, response) = try await URLSession.shared.data(for: request)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      struct Refusal: Decodable {
        let error: String?
        let detail: String?
      }
      let refusal = try? JSONDecoder().decode(Refusal.self, from: data)
      throw RelayProblem(message: refusal?.detail ?? refusal?.error ?? "The relay did not accept that.")
    }
    return data
  }

  private func get<T: Decodable>(_ path: String, person: Bool = true) async throws -> T {
    try JSONDecoder().decode(T.self, from: try await request(path, method: "GET", body: nil, person: person))
  }

  private func post<T: Decodable>(_ path: String, _ body: [String: String]) async throws -> T {
    try JSONDecoder().decode(T.self, from: try await request(path, method: "POST", body: body, person: true))
  }
}
