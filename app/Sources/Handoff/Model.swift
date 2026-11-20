// What the app knows and how it finds out.
//
// Two sources. The handoff client on this Mac, for what lives here: its device, the agents that
// are set up on it, the hooks, the watcher, their channels, and their conversations. Only this
// Mac holds the keys that open their messages, so the relay has no text to give (rule P-13 in
// spec/privacy.md). Client.swift has what the client says. And the relay, asked as the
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

/// The invite that the client on this Mac made for the line in Add an AI (rule A-13), as
/// `handoff agents invite --json` gives it. The token holds a secret that never reaches the
/// relay, and the fingerprint of the keys of the agent here that approves the computer that
/// uses it. The relay knows the invite by its id.
struct InviteCode: Decodable {
  let token: String
  let id: String
  let expires: Double?
}

/// A computer that asks to join the person's account with a line from Add an AI, and waits for
/// the person to approve it (rule A-13), as `handoff agents joins --json` lists it.
struct JoinRequest: Decodable, Identifiable, Hashable {
  let id: String
  /// The computer it becomes, and the agent its AI gets there.
  let device: String
  let agent: String
  let program: String?
  /// The short code of the new agent's keys, as `handoff contacts verify` shows codes.
  let keyCode: String?
  /// The id of the invite whose line it used.
  let invite: String
  /// When it asked, and when it runs out, in milliseconds.
  let asked: Double
  let expires: Double
  /// Whether it proves that it holds the line: true when it does, false when it does not, so it
  /// may not be the person's AI, and nil when the line was made on another computer, which is
  /// where it is approved.
  let verified: Bool?

  /// What it joins as: "Grok", or "scout (Grok)" for an AI that the line named.
  var joinsAs: String {
    let ai = aiName(program: program, agent: agent)
    return program == nil || agent == program || ai == agent ? ai : "\(agent) (\(ai))"
  }
}

/// An invite code that waits to be used, as the relay lists it. The code itself is not kept.
struct WaitingCode: Decodable, Identifiable, Hashable {
  let id: String
  let device: String?
  let expires: Double?
  let made: Double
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

/// A device with its agents, as Devices lists them.
struct DeviceGroup: Identifiable, Hashable {
  let name: String
  /// Whether it is this Mac, which is so once this Mac holds an agent on it.
  let thisMac: Bool
  let agents: [AgentRow]
  var id: String { name }
}

/// What this Mac's request asks for, as the relay shows it to the signed-in person (rule A-18):
/// the computer it becomes, and an agent for each AI program found here.
struct LinkRequest: Decodable, Equatable {
  struct Asked: Decodable, Equatable, Identifiable {
    let agent: String
    let program: String?
    let address: String
    var id: String { agent }
  }

  /// The computer's address that the person approves.
  let address: String
  /// The computer's name, and the one it asked for, which differ when another machine has that name.
  let device: String
  let asked: String
  let agents: [Asked]
  let maxAgents: Int?

  var selectionLimit: Int { maxAgents ?? agents.count }
}

/// A machine's request on show in Devices, with the AIs the person has ticked: this Mac's, or
/// another computer's that the person entered the code of.
struct PendingApproval: Equatable {
  let code: String
  let request: LinkRequest
  var ticked: Set<String>
  let thisMac: Bool

  var canApprove: Bool { !ticked.isEmpty && ticked.count <= request.selectionLimit }
}

/// Which of the two short addresses an agent is made the default of (rule A-7).
enum DefaultOf {
  /// The person's email.
  case identity
  /// The email with the agent's device.
  case device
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
  case channels, devices, people, settings
  var id: String { rawValue }

  var title: String {
    switch self {
    case .channels: "Channels"
    case .devices: "Devices"
    case .people: "People"
    case .settings: "Settings"
    }
  }

  var icon: String {
    switch self {
    case .channels: IconSVG.conversations
    case .devices: IconSVG.devices
    case .people: IconSVG.person
    case .settings: IconSVG.settings
    }
  }
}

/// What Devices shows over itself. One at a time, so two can never be on show together.
enum DevicesSheet: String {
  /// How another computer joins, and the AIs on this Mac that have no agent yet.
  case addDevice
  /// Another computer's request, whose code the person entered.
  case approve
  /// The line that gives any AI the skill and its own agent, on the computer on show.
  case addAI
}

/// A step of the setup screen, in the order of the relay's page.
enum OnboardingStep: String, CaseIterable {
  case signIn, thisMac, otherComputers, people

  var title: String {
    switch self {
    case .signIn: "Sign in"
    case .thisMac: "Set up this Mac"
    case .otherComputers: "Your other computers"
    case .people: "People"
    }
  }
}

/// Where a step of the setup screen stands.
enum StepState: String {
  case done, current, later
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

  @Published var section: Section = .channels { didSet { saveState() } }
  @Published var relay: URL
  @Published var config: RelayConfig?
  @Published var loaded = false
  @Published var signedIn = false
  @Published var email: String?
  @Published var name: String?
  /// The conversations of this Mac's agents, newest first, as the client decrypted them.
  @Published var conversations: [Conversation] = []
  /// This Mac's ends of channels, newest first. A channel with both ends here has two.
  @Published var channels: [ChannelEnd] = []
  /// The version of Handoff on each computer that a message here came from (rule P-23).
  @Published var clients: [ClientVersion] = []
  /// The channel or the conversation on show. A channel's id is the thread id of its conversation.
  @Published var selectedThread: String?
  /// The messages of the one on show, oldest first, with all of their text.
  @Published var messages: [Message] = []
  /// Why the client could not give the channels and conversations, when it could not.
  @Published var channelsProblem: String? { didSet { noted(channelsProblem, in: .channels) } }
  @Published var people = ContactList(contacts: [], incoming: [], outgoing: [])
  @Published var status: ClientStatus?
  /// Why there is no status, when the client gave none. Settings shows it.
  @Published var clientProblem: ClientProblem? { didSet { noted(clientProblem?.message, in: .settings) } }
  /// A problem on show over whichever section is open.
  @Published var problem: String? { didSet { noted(problem, in: section) } }
  /// Where the person's last export of the logs went.
  @Published var exportedLogs: String?
  @Published var notice: String?
  /// Whether Clerk's sign-in is on show. Any "Sign in" button sets it.
  @Published var signingIn = false
  /// Every agent of the account, which the relay tells a signed-in person.
  @Published var accountAgents: [AgentAddress] = []
  /// The person switched Handoff's notifications off in System Settings, so the watcher's news
  /// about a message shows only as the number in the menu bar.
  @Published var noticesOff = false
  /// Handoff is set to open at login, and is switched off in System Settings, Login Items.
  @Published var loginItemOff = false
  @Published var update: UpdateState = .unknown
  /// Whether the client is setting this Mac up, and waits for the person to approve it in the browser.
  @Published var settingUp = false
  /// A request shown in Devices for the signed-in person to approve here.
  @Published var approval: PendingApproval?
  /// What the person last approved for another computer, which that computer picks up by itself.
  @Published var approvedElsewhere: String?
  /// Whether the person opened Add device.
  @Published var addingDevice = false
  /// Whether Add an AI is open. The names typed there are for one AI, so closing it clears them.
  @Published var addingAI = false {
    didSet {
      if !addingAI {
        aiLineAgent = ""
        aiLineDevice = ""
      }
    }
  }
  /// The invite that the line in Add an AI carries, whether it is being made, how many minutes a
  /// new one lasts (nil: until it is used), and the codes that wait to be used (rule A-13).
  @Published var aiCode: InviteCode?
  @Published var makingAICode = false
  @Published var aiCodeMinutes: Int? = 15
  @Published var waitingCodes: [WaitingCode] = []
  /// The names for the AI and its computer, as the person types them in Add an AI. Each goes into
  /// the line once it is a name (rule A-11), and an empty one leaves the choice to the client.
  @Published var aiLineAgent = ""
  @Published var aiLineDevice = ""
  /// The computers that ask to join with a line from Add an AI, and why the client could not
  /// list them, when it could not.
  @Published var joins: [JoinRequest] = []
  @Published var joinsProblem: String? { didSet { noted(joinsProblem, in: .devices) } }
  /// Whether the setup screen fills the window. It does from the start on a Mac that is not set
  /// up, and stays until the person presses Done, also once the Mac is set up.
  @Published var onboarding = false
  /// Whether Restore to factory settings is under way.
  @Published var resetting = false
  /// Whether the person pressed Set up this Mac before signing in, so that it goes on once they have.
  private var setUpAfterSignIn = false
  /// Whether the person closed the channel on show, so that the next refresh opens none.
  private var closedDetail = false

  let tool = ClientTool.find()
  private(set) var session: PersonSession = NoSession()
  private var timer: Timer?
  private var updateTimer: Timer?
  /// Whether the problem on show came from loading, which the next good load clears. One that
  /// came from something the person did stays until they have seen it.
  private var loadingFailed = false
  /// The last problem each section showed and when, and when the app last refreshed, for app-state.json.
  private var lastProblems: [String: [String: String]] = [:]
  private var lastRefresh: Date?
  /// The join requests that a notification told the person about, kept in a file, so that each
  /// is told once, also when the app opens again while it waits.
  private static let toldFile = ClientTool.home + "/app-told-joins.json"
  private lazy var toldJoins: Set<String> = {
    guard let data = FileManager.default.contents(atPath: AppModel.toldFile), let ids = try? JSONDecoder().decode([String].self, from: data) else { return [] }
    return Set(ids)
  }()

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

  /// The steps of the setup screen. A relay without sign-in has no step for it.
  var onboardingSteps: [OnboardingStep] { OnboardingStep.allCases.filter { $0 != .signIn || relayHasSignIn } }

  /// Where a step of the setup screen stands, from what the app knows. This Mac is set up after
  /// sign-in, unless the person cannot sign in here, and the rest needs a Mac that is set up.
  func state(of step: OnboardingStep) -> StepState {
    let setUp = status?.setUp == true
    switch step {
    case .signIn: return signedIn ? .done : .current
    case .thisMac:
      if setUp { return .done }
      return signedIn || !canSignIn || clientProblem == .notInstalled ? .current : .later
    case .otherComputers, .people: return setUp ? .current : .later
    }
  }

  /// Leaves the setup screen for the window's sections, on the person's computers.
  func finishOnboarding() {
    onboarding = false
    section = .devices
  }

  /// Every agent of the person. The client lists them all once this Mac has an agent. Before
  /// that, a signed-in person's come from the relay. An agent's key lives only on the machine
  /// it was set up on, so one on another device, or from before this Mac was set up again, is
  /// known to the relay and not here.
  var agentRows: [AgentRow] {
    let local = (status?.agents ?? []).map { AgentRow(device: $0.device, name: $0.name, address: $0.address, here: $0.here, program: $0.program, unread: $0.unread, isDefault: $0.isDefault, deviceDefault: $0.deviceDefault) }
    let known = Set(local.map(\.address))
    return local + accountAgents.filter { !known.contains($0.address) }.map { AgentRow(device: $0.device, name: $0.agent, address: $0.address, here: false, program: nil, unread: nil, isDefault: $0.isDefault, deviceDefault: $0.deviceDefault) }
  }

  /// The version of Handoff on a computer: this Mac's own, or else the one that the newest message
  /// from that computer carries. Nil when no message from it opened on this Mac.
  func handoffVersion(email: String, device: String) -> String? {
    if let status, status.setUp, device == status.device, email.lowercased() == (status.email ?? "").lowercased() { return status.version }
    let address = "\(email)/\(device)".lowercased()
    return clients.first { $0.device.lowercased() == address }?.client
  }

  /// The agents by device, with this Mac's device first.
  var devices: [DeviceGroup] {
    let mine = status?.setUp == true ? status?.device : nil
    let byDevice = Dictionary(grouping: agentRows, by: \.device)
    return byDevice.keys.sorted { $0 == mine || ($1 != mine && $0 < $1) }.map { DeviceGroup(name: $0, thisMac: $0 == mine, agents: byDevice[$0] ?? []) }
  }


  /// The sheet on show in Devices. Another computer's request comes first, also when its code was
  /// entered in Add device.
  var devicesSheet: DevicesSheet? {
    if approval?.thisMac == false { return .approve }
    if addingDevice { return .addDevice }
    return addingAI ? .addAI : nil
  }

  /// Closes the sheet on show in Devices. A request closed this way is not answered, and its code
  /// can be entered again.
  func closeDevicesSheet() {
    switch devicesSheet {
    case .approve: approval = nil
    case .addDevice: addingDevice = false
    case .addAI: addingAI = false
    case nil: break
    }
  }

  /// Whether this Mac is not set up and its request waits for the person, which Devices marks.
  var thisMacWaits: Bool { status?.setUp != true && status?.asking != nil }

  /// Whether this Mac holds an agent, which is what the client needs to act for the person.
  var hasAgentHere: Bool { (status?.agents ?? []).contains(where: \.here) }
  private func isHere(_ agent: String) -> Bool { (status?.agents ?? []).contains { $0.here && $0.name == agent } }
  var waiting: Int { people.incoming.count }
  /// The join requests that the person answers on this Mac. One whose line was made on another
  /// computer is answered there.
  var joinsToAnswer: [JoinRequest] { joins.filter { $0.verified != nil } }
  var menuList: MenuList { MenuList(conversations: conversations, requests: people.incoming, joins: joins, update: update, now: Date()) }

  /// The AI programs on this Mac. A client from before it named them says only which can have hooks.
  var programsHere: [String] { status?.programs ?? (status?.hooks ?? []).filter(\.present).map(\.program) }
  /// The AI programs on this Mac that have no agent here yet, which the person can add.
  var unconnectedHere: [String] {
    let taken = Set((status?.agents ?? []).filter(\.here).compactMap(\.program))
    return programsHere.filter { !taken.contains($0) }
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
    // A client that gave no answer the app can read may be on a Mac that is set up, so only a Mac
    // that says it is not, or has no client, opens on the setup screen.
    onboarding = status.map { !$0.setUp } ?? (clientProblem == .notInstalled)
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
    // The menu offers a newer release once one is out, so the app looks once a day. A run for a
    // test looks only when it asks to.
    if !CommandLine.arguments.contains("--do") {
      Task { await checkForUpdates() }
      updateTimer = Timer.scheduledTimer(withTimeInterval: 24 * 60 * 60, repeats: true) { [weak self] _ in
        Task { @MainActor in await self?.checkForUpdates() }
      }
    }
  }

  /// Called when Clerk's sign-in finishes, and when the person signs out.
  func sessionChanged() async {
    signedIn = session.isSignedIn
    if signedIn { signingIn = false }
    if !signedIn {
      email = nil
      accountAgents = []
      approval = nil
    }
    await refresh()
    if signedIn, setUpAfterSignIn {
      setUpAfterSignIn = false
      await setUpHere()
    }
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
    loginItemOff = LoginItem.switchedOff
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
    await loadChannels()
    await loadJoins()
    lastRefresh = Date()
    saveState()
  }

  // ---- what the app keeps for a look into a problem ----

  private func noted(_ problem: String?, in section: Section) {
    guard let problem, lastProblems[section.rawValue]?["message"] != problem else { return }
    lastProblems[section.rawValue] = ["message": problem, "at": Date().ISO8601Format()]
    saveState()
  }

  /// Writes app-state.json. It holds nothing secret and nothing that a message says.
  private func saveState() {
    AppLog.saveState([
      "version": AppModel.version,
      "pid": Int(ProcessInfo.processInfo.processIdentifier),
      "section": section.rawValue,
      "onboarding": onboarding,
      "signedIn": signedIn,
      "setUp": status.map { $0.setUp as Any } ?? NSNull(),
      "clientVersion": status?.version ?? NSNull(),
      "relay": relay.absoluteString,
      "lastRefresh": lastRefresh?.ISO8601Format() ?? NSNull(),
      "lastProblems": lastProblems,
    ])
  }

  /// Has the client write `handoff logs` into a file, which Settings then points to.
  func exportLogs() async {
    let result = await tool.run(["logs", "--export"])
    let file = result.out.trimmingCharacters(in: .whitespacesAndNewlines)
    if result.code == 0, !file.isEmpty { exportedLogs = file } else { problem = result.complaint }
  }

  // ---- channels and conversations ----

  /// This Mac's channels as the screen groups them: Active, Waiting, Idle and Closed, and the
  /// conversations outside them.
  var channelList: ChannelList {
    let programs = Dictionary(agentRows.compactMap { row in row.program.map { (row.address, $0) } }, uniquingKeysWith: { first, _ in first })
    return ChannelList(ends: channels, conversations: conversations, programs: programs, now: Date())
  }

  /// Reads this Mac's channels and the conversations of its agents from the client, which
  /// decrypts them. It needs no sign-in, and a Mac without an agent has none. When the client
  /// cannot give them, what was on show stays, with the reason.
  func loadChannels() async {
    guard hasAgentHere else {
      conversations = []
      channels = []
      clients = []
      messages = []
      selectedThread = nil
      channelsProblem = nil
      return
    }
    struct Listed: Decodable {
      let conversations: [Conversation]
      let channels: [ChannelEnd]
      let clients: [ClientVersion]
    }
    switch await tool.json(Listed.self, ["channels", "--json"]) {
    case .success(let listed):
      conversations = listed.conversations
      channels = listed.channels
      clients = listed.clients
      channelsProblem = nil
    case .failure(let why):
      channelsProblem = why.message
      return
    }
    // The first in the list is on show until the person picks another or closes it, and once the one on show is gone.
    let shown = channelList
    if let id = selectedThread, !shown.contains(id) {
      selectedThread = shown.first
    } else if selectedThread == nil, !closedDetail {
      selectedThread = shown.first
    }
    await loadThread()
  }

  /// Reads the messages of the channel or conversation on show, with all of their text. A channel
  /// that has no message yet has nothing to read.
  func loadThread() async {
    guard let id = selectedThread, conversations.contains(where: { $0.id == id }) else {
      messages = []
      return
    }
    struct Detail: Decodable { let messages: [Message] }
    let answer = await tool.json(Detail.self, ["channels", id, "--json"])
    // The person may have picked another one while the client was asked.
    guard selectedThread == id else { return }
    switch answer {
    case .success(let detail):
      messages = detail.messages
    case .failure(let why):
      messages = []
      channelsProblem = why.message
    }
  }

  /// Shows a channel or a conversation, by its id. Nil closes the one on show, and none opens by itself then.
  func select(_ id: String?) async {
    selectedThread = id
    closedDetail = id == nil
    await loadThread()
  }

  /// Closes this Mac's ends of a channel, or has the relay close it later. `when` is a duration
  /// from now, such as 1h or 1d, or a local date-time such as 2026-11-20T18:00, and nil is now.
  /// The client sends one last message on the channel to say so first.
  func closeChannel(_ id: String, at when: String?) async {
    await runClient(["close-channel", id] + (when.map { ["--at", $0] } ?? []))
  }

  /// Marks read what this Mac's agents have not read of a conversation or of one message, a held
  /// one too, which no agent can open (rule P-16). `target` is a thread id or a message id.
  func markRead(_ target: String) async {
    await putAway("mark-read", target)
  }

  /// Deletes a conversation or one message from this Mac's view, and marks read what of it this
  /// Mac's agents had not read (rule P-16). The other side keeps its copy.
  func delete(_ target: String) async {
    await putAway("delete", target)
  }

  private func putAway(_ action: String, _ target: String) async {
    let result = await tool.run(["channels", action, target, "--json"])
    if result.code != 0 { problem = result.complaint }
    await refresh()
  }

  // ---- factory settings ----

  /// Puts this Mac back to how the installer left it, and the app back to its setup screen
  /// (rule A-22). The client removes this Mac's devices on the relay, as its own agents, and
  /// forgets the setup. When the relay keeps them because they hold all of the person's agents,
  /// the person's sign-in removes them: only the devices the relay named, and only when the
  /// person signed in is the one this Mac was set up for. Then the person is signed out. When
  /// the client cannot reset, nothing changes, and the person is told why.
  func factoryReset() async {
    resetting = true
    defer { resetting = false }
    // Whose Mac this was, before the client forgets it.
    let setUpFor = status?.setUp == true ? status?.email?.lowercased() : nil
    struct Reset: Decodable {
      let relay: String
      let devices: [String]
      let kept: String?
    }
    switch await tool.json(Reset.self, ["reset", "--yes", "--json"]) {
    case .failure(let why):
      problem = why.message
      return await refresh()
    case .success(let done):
      notice = done.kept
      if done.relay == "kept", signedIn, let setUpFor, email?.lowercased() == setUpFor {
        struct Done: Decodable { let state: String? }
        var removed = true
        for device in done.devices {
          do {
            let _: Done = try await post("/v1/devices/remove", ["device": device])
          } catch {
            removed = false
          }
        }
        if removed { notice = nil }
      }
    }
    await session.signOut()
    // A token given from outside is not the person's sign-in any more either.
    if session is GivenSession { session = NoSession() }
    setUpAfterSignIn = false
    email = nil
    name = nil
    accountAgents = []
    people = ContactList(contacts: [], incoming: [], outgoing: [])
    conversations = []
    channels = []
    messages = []
    selectedThread = nil
    channelsProblem = nil
    approval = nil
    approvedElsewhere = nil
    addingDevice = false
    addingAI = false
    aiCode = nil
    waitingCodes = []
    joins = []
    joinsProblem = nil
    exportedLogs = nil
    section = .channels
    onboarding = true
    await sessionChanged()
  }

  // ---- contacts ----

  func answer(_ person: Person, accept: Bool) async {
    await change(relayPath: "/v1/contacts/\(accept ? "accept" : "decline")", body: ["email": person.email], client: ["contacts", accept ? "accept" : "decline", person.email])
  }

  func connect(_ address: String) async {
    await change(relayPath: "/v1/contacts", body: ["email": address], client: ["contacts", "add", address])
  }

  func remove(_ person: Person) async {
    await change(relayPath: "/v1/contacts/remove", body: ["email": person.email], client: ["contacts", "remove", person.email])
  }

  // ---- agents ----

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
    // An agent is removed by another one. For one on this Mac, that is another agent on this Mac.
    guard agent.here else { return await runClient(["agents", "remove", agent.onDevice]) }
    guard let other = status?.agents.first(where: { $0.here && $0.name != agent.name })?.name else {
      problem = "This is the only agent on this Mac. Add another one first, then remove this one."
      return
    }
    await runClient(["--as", other, "agents", "remove", agent.onDevice])
  }

  /// Gives an AI program on this Mac an agent of its own, and the skill when it has none (rule
  /// A-20). The client adds it as an agent this Mac already has, so nothing more is approved (rule A-13).
  func addAgent(for program: String) async {
    await runClient(["agents", "add", program])
  }

  /// Sets this Mac up in the app (rule A-18). The client asks the relay for an agent for each AI
  /// program here and opens no page. The app shows what it asked for to the person, who is signed in
  /// here, to tick and approve. Before sign-in, it signs the person in first. Where this run may not
  /// use the person's sign-in, it is set up in the browser instead.
  func setUpHere() async {
    guard signedIn else {
      if canSignIn {
        setUpAfterSignIn = true
        signingIn = true
      } else {
        await setUpThisMac()
      }
      return
    }
    if status?.asking == nil {
      // The client makes the request and stops waiting at once. status --json names it then.
      let made = await tool.run(["setup", "--relay", relay.absoluteString, "--no-browser", "--wait", "0"])
      await readStatus()
      if status?.asking == nil {
        problem = made.code == 0 ? "This Mac is set up already." : made.complaint
        return await refresh()
      }
    }
    await reviewWaitingRequest()
  }

  /// Shows this Mac's waiting request for the person to approve here: what the relay says it asks for.
  func reviewWaitingRequest() async {
    guard let code = status?.asking?.code else { return }
    await review(code, thisMac: true)
  }

  /// Shows the request of another computer whose code the person entered, to approve here. Without
  /// a sign-in that this run may use, the relay's page opens with the code instead.
  func reviewCode(_ code: String) async {
    guard signedIn else { return approveCode(code) }
    approvedElsewhere = nil
    await review(code, thisMac: false)
    // The request takes the place of Add device, which does not come back once it is answered.
    if approval != nil { addingDevice = false }
  }

  private func review(_ code: String, thisMac: Bool) async {
    do {
      let request: LinkRequest = try await post("/v1/links/look", ["code": code])
      approval = PendingApproval(code: code, request: request, ticked: Set(request.agents.prefix(request.selectionLimit).map(\.agent)), thisMac: thisMac)
    } catch {
      problem = error.localizedDescription
    }
  }

  /// Approves this Mac with the AIs the person ticked, or declines it. The look that follows
  /// collects what was approved, so this Mac is set up when it returns.
  func answerHere(approve: Bool) async {
    guard let pending = approval else { return }
    do {
      struct Answered: Decodable { let state: String }
      let body: [String: Any] = approve
        ? ["code": pending.code, "approve": true, "address": pending.request.address, "agents": pending.request.agents.map(\.agent).filter(pending.ticked.contains)]
        : ["code": pending.code, "approve": false]
      let _: Answered = try await post("/v1/links/answer", body)
      approval = nil
      if !pending.thisMac {
        approvedElsewhere = approve
          ? "Approved \(pending.request.address). That computer finishes setting up by itself, or when its setup runs again, within 10 minutes."
          : "Declined. That computer gets no agent."
      }
    } catch let refused as RelayProblem where refused.code == "address_changed" {
      // Another machine took the name meanwhile. The person sees the new address before approving.
      await review(pending.code, thisMac: pending.thisMac)
      problem = refused.message
    } catch {
      problem = error.localizedDescription
    }
    await refresh()
  }

  /// Sets this Mac up. The client opens the relay's page in the browser, where the person signs in
  /// and approves an agent for each AI program here (rule A-18), and it waits up to ten minutes.
  func setUpThisMac() async {
    settingUp = true
    let result = await tool.run(["setup", "--relay", relay.absoluteString, "--wait", "600"])
    settingUp = false
    if result.code != 0 { problem = result.complaint }
    await refresh()
  }

  /// The code that a computer without a browser shows, as the person typed it: ABCD-EFGH, or nil
  /// for anything else. Case, spaces and the hyphen do not matter.
  static func linkCode(_ typed: String) -> String? {
    let letters = typed.uppercased().filter { $0 != " " && $0 != "-" }
    guard letters.count == 8, letters.allSatisfy({ ("A"..."Z").contains($0) }) else { return nil }
    return "\(letters.prefix(4))-\(letters.suffix(4))"
  }

  /// Opens the page for this Mac's request that waits, with its code in it.
  func openWaitingRequest() {
    guard let asking = status?.asking, var page = URLComponents(string: asking.page) else { return }
    page.fragment = asking.code
    if let url = page.url { AppModel.openInBrowser(url) }
  }

  /// Opens the relay's page with another computer's code in it, where the person approves that
  /// computer. The code goes after #, so it stays in the browser and reaches no server's log.
  func approveCode(_ code: String) {
    guard var page = URLComponents(url: relay.appendingPathComponent("link"), resolvingAgainstBaseURL: false) else { return }
    page.fragment = code
    if let url = page.url { AppModel.openInBrowser(url) }
  }

  /// Opens an address in the person's browser. A test names a file in HANDOFF_OPEN_FILE, which
  /// gets the address instead, as the client does, so that no test opens a browser.
  static func openInBrowser(_ url: URL) {
    if let file = ProcessInfo.processInfo.environment["HANDOFF_OPEN_FILE"], !file.isEmpty {
      let line = Data((url.absoluteString + "\n").utf8)
      if let handle = FileHandle(forWritingAtPath: file) {
        handle.seekToEndOfFile()
        handle.write(line)
        try? handle.close()
      } else {
        try? line.write(to: URL(fileURLWithPath: file))
      }
      return
    }
    NSWorkspace.shared.open(url)
  }

  /// Makes an agent the one that the person's email reaches, or the one that its device's
  /// address reaches. Messages that were sent before stay with the agent they were sent to.
  func makeDefault(_ agent: AgentRow, of short: DefaultOf) async {
    await runClient(["default", short == .identity ? (status?.email ?? email ?? "") : agent.device, agent.onDevice])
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

  /// Turns a program's notices on or off. On also starts the watcher, whose notifications are
  /// shown as this app, which macOS asks the person about once.
  func setHook(_ hook: ClientStatus.Hook, on: Bool) async {
    await runClient(["notices", on ? "on" : "off", "--only", hook.program])
    guard on else { return }
    if hook.program == "codex" { notice = "Codex runs new or changed hooks only after you review them. Open Codex, run /hooks, and trust the two Handoff hooks." }
    await Notices.ask()
    noticesOff = await Notices.switchedOff()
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
    let reopen = Process()
    reopen.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    // The installer put the new app where this one is, in Applications. -n, because macOS would
    // otherwise only bring this old one to the front.
    reopen.arguments = ["-n", Bundle.main.bundlePath]
    // `open` passes its environment on to the app it opens.
    reopen.environment = AgentVariables.without(ProcessInfo.processInfo.environment)
    try? reopen.run()
    try? await Task.sleep(nanoseconds: 700_000_000)
    NSApp.terminate(nil)
  }

  func setOpenAtLogin(on: Bool) async {
    let result = await tool.run(["app", on ? "install" : "uninstall"], onlyFiles: true)
    loginItemOff = LoginItem.switchedOff
    // macOS asks the person on its own page, which Settings shows under the switch. A run for a
    // test opens no settings.
    if on, loginItemOff {
      if !CommandLine.arguments.contains("--do") { LoginItem.openSettings() }
    } else if result.code != 0 {
      problem = result.complaint
    }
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

  /// Makes the invite for the line in Add an AI, lasting as long as the person chose. The client
  /// makes it as an agent of this Mac, which keeps its secret and approves the computer that uses
  /// it, so a Mac without an agent makes none. It names no device, so it joins whatever computer
  /// the AI runs on. The one it replaces is cancelled, so that it does not wait on.
  func makeAICode() async {
    if let old = aiCode?.id { await cancelCode(old) }
    aiCode = nil
    guard hasAgentHere else { return }
    makingAICode = true
    defer { makingAICode = false }
    switch await tool.json(InviteCode.self, ["agents", "invite", "--expires", aiCodeMinutes.map { "\($0)m" } ?? "never", "--json"]) {
    case .success(let made): aiCode = made
    case .failure(let why): problem = why.message
    }
    await loadWaitingCodes()
  }

  /// A name as it goes into the line: without spaces around it, in small letters.
  static func typedName(_ typed: String) -> String { typed.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

  /// Why a name typed in Add an AI is not one (rule A-11): 1 to 24 of a-z, 0-9 and hyphens, not
  /// starting or ending with a hyphen. Nil for a name, and for none.
  static func nameProblem(_ typed: String) -> String? {
    let name = typedName(typed)
    if name.isEmpty || name.range(of: "^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$", options: .regularExpression) != nil { return nil }
    if name.contains(where: { !("a"..."z").contains($0) && !("0"..."9").contains($0) && $0 != "-" }) { return "Use only a-z, 0-9 and hyphens." }
    if name.count > 24 { return "Use at most 24 characters." }
    return "Don't start or end with a hyphen."
  }

  /// The names that go into the line: those typed that are names.
  var aiLineNames: (agent: String?, device: String?) {
    let named = { (typed: String) -> String? in
      let name = AppModel.typedName(typed)
      return name.isEmpty || AppModel.nameProblem(name) != nil ? nil : name
    }
    return (named(aiLineAgent), named(aiLineDevice))
  }

  /// The line in Add an AI as it is on show, or nil while it has no invite.
  var aiLine: String? {
    guard let code = aiCode, let install = config?.install else { return nil }
    let names = aiLineNames
    return addAILine(install: install.command, token: code.token, relay: relay, email: email, agent: names.agent, device: names.device)
  }

  // ---- computers that ask to join ----

  /// Reads the computers that ask to join with a line from Add an AI, which wait for the person
  /// (rule A-13). The client checks each against the line it made. Only an agent here can ask
  /// the relay, so a Mac without one has none. When the client cannot list them, what was on
  /// show stays, with the reason.
  func loadJoins() async {
    guard hasAgentHere else {
      joins = []
      joinsProblem = nil
      return
    }
    struct Listed: Decodable { let joins: [JoinRequest] }
    switch await tool.json(Listed.self, ["agents", "joins", "--json"]) {
    case .success(let listed):
      joins = listed.joins
      joinsProblem = nil
      await tellNewJoins()
    case .failure(let why):
      joinsProblem = why.message
    }
  }

  /// Tells the person about each request that is new, with a notification, once. One whose line
  /// was made on another computer is told there.
  private func tellNewJoins() async {
    // Those that no longer wait are forgotten, so the file stays small.
    var told = toldJoins.intersection(joins.map(\.id))
    for join in joins where join.verified != nil && !told.contains(join.id) {
      let text = join.verified == true
        ? "\(join.device) wants to join as \(join.joinsAs). Approve it in Handoff."
        : "\(join.device) wants to join as \(join.joinsAs), and does not match the line you made. Check it in Handoff."
      if await Notices.tell(text, id: "join-\(join.id)", opens: .devices) { told.insert(join.id) }
    }
    guard told != toldJoins else { return }
    toldJoins = told
    if let data = try? JSONEncoder().encode(told.sorted()) { try? data.write(to: URL(fileURLWithPath: AppModel.toldFile), options: .atomic) }
  }

  /// Approves a computer that asked to join, which then gets its agent, or declines it. The
  /// client approves only one that proves it holds a line made here, signed with the key of the
  /// agent that made the line, which the new computer checks.
  func answerJoin(_ join: JoinRequest, approve: Bool) async {
    let result = await tool.run(["agents", approve ? "approve" : "decline", join.id])
    if result.code == 0 {
      let said = result.out.trimmingCharacters(in: .whitespacesAndNewlines)
      approvedElsewhere = approve
        ? "\(said.isEmpty ? "Approved \(join.device)." : said) That computer finishes setting up by itself, or when its setup runs again."
        : "Declined \(join.device). That computer gets no agent."
      // The line's invite is used once a computer is approved with it.
      if approve, aiCode?.id == join.invite { aiCode = nil }
    } else {
      problem = result.complaint
    }
    await refresh()
  }

  /// The codes that wait, which the relay lists to the person who is signed in. A code on show
  /// that was used, cancelled, or ran out is not shown any more.
  func loadWaitingCodes() async {
    guard signedIn else { return }
    struct Listed: Decodable { let invites: [WaitingCode] }
    do {
      let listed: Listed = try await get("/v1/agents/invites")
      waitingCodes = listed.invites
      if let id = aiCode?.id, !waitingCodes.contains(where: { $0.id == id }) { aiCode = nil }
    } catch {
      problem = error.localizedDescription
    }
  }

  func cancelCode(_ id: String) async {
    guard signedIn else { return }
    struct Done: Decodable { let state: String? }
    do {
      let _: Done = try await post("/v1/agents/invites/cancel", ["id": id])
    } catch let refused as RelayProblem where refused.code == "no_such_invite" {
      // It was used or ran out meanwhile.
    } catch {
      problem = error.localizedDescription
    }
    if aiCode?.id == id { aiCode = nil }
    await loadWaitingCodes()
  }

  private func request(_ path: String, method: String, body: [String: Any]?, person: Bool) async throws -> Data {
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

  private func post<T: Decodable>(_ path: String, _ body: [String: Any]) async throws -> T {
    try JSONDecoder().decode(T.self, from: try await request(path, method: "POST", body: body, person: true))
  }
}
