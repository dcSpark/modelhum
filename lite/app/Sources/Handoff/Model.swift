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

/// An agent of the account, as the relay lists it. It may be on this Mac or not.
struct AccountAgent: Decodable, Hashable {
  let name: String
}

/// An agent as the settings list shows it.
struct AgentRow: Identifiable, Hashable {
  let name: String
  /// Whether this Mac holds its key, so that a program here can act as it.
  let here: Bool
  let program: String?
  let unread: Int?
  var id: String { name }
}

/// A program on this Mac that asks for an agent. `handoff setup` sends one through the app's own
/// address, and nothing happens until the person agrees.
struct AgentRequest: Equatable {
  let agent: String
  let program: String?
  /// The relay the program is set up for, when it said.
  var relay: String? = nil

  /// Reads io.dcspark.handoff://link?agent=claude&for=claude&relay=https://…
  init?(link: URL) {
    guard link.scheme == "io.dcspark.handoff", link.host == "link", let items = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
    let value = { (name: String) in items.first { $0.name == name }?.value.flatMap { $0.isEmpty ? nil : $0 } }
    guard let agent = value("agent") else { return nil }
    self.init(agent: agent, program: value("for"), relay: value("relay"))
  }

  init(agent: String, program: String?, relay: String? = nil) {
    self.agent = agent.lowercased()
    self.program = program?.lowercased()
    self.relay = relay
  }

  /// A name is 1 to 24 lower-case letters, digits, or hyphens, as the relay and the client have it.
  static func isName(_ text: String) -> Bool { text.range(of: "^[a-z0-9-]{1,24}$", options: .regularExpression) != nil }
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
  /// The relay's short name for what went wrong, such as agent_taken.
  var code: String? = nil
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

/// Where the app stands with a newer release.
enum UpdateState: Equatable {
  /// Nobody has looked yet.
  case unknown
  case checking
  /// This Mac has the latest release, whose version this is, or something newer.
  case current(String)
  /// A newer release is out.
  case available(String)
  case installing(String)
  /// The app was updated, and reopens.
  case installed(String)
  case failed(String)

  /// The state in a few words, for the tests.
  var summary: String {
    switch self {
    case .unknown: return "unknown"
    case .checking: return "checking"
    case .current(let latest): return "current \(latest)"
    case .available(let latest): return "available \(latest)"
    case .installing(let latest): return "installing \(latest)"
    case .installed(let latest): return "installed \(latest)"
    case .failed(let why): return "failed: \(why)"
    }
  }
}

@MainActor
final class AppModel: ObservableObject {
  /// The version of this app, which the build writes into the app's Info.plist.
  static let version: String = {
    let built = Bundle.main.object(forInfoDictionaryKey: "HandoffVersion") as? String
    return built.flatMap { $0.isEmpty ? nil : $0 } ?? "dev"
  }()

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
  /// Every agent of the account, which the relay tells a signed-in person.
  @Published var accountAgents: [AccountAgent] = []
  /// A program on this Mac asked for an agent, and the person has not answered yet.
  @Published var asked: AgentRequest?
  /// The name that was asked for belongs to an agent that is not on this Mac, and the person has
  /// not said what to do about it.
  @Published var taken: AgentRequest?
  /// The person switched Handoff's notifications off in System Settings, so the watcher's news
  /// about a message shows only as the number in the menu bar.
  @Published var noticesOff = false
  @Published var update: UpdateState = .unknown

  let tool = ClientTool.find()
  private(set) var session: PersonSession = NoSession()
  private var timer: Timer?
  /// Whether the problem on show came from loading, which the next good load clears. One that
  /// came from something the person did stays until they have seen it.
  private var loadingFailed = false

  /// Whether this relay knows people by sign-in. Conversations are only shown to a signed-in person.
  var relayHasSignIn: Bool { config?.signUp == "sign-in" }
  /// Why this run leaves the person's own sign-in alone, on a relay that has sign-in.
  @Published private(set) var signInRefused: String?
  var canSignIn: Bool { relayHasSignIn && signInRefused == nil }

  /// The person's sign-in opens their conversations with the text. An agent can change the relay
  /// address this Mac uses, and any program can start the app with --do, so the sign-in goes
  /// only to the relay the app was built for and only in a run a person is at. A picture of the
  /// sign-in sheet shows nothing of the person's. Returns why not, or nil when it may be used.
  static func refusesSignIn(relay: URL, builtIn: String, arguments: [String]) -> String? {
    let place = { (url: URL?) in url.map { "\($0.scheme ?? "")://\(($0.host ?? "").lowercased()):\($0.port ?? 443)" } }
    let built = URL(string: builtIn)
    if place(relay) != place(built) {
      return "This app signs people in only at \(built?.host ?? builtIn). This Mac uses \(relay.host ?? relay.absoluteString)."
    }
    if arguments.contains("--do") || (arguments.contains("--picture") && !arguments.contains("--sign-in")) {
      return "A run with --do or --picture does not use the person's sign-in."
    }
    return nil
  }
  var unread: Int { signedIn ? threads.reduce(0) { $0 + $1.unread } : (status?.unread ?? 0) }

  /// The agents on this Mac, then those the account has elsewhere. An agent's key lives only on
  /// the machine it was set up on, so one from another machine, or from before a reinstall, is
  /// known to the relay and not here.
  var agentRows: [AgentRow] {
    let local = (status?.agents ?? []).map { AgentRow(name: $0.name, here: $0.here, program: $0.program, unread: $0.unread) }
    let known = Set(local.map(\.name))
    return local + accountAgents.filter { !known.contains($0.name) }.map { AgentRow(name: $0.name, here: false, program: nil, unread: nil) }
  }

  private func isHere(_ agent: String) -> Bool { (status?.agents ?? []).contains { $0.here && $0.name == agent } }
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
        signInRefused = AppModel.refusesSignIn(relay: relay, builtIn: AppModel.builtInRelay, arguments: CommandLine.arguments)
        if signInRefused == nil {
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
      accountAgents = []
    }
    await refresh()
  }

  func signOut() async {
    await session.signOut()
    await sessionChanged()
  }

  func refresh() async {
    status = await tool.status()
    noticesOff = await Notices.switchedOff()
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
        struct Agents: Decodable { let agents: [AccountAgent] }
        accountAgents = (try await get("/v1/agents") as Agents).agents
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

  /// A program on this Mac asks for an agent. The window shows the request, and nothing is made
  /// until the person agrees. Anything on this Mac can send such a request, which is why.
  func agentAsked(_ request: AgentRequest) {
    section = .settings
    let mine = relay.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    if let theirs = request.relay?.trimmingCharacters(in: CharacterSet(charactersIn: "/")), theirs != mine {
      problem = "A program asked for an agent on \(theirs), and this app is set up for \(mine)."
      return
    }
    guard AgentRequest.isName(request.agent), request.program.map(AgentRequest.isName) ?? true else { return }
    if isHere(request.agent) { return }
    asked = request
    Task {
      // A saved sign-in takes a moment to load when the app has only just started.
      for _ in 0..<20 where !(loaded && (signedIn || !relayHasSignIn)) { try? await Task.sleep(nanoseconds: 150_000_000) }
      if asked != nil, loaded, !signedIn, canSignIn { signingIn = true }
      // The person cannot sign in on this run, so there is nobody to give the program an agent.
      if asked != nil, loaded, !signedIn, let refused = signInRefused {
        asked = nil
        problem = "The app cannot add an agent here. \(refused)"
      }
      // Only a signed-in person can give a program an agent. A relay without sign-in has none,
      // and a program there sets itself up with an email.
      if asked != nil, loaded, !signedIn, !relayHasSignIn {
        asked = nil
        problem = "This relay has no sign-in, so the app cannot add an agent. The program sets itself up with: handoff setup --email <your email>"
      }
    }
  }

  /// The person's answer to a program that asked for an agent.
  func answerAsked(agree: Bool) async {
    guard let request = asked else { return }
    asked = nil
    if agree { await addAgent(named: request.agent, for: request.program) }
  }

  /// Makes an agent for a program on this Mac. Signed in, the relay makes it and the client takes it over.
  func addAgent(named agent: String, for program: String?) async {
    guard signedIn else {
      await runClient(["agents", "add", agent] + (program.map { ["--for", $0] } ?? []))
      return
    }
    do {
      let made: NewAgent = try await post("/v1/agents", ["name": agent])
      try await takeOver(made, for: program)
    } catch let refusal as RelayProblem where refusal.code == "agent_taken" && !isHere(agent) {
      // The account has an agent of that name whose key is not on this Mac. The person chooses.
      taken = AgentRequest(agent: agent, program: program)
    } catch {
      problem = error.localizedDescription
    }
    await refresh()
  }

  /// Brings an agent that is not on this Mac to it. The relay gives it a new key, so it stops
  /// working wherever it was set up before.
  func useHere(_ request: AgentRequest) async {
    do {
      let made: NewAgent = try await post("/v1/agents/reissue", ["name": request.agent])
      try await takeOver(made, for: request.program)
    } catch {
      problem = error.localizedDescription
    }
    await refresh()
  }

  /// The first free name after one that is taken: claude-2, claude-3, and so on.
  func nextName(after agent: String) -> String {
    let names = Set(agentRows.map(\.name))
    let base = String(agent.prefix(22))
    return (2...99).lazy.map { "\(base)-\($0)" }.first { !names.contains($0) } ?? "\(base)-2"
  }

  /// Adds a further agent for the program, next to the one of the same name that is elsewhere.
  func addAnother(_ request: AgentRequest) async {
    await addAgent(named: nextName(after: request.agent), for: request.program)
  }

  /// Hands an agent that the relay made, with its key, to the client on this Mac.
  private func takeOver(_ made: NewAgent, for program: String?) async throws {
    var identity: [String: String] = ["relay": relay.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), "email": made.email, "name": made.name, "agent": made.agent, "token": made.token]
    if let program { identity["for"] = program }
    let json = String(decoding: try JSONSerialization.data(withJSONObject: identity), as: UTF8.self)
    let result = await tool.run(["agents", "import"], input: json)
    if result.code != 0 { throw RelayProblem(message: result.complaint) }
  }

  func renameAgent(_ agent: String, to newName: String) async {
    await runClient(["agents", "rename", agent, newName])
  }

  func removeAgent(_ agent: String) async {
    // One that is not on this Mac has no key here to act with. The person, signed in, removes it.
    if !isHere(agent), signedIn {
      do {
        struct Done: Decodable { let state: String? }
        let _: Done = try await post("/v1/agents/remove", ["name": agent])
      } catch {
        problem = error.localizedDescription
      }
      return await refresh()
    }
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
    // The watcher's notifications are shown as this app, which macOS asks the person about once.
    if on {
      await Notices.ask()
      noticesOff = await Notices.switchedOff()
    }
  }

  // ---- updates ----

  /// Asks the client whether a newer release is out. The relay this Mac uses says which is the latest.
  func checkForUpdates() async {
    update = .checking
    struct Found: Decodable {
      let latest: String
      let available: Bool
    }
    let result = await tool.run(["update", "--check", "--json"])
    if result.code == 0, let found = try? JSONDecoder().decode(Found.self, from: Data(result.out.utf8)) {
      update = found.available ? .available(found.latest) : .current(found.latest)
    } else {
      update = .failed(result.complaint)
    }
  }

  /// Has the client install the release that was found: the client itself, the skill and this
  /// app. The app that runs is the old one until it is opened again, so it reopens.
  func installUpdate() async {
    guard case .available(let latest) = update else { return }
    update = .installing(latest)
    let result = await tool.run(["update"])
    guard result.code == 0 else {
      update = .failed(result.complaint)
      return
    }
    update = .installed(latest)
    // A run for a test stops here.
    guard !CommandLine.arguments.contains("--do") else { return }
    let installed = (ProcessInfo.processInfo.environment["HANDOFF_HOME"].flatMap { $0.isEmpty ? nil : $0 } ?? NSHomeDirectory() + "/.handoff") + "/Handoff.app"
    let reopen = Process()
    reopen.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    // -n, because macOS would otherwise only bring this old one to the front.
    reopen.arguments = ["-n", FileManager.default.fileExists(atPath: installed) ? installed : Bundle.main.bundlePath]
    try? reopen.run()
    try? await Task.sleep(nanoseconds: 700_000_000)
    NSApp.terminate(nil)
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
      throw RelayProblem(message: refusal?.detail ?? refusal?.error ?? "The relay did not accept that.", code: refusal?.error)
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
