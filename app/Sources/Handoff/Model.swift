import ClerkKit
import Foundation
import SwiftUI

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
  let signUp: String
  let clerk: Clerk?
  let install: Install?
}

struct InstallPrompt: Decodable, Identifiable, Hashable {
  let id: String
  let name: String
  let prompt: String
}

struct InviteCode: Decodable {
  let code: String
  let id: String?
  let expires: Double?
}

struct WaitingCode: Decodable, Identifiable, Hashable {
  let id: String
  let device: String?
  let expires: Double?
  let made: Double
}

struct AgentAddress: Decodable, Hashable {
  let device: String
  let agent: String
  let address: String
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

struct AgentRow: Identifiable, Hashable {
  let device: String
  let name: String
  let address: String
  let here: Bool
  let program: String?
  let unread: Int?
  let isDefault: Bool?
  let deviceDefault: Bool?
  var id: String { address }

  var onDevice: String { "\(device)/\(name)" }
}

struct DeviceGroup: Identifiable, Hashable {
  let name: String
  let thisMac: Bool
  let agents: [AgentRow]
  var id: String { name }
}

struct LinkRequest: Decodable, Equatable {
  struct Asked: Decodable, Equatable, Identifiable {
    let agent: String
    let program: String?
    let address: String
    var id: String { agent }
  }

  let address: String
  let device: String
  let asked: String
  let agents: [Asked]
}

struct PendingApproval: Equatable {
  let code: String
  let request: LinkRequest
  var ticked: Set<String>
  let thisMac: Bool
}

enum DefaultOf {
  case identity
  case device
}

protocol PersonSession {
  var isSignedIn: Bool { get }
  func token() async throws -> String
  func signOut() async
}

struct NotSignedIn: Error {}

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

struct GivenSession: PersonSession {
  let given: String
  var isSignedIn: Bool { true }
  func token() async throws -> String { given }
  func signOut() async {}
}

struct NoSession: PersonSession {
  var isSignedIn: Bool { false }
  func token() async throws -> String { throw NotSignedIn() }
  func signOut() async {}
}

struct RelayProblem: LocalizedError {
  let message: String
  var code: String? = nil
  var errorDescription: String? { message }
}

enum Section: String, CaseIterable, Identifiable {
  case conversations, devices, people, settings
  var id: String { rawValue }

  var title: String {
    switch self {
    case .conversations: "Conversations"
    case .devices: "Devices"
    case .people: "People"
    case .settings: "Settings"
    }
  }

  var icon: String {
    switch self {
    case .conversations: IconSVG.conversations
    case .devices:
      """
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"
           stroke="black" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
        <rect x="4.5" y="4.75" width="15" height="12" rx="1.7"/>
        <path d="M4.5 16.75 2 19.25c-.25.25-.08.75.3.75h19.4c.38 0 .55-.5.3-.75l-2.5-2.5"/>
      </svg>
      """
    case .people: IconSVG.person
    case .settings: IconSVG.settings
    }
  }
}

enum DevicesSheet: String {
  case addDevice
  case approve
  case addAI
}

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

enum StepState: String {
  case done, current, later
}

enum UpdateState: Equatable {
  case unknown
  case checking
  case current(String)
  case available(String)
  case installing(String)
  case installed(String)
  case failed(String)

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
  static let version: String = {
    let built = Bundle.main.object(forInfoDictionaryKey: "HandoffVersion") as? String
    return built.flatMap { $0.isEmpty ? nil : $0 } ?? "dev"
  }()

  static let builtInRelay: String = {
    let built = Bundle.main.object(forInfoDictionaryKey: "HandoffRelay") as? String
    return built.flatMap { $0.isEmpty ? nil : $0 } ?? "https://handoff-relay.shinkai-testnet.workers.dev"
  }()

  @Published var section: Section = .conversations { didSet { saveState() } }
  @Published var relay: URL
  @Published var config: RelayConfig?
  @Published var loaded = false
  @Published var signedIn = false
  @Published var email: String?
  @Published var name: String?
  @Published var conversations: [Conversation] = []
  @Published var selectedThread: String?
  @Published var messages: [Message] = []
  @Published var conversationsProblem: String? { didSet { noted(conversationsProblem, in: .conversations) } }
  @Published var people = ContactList(contacts: [], incoming: [], outgoing: [])
  @Published var status: ClientStatus?
  @Published var clientProblem: ClientProblem? { didSet { noted(clientProblem?.message, in: .settings) } }
  @Published var problem: String? { didSet { noted(problem, in: section) } }
  @Published var exportedLogs: String?
  @Published var notice: String?
  @Published var signingIn = false
  @Published var accountAgents: [AgentAddress] = []
  @Published var noticesOff = false
  @Published var update: UpdateState = .unknown
  @Published var settingUp = false
  @Published var approval: PendingApproval?
  @Published var approvedElsewhere: String?
  @Published var selectedDevice: String?
  @Published var addingDevice = false
  @Published var addingAI = false
  @Published var aiCode: InviteCode?
  @Published var aiCodeMinutes: Int? = 15
  @Published var waitingCodes: [WaitingCode] = []
  @Published var onboarding = false
  /// Whether Restore to factory settings is under way.
  @Published var resetting = false
  private var setUpAfterSignIn = false

  let tool = ClientTool.find()
  private(set) var session: PersonSession = NoSession()
  private var timer: Timer?
  private var loadingFailed = false
  private var lastProblems: [String: [String: String]] = [:]
  private var lastRefresh: Date?

  var relayHasSignIn: Bool { config?.signUp == "sign-in" }
  @Published private(set) var signInRefused: String?
  var canSignIn: Bool { relayHasSignIn && signInRefused == nil }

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
  var unread: Int { status?.unread ?? 0 }

  var onboardingSteps: [OnboardingStep] { OnboardingStep.allCases.filter { $0 != .signIn || relayHasSignIn } }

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

  func finishOnboarding() {
    onboarding = false
    section = .devices
  }

  var agentRows: [AgentRow] {
    let local = (status?.agents ?? []).map { AgentRow(device: $0.device, name: $0.name, address: $0.address, here: $0.here, program: $0.program, unread: $0.unread, isDefault: $0.isDefault, deviceDefault: $0.deviceDefault) }
    let known = Set(local.map(\.address))
    return local + accountAgents.filter { !known.contains($0.address) }.map { AgentRow(device: $0.device, name: $0.agent, address: $0.address, here: false, program: nil, unread: nil, isDefault: $0.isDefault, deviceDefault: $0.deviceDefault) }
  }

  var devices: [DeviceGroup] {
    let mine = status?.setUp == true ? status?.device : nil
    let byDevice = Dictionary(grouping: agentRows, by: \.device)
    return byDevice.keys.sorted { $0 == mine || ($1 != mine && $0 < $1) }.map { DeviceGroup(name: $0, thisMac: $0 == mine, agents: byDevice[$0] ?? []) }
  }

  var shownDevice: DeviceGroup? {
    let all = devices
    return all.first { $0.name == selectedDevice } ?? all.first(where: \.thisMac)
  }

  var devicesSheet: DevicesSheet? {
    if approval?.thisMac == false { return .approve }
    if addingDevice { return .addDevice }
    return addingAI ? .addAI : nil
  }

  func closeDevicesSheet() {
    switch devicesSheet {
    case .approve: approval = nil
    case .addDevice: addingDevice = false
    case .addAI: addingAI = false
    case nil: break
    }
  }

  var thisMacWaits: Bool { status?.setUp != true && status?.asking != nil }

  var hasAgentHere: Bool { (status?.agents ?? []).contains(where: \.here) }
  private func isHere(_ agent: String) -> Bool { (status?.agents ?? []).contains { $0.here && $0.name == agent } }
  var waiting: Int { people.incoming.count }

  var programsHere: [String] { status?.programs ?? (status?.hooks ?? []).filter(\.present).map(\.program) }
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
    await readStatus()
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
      email = status.email
      name = status.name
      people = ContactList(contacts: status.contacts, incoming: status.incoming, outgoing: status.outgoing)
    }
    await loadConversations()
    lastRefresh = Date()
    saveState()
  }

  private func noted(_ problem: String?, in section: Section) {
    guard let problem, lastProblems[section.rawValue]?["message"] != problem else { return }
    lastProblems[section.rawValue] = ["message": problem, "at": Date().ISO8601Format()]
    saveState()
  }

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

  func exportLogs() async {
    let result = await tool.run(["logs", "--export"])
    let file = result.out.trimmingCharacters(in: .whitespacesAndNewlines)
    if result.code == 0, !file.isEmpty { exportedLogs = file } else { problem = result.complaint }
  }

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

  func loadThread() async {
    guard let id = selectedThread else {
      messages = []
      return
    }
    struct Detail: Decodable { let messages: [Message] }
    let answer = await tool.json(Detail.self, ["conversations", id, "--json"])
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
    let result = await tool.run(["conversations", action, target, "--json"])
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
    messages = []
    selectedThread = nil
    conversationsProblem = nil
    approval = nil
    approvedElsewhere = nil
    selectedDevice = nil
    addingDevice = false
    addingAI = false
    aiCode = nil
    waitingCodes = []
    exportedLogs = nil
    section = .conversations
    onboarding = true
    await sessionChanged()
  }


  func answer(_ person: Person, accept: Bool) async {
    await change(relayPath: "/v1/contacts/\(accept ? "accept" : "decline")", body: ["email": person.email], client: [accept ? "accept" : "decline", person.email])
  }

  func connect(_ address: String) async {
    await change(relayPath: "/v1/contacts", body: ["email": address], client: ["connect", address])
  }

  func remove(_ person: Person) async {
    await change(relayPath: "/v1/contacts/remove", body: ["email": person.email], client: ["remove", person.email])
  }

  func renameAgent(_ agent: AgentRow, to newName: String) async {
    await runClient(["agents", "rename", agent.onDevice, newName])
  }

  func removeAgent(_ agent: AgentRow) async {
    if !agent.here, signedIn {
      do {
        struct Done: Decodable { let state: String? }
        let _: Done = try await post("/v1/agents/remove", ["device": agent.device, "agent": agent.name])
      } catch {
        problem = error.localizedDescription
      }
      return await refresh()
    }
    guard agent.here, agent.name == status?.you else { return await runClient(["agents", "remove", agent.onDevice]) }
    guard let other = status?.agents.first(where: { $0.here && $0.name != agent.name })?.name else {
      problem = "This is the only agent on this Mac. Add another one first, then remove this one."
      return
    }
    await runClient(["--as", other, "agents", "remove", agent.onDevice])
  }

  func addAgent(for program: String) async {
    await runClient(["agents", "add", program])
  }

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
      let made = await tool.run(["setup", "--no-browser", "--wait", "0"])
      await readStatus()
      if status?.asking == nil {
        problem = made.code == 0 ? "This Mac is set up already." : made.complaint
        return await refresh()
      }
    }
    await reviewWaitingRequest()
  }

  func reviewWaitingRequest() async {
    guard let code = status?.asking?.code else { return }
    await review(code, thisMac: true)
  }

  func reviewCode(_ code: String) async {
    guard signedIn else { return approveCode(code) }
    approvedElsewhere = nil
    await review(code, thisMac: false)
    if approval != nil { addingDevice = false }
  }

  private func review(_ code: String, thisMac: Bool) async {
    do {
      let request: LinkRequest = try await post("/v1/links/look", ["code": code])
      approval = PendingApproval(code: code, request: request, ticked: Set(request.agents.map(\.agent)), thisMac: thisMac)
    } catch {
      problem = error.localizedDescription
    }
  }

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
      await review(pending.code, thisMac: pending.thisMac)
      problem = refused.message
    } catch {
      problem = error.localizedDescription
    }
    await refresh()
  }

  func setUpThisMac() async {
    settingUp = true
    let result = await tool.run(["setup", "--wait", "600"])
    settingUp = false
    if result.code != 0 { problem = result.complaint }
    await refresh()
  }

  static func linkCode(_ typed: String) -> String? {
    let letters = typed.uppercased().filter { $0 != " " && $0 != "-" }
    guard letters.count == 8, letters.allSatisfy({ ("A"..."Z").contains($0) }) else { return nil }
    return "\(letters.prefix(4))-\(letters.suffix(4))"
  }

  func openWaitingRequest() {
    guard let asking = status?.asking, var page = URLComponents(string: asking.page) else { return }
    page.fragment = asking.code
    if let url = page.url { AppModel.openInBrowser(url) }
  }

  func approveCode(_ code: String) {
    guard var page = URLComponents(url: relay.appendingPathComponent("link"), resolvingAgainstBaseURL: false) else { return }
    page.fragment = code
    if let url = page.url { AppModel.openInBrowser(url) }
  }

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

  func makeDefault(_ agent: AgentRow, of short: DefaultOf) async {
    await runClient([short == .identity ? "agents" : "devices", "default", agent.onDevice])
  }

  func renameDevice(_ device: String, to newName: String) async {
    await runClient(["devices", "rename", device, newName])
  }

  func removeDevice(_ device: String) async {
    await runClient(["devices", "remove", device])
  }

  func setHook(_ hook: ClientStatus.Hook, on: Bool) async {
    await runClient(["hooks", on ? "install" : "uninstall", "--only", hook.program])
    if on, hook.program == "codex" { notice = "Codex runs new or changed hooks only after you review them. Open Codex, run /hooks, and trust the two Handoff hooks." }
  }

  func setWatcher(on: Bool) async {
    await runClient(["watch", on ? "install" : "uninstall"])
    if on {
      await Notices.ask()
      noticesOff = await Notices.switchedOff()
    }
  }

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

  func installUpdate() async {
    guard case .available(let latest) = update else { return }
    update = .installing(latest)
    let result = await tool.run(["update"])
    guard result.code == 0 else {
      update = .failed(result.complaint)
      return
    }
    update = .installed(latest)
    guard !CommandLine.arguments.contains("--do") else { return }
    let installed = (ProcessInfo.processInfo.environment["HANDOFF_HOME"].flatMap { $0.isEmpty ? nil : $0 } ?? NSHomeDirectory() + "/.handoff") + "/Handoff.app"
    let reopen = Process()
    reopen.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    // -n, because macOS would otherwise only bring this old one to the front.
    reopen.arguments = ["-n", FileManager.default.fileExists(atPath: installed) ? installed : Bundle.main.bundlePath]
    reopen.environment = AgentVariables.without(ProcessInfo.processInfo.environment)
    try? reopen.run()
    try? await Task.sleep(nanoseconds: 700_000_000)
    NSApp.terminate(nil)
  }

  func setOpenAtLogin(on: Bool) async {
    let result = await tool.run(["menu", on ? "install" : "uninstall"], onlyFiles: true)
    if result.code != 0 { problem = result.complaint }
    await refresh()
  }

  private func runClient(_ arguments: [String]) async {
    let result = await tool.run(arguments)
    if result.code != 0 { problem = result.complaint }
    await refresh()
  }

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

  func makeAICode() async {
    if let old = aiCode?.id { await cancelCode(old) }
    aiCode = nil
    if signedIn {
      do {
        aiCode = try await post("/v1/agents/invites", ["minutes": aiCodeMinutes.map { $0 as Any } ?? NSNull()])
      } catch {
        problem = error.localizedDescription
      }
      await loadWaitingCodes()
    } else {
      let result = await tool.run(["agents", "invite", "--expires", aiCodeMinutes.map { "\($0)m" } ?? "never"])
      if result.code != 0 { problem = result.complaint; return }
      if let found = result.out.range(of: #"hi_[A-Za-z0-9_-]{22}"#, options: .regularExpression) {
        aiCode = InviteCode(code: String(result.out[found]), id: nil, expires: nil)
      }
    }
  }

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
