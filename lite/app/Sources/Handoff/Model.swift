// What the app knows and how it finds out.
//
// Two sources. The handoff client on this Mac, for what lives here: its device, the agents that
// are set up on it, the hooks, the watcher, and the conversations of those agents. Only this
// Mac holds the keys that open their messages, so the relay has no text to give (rule P-13 in
// lite/spec/privacy.md). Client.swift has what the client says. And the relay, asked as the
// person who is signed in: their contacts, and their agents on every device. Changes that touch
// this machine go through the client, so its rules stay in one place.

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

/// One of a person's agents, as the relay lists it and as the client lists a contact's.
struct AgentAddress: Decodable, Hashable {
  let device: String
  let agent: String
  /// The full address: email/device/agent.
  let address: String
  /// Whether the person's email reaches it, and whether its device's address does.
  let isDefault: Bool
  let deviceDefault: Bool

  enum CodingKeys: String, CodingKey {
    case device, agent, address, deviceDefault
    case isDefault = "default"
  }
}

struct Person: Decodable, Identifiable, Hashable {
  let email: String
  let name: String?
  let agents: [AgentAddress]?
  let verified: Bool?
  var id: String { email }
}

struct ContactList: Decodable {
  var contacts: [Person]
  var incoming: [Person]
  var outgoing: [Person]
}

/// What the relay answers when it makes an agent or gives one a new token. Where the agent is,
/// the client asks the relay itself when it takes the agent over.
struct NewAgent: Decodable {
  let email: String
  let name: String
  let token: String
}

/// An agent as the settings list shows it.
struct AgentRow: Identifiable, Hashable {
  let device: String
  let name: String
  let address: String
  /// Whether this Mac holds its key, so that a program here can act as it.
  let here: Bool
  let program: String?
  let unread: Int?
  /// Whether the person's email reaches it, and whether its device's address does. Both are nil
  /// when the relay could not be asked.
  let isDefault: Bool?
  let deviceDefault: Bool?
  var id: String { address }

  /// How the client's commands name an agent on any device.
  var onDevice: String { "\(device)/\(name)" }
}

/// A device with its agents, as the settings list groups them.
struct DeviceGroup: Identifiable, Hashable {
  let name: String
  /// Whether it is this Mac, which is so once this Mac holds an agent on it.
  let thisMac: Bool
  let agents: [AgentRow]
  var id: String { name }
}

/// Which of the two short addresses an agent is made the default of (rule A-7).
enum DefaultOf {
  /// The person's email.
  case identity
  /// The email with the agent's device.
  case device
}

/// A program on this Mac that asks for an agent. `handoff setup` sends one through the app's own
/// address, and nothing happens until the person agrees.
struct AgentRequest: Equatable {
  let agent: String
  let program: String?
  /// The device the agent is to be on, when the request names one. Otherwise it is the device
  /// that the client reports for this Mac.
  var device: String? = nil
  /// The relay the program is set up for, when it said.
  var relay: String? = nil

  /// Reads io.dcspark.handoff://link?agent=claude&for=claude&relay=https://…&device=studio
  init?(link: URL) {
    guard link.scheme == "io.dcspark.handoff", link.host == "link", let items = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
    let value = { (name: String) in items.first { $0.name == name }?.value.flatMap { $0.isEmpty ? nil : $0 } }
    guard let agent = value("agent") else { return nil }
    self.init(agent: agent, program: value("for"), device: value("device"), relay: value("relay"))
  }

  init(agent: String, program: String?, device: String? = nil, relay: String? = nil) {
    self.agent = agent.lowercased()
    self.program = program?.lowercased()
    self.device = device?.lowercased()
    self.relay = relay
  }

  /// A device's name and an agent's name are each 1 to 24 lower-case letters, digits, or hyphens, as the relay and the client have it.
  static func isName(_ text: String) -> Bool { text.range(of: "^[a-z0-9-]{1,24}$", options: .regularExpression) != nil }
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
  /// The conversations of this Mac's agents, newest first, as the client decrypted them.
  @Published var conversations: [Conversation] = []
  @Published var selectedThread: String?
  @Published var messages: [Message] = []
  /// Why the client could not give the conversations, when it could not.
  @Published var conversationsProblem: String?
  @Published var people = ContactList(contacts: [], incoming: [], outgoing: [])
  @Published var status: ClientStatus?
  /// Why there is no status, when the client gave none.
  @Published var clientProblem: ClientProblem?
  @Published var problem: String?
  @Published var notice: String?
  /// Whether Clerk's sign-in is on show. Any "Sign in" button sets it.
  @Published var signingIn = false
  /// Every agent of the account, which the relay tells a signed-in person.
  @Published var accountAgents: [AgentAddress] = []
  /// A program on this Mac asked for an agent, and the person has not answered yet.
  @Published var asked: AgentRequest?
  /// The agent that was asked for is on this Mac's device already, and this Mac holds no key for
  /// it, as after Handoff was set up again here. The person has not said whether to use it here.
  @Published var lost: AgentRequest?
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

  /// Whether this relay knows people by sign-in.
  var relayHasSignIn: Bool { config?.signUp == "sign-in" }
  /// Why this run leaves the person's own sign-in alone, on a relay that has sign-in.
  @Published private(set) var signInRefused: String?
  var canSignIn: Bool { relayHasSignIn && signInRefused == nil }

  /// The person's sign-in adds and removes their agents and contacts, and gives an agent a new
  /// token. An agent can change the relay address this Mac uses, and any program can start the
  /// app with --do, so the sign-in goes only to the relay the app was built for and only in a
  /// run a person is at. A picture of the sign-in sheet shows nothing of the person's. Returns
  /// why not, or nil when it may be used.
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
  /// What this Mac's agents have not read, as the client counts it.
  var unread: Int { status?.unread ?? 0 }

  /// Every agent of the person. The client lists them all once this Mac has an agent. Before
  /// that, a signed-in person's come from the relay. An agent's key lives only on the machine
  /// it was set up on, so one on another device, or from before this Mac was set up again, is
  /// known to the relay and not here.
  var agentRows: [AgentRow] {
    let local = (status?.agents ?? []).map { AgentRow(device: $0.device, name: $0.name, address: $0.address, here: $0.here, program: $0.program, unread: $0.unread, isDefault: $0.isDefault, deviceDefault: $0.deviceDefault) }
    let known = Set(local.map(\.address))
    return local + accountAgents.filter { !known.contains($0.address) }.map { AgentRow(device: $0.device, name: $0.agent, address: $0.address, here: false, program: nil, unread: nil, isDefault: $0.isDefault, deviceDefault: $0.deviceDefault) }
  }

  /// The agents by device, with this Mac's device first.
  var devices: [DeviceGroup] {
    let mine = status?.setUp == true ? status?.device : nil
    let byDevice = Dictionary(grouping: agentRows, by: \.device)
    return byDevice.keys.sorted { $0 == mine || ($1 != mine && $0 < $1) }.map { DeviceGroup(name: $0, thisMac: $0 == mine, agents: byDevice[$0] ?? []) }
  }

  /// Whether this Mac holds an agent, which is what the client needs to act for the person.
  var hasAgentHere: Bool { (status?.agents ?? []).contains(where: \.here) }
  private func isHere(_ agent: String) -> Bool { (status?.agents ?? []).contains { $0.here && $0.name == agent } }
  var waiting: Int { people.incoming.count }

  /// The full address that the agent a program asks for has.
  func address(of request: AgentRequest) -> String {
    "\(email ?? "you")/\(request.device ?? status?.device ?? "this Mac")/\(request.agent)"
  }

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
    await readStatus()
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
      email = nil
      accountAgents = []
    }
    await refresh()
  }

  func signOut() async {
    await session.signOut()
    await sessionChanged()
  }

  /// Asks the client how this Mac is set up. A client that gives no answer leaves no status,
  /// and the reason is kept, so that an answer the app cannot read is not shown as no client.
  private func readStatus() async {
    switch await tool.json(ClientStatus.self, ["status", "--json"]) {
    case .success(let read):
      status = read
      clientProblem = nil
    case .failure(let why):
      status = nil
      clientProblem = why
    }
  }

  func refresh() async {
    await readStatus()
    noticesOff = await Notices.switchedOff()
    if signedIn {
      do {
        struct Profile: Decodable {
          let email: String
          let name: String
          let agents: [AgentAddress]
        }
        let profile: Profile = try await get("/v1/person")
        email = profile.email
        name = profile.name
        accountAgents = profile.agents
        people = try await get("/v1/contacts")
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
      // Without sign-in, the client on this Mac is the only source.
      email = status.email
      name = status.name
      people = ContactList(contacts: status.contacts, incoming: status.incoming, outgoing: status.outgoing)
    }
    await loadConversations()
  }

  // ---- conversations ----

  /// Reads the conversations of this Mac's agents from the client, which decrypts them. It needs
  /// no sign-in, and a Mac without an agent has none. When the client cannot give them, what was
  /// on show stays, with the reason.
  func loadConversations() async {
    guard hasAgentHere else {
      conversations = []
      messages = []
      selectedThread = nil
      conversationsProblem = nil
      return
    }
    struct Listed: Decodable { let conversations: [Conversation] }
    switch await tool.json(Listed.self, ["conversations", "--json"]) {
    case .success(let listed):
      conversations = listed.conversations
      conversationsProblem = nil
    case .failure(let why):
      conversationsProblem = why.message
      return
    }
    if selectedThread == nil || !conversations.contains(where: { $0.id == selectedThread }) { selectedThread = conversations.first?.id }
    await loadThread()
  }

  /// Reads the messages of the conversation that is selected.
  func loadThread() async {
    guard let id = selectedThread else {
      messages = []
      return
    }
    struct Detail: Decodable { let messages: [Message] }
    let answer = await tool.json(Detail.self, ["conversations", id, "--json"])
    // The person may have selected another conversation while the client was asked.
    guard selectedThread == id else { return }
    switch answer {
    case .success(let detail):
      messages = detail.messages
    case .failure(let why):
      messages = []
      conversationsProblem = why.message
    }
  }

  func select(_ conversation: Conversation) async {
    selectedThread = conversation.id
    await loadThread()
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
    guard AgentRequest.isName(request.agent), request.program.map(AgentRequest.isName) ?? true, request.device.map(AgentRequest.isName) ?? true else { return }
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
    if agree { await addAgent(request) }
  }

  /// The device that an agent for a program on this Mac is on: the one the request names, else
  /// the one the client reports. A Mac that has agents is one device already. The client takes
  /// over no agent of another device, so none is made or given a new token there. Says why and
  /// returns nil when there is no such device.
  private func device(for request: AgentRequest) -> String? {
    guard let status else {
      problem = (clientProblem ?? .notInstalled).message
      return nil
    }
    let device = request.device ?? status.device
    if status.setUp, device != status.device {
      problem = "A program asked for an agent on the device \(device), and this Mac is the device \(status.device). To give this Mac that name, rename its device in Settings."
      return nil
    }
    return device
  }

  /// Makes an agent for a program on this Mac. Signed in, the relay makes it on this Mac's
  /// device and the client takes it over.
  func addAgent(_ request: AgentRequest) async {
    guard let device = device(for: request) else { return }
    guard signedIn else {
      await runClient(["agents", "add", request.agent] + (request.program.map { ["--for", $0] } ?? []))
      return
    }
    do {
      let made: NewAgent = try await post("/v1/agents", ["device": device, "agent": request.agent])
      try await takeOver(made, for: request.program)
    } catch let refusal as RelayProblem where refusal.code == "agent_taken" && !isHere(request.agent) {
      // The device has that agent, and its key is not on this Mac. The same name on another
      // device is no clash, so this is the one case in which the person chooses.
      lost = AgentRequest(agent: request.agent, program: request.program, device: device)
    } catch {
      problem = error.localizedDescription
    }
    await refresh()
  }

  /// Brings an agent of this Mac's device, whose key this Mac lost, back to it. The relay gives
  /// it a new token, and the client makes new keys in place of the lost ones (rule P-12).
  func useHere(_ request: AgentRequest) async {
    guard let device = device(for: request) else { return }
    do {
      let made: NewAgent = try await post("/v1/agents/reissue", ["device": device, "agent": request.agent])
      try await takeOver(made, for: request.program)
    } catch {
      problem = error.localizedDescription
    }
    await refresh()
  }

  /// Hands an agent that the relay made to the client on this Mac, which asks the relay where
  /// the agent is and makes its keys. The token goes on stdin, so no command line shows it.
  private func takeOver(_ made: NewAgent, for program: String?) async throws {
    var identity: [String: String] = ["relay": relay.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), "email": made.email, "name": made.name, "token": made.token]
    if let program { identity["for"] = program }
    let json = String(decoding: try JSONSerialization.data(withJSONObject: identity), as: UTF8.self)
    let result = await tool.run(["agents", "import"], input: json)
    if result.code != 0 { throw RelayProblem(message: result.complaint) }
  }

  func renameAgent(_ agent: AgentRow, to newName: String) async {
    await runClient(["agents", "rename", agent.onDevice, newName])
  }

  func removeAgent(_ agent: AgentRow) async {
    // One that is not on this Mac has no key here to act with. The person, signed in, removes it.
    if !agent.here, signedIn {
      do {
        struct Done: Decodable { let state: String? }
        let _: Done = try await post("/v1/agents/remove", ["device": agent.device, "agent": agent.name])
      } catch {
        problem = error.localizedDescription
      }
      return await refresh()
    }
    // An agent is removed by another one. For the agent the app acts as, that is another agent on this Mac.
    guard agent.here, agent.name == status?.you else { return await runClient(["agents", "remove", agent.onDevice]) }
    guard let other = status?.agents.first(where: { $0.here && $0.name != agent.name })?.name else {
      problem = "This is the only agent on this Mac. Add another one first, then remove this one."
      return
    }
    await runClient(["--as", other, "agents", "remove", agent.onDevice])
  }

  /// Makes an agent the one that the person's email reaches, or the one that its device's
  /// address reaches. Messages that were sent before stay with the agent they were sent to.
  func makeDefault(_ agent: AgentRow, of short: DefaultOf) async {
    await runClient([short == .identity ? "agents" : "devices", "default", agent.onDevice])
  }

  // ---- devices ----

  /// Renames a device. The full addresses of its agents change with it (rule A-12).
  func renameDevice(_ device: String, to newName: String) async {
    await runClient(["devices", "rename", device, newName])
  }

  /// Removes a device with its agents. The client refuses this for the device of this Mac.
  func removeDevice(_ device: String) async {
    await runClient(["devices", "remove", device])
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
