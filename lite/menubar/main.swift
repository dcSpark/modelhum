// Handoff menu bar item for macOS.
//
// It shows the person's agents, the contact requests that wait for them, and whether Claude
// Code and Codex sessions hear about new messages. It changes these by running the handoff
// client, so every rule stays in one place. What it shows comes from `handoff status --json`,
// which carries counts, names, and addresses, and never the text of a message.
//
// Build:  swiftc -O lite/menubar/main.swift -o dist/handoff-menu
// Run:    handoff-menu --handoff ~/.handoff/bin/handoff
// Check:  handoff-menu --dump --handoff <client>   prints the menu as text and exits
//         handoff-menu --open --handoff <client>   opens its menu once it has loaded, for a look
//         handoff-menu --picture <file.png> --handoff <client>   also saves a picture of the open
//           menu, drawn from this program's own window, and exits
//         handoff-menu --choose "<line>[ > <line>]" [--input <text>]... --handoff <client>
//           does what choosing that line does, with the text a dialog would have asked for

import AppKit

// ---- what the client reports --------------------------------------------------------------

struct Agent: Decodable {
  let name: String
  let here: Bool
  let program: String?
  let unread: Int?
}

struct Contact: Decodable {
  let email: String
  let name: String?
  let agents: [String]?
}

struct Hook: Decodable {
  let program: String
  let name: String
  let present: Bool
  let on: Bool
}

struct Watcher: Decodable {
  let running: Bool
  let service: Bool
}

struct MenuState: Decodable {
  let available: Bool
  let atLogin: Bool
}

struct Status: Decodable {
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
  let contacts: [Contact]
  let incoming: [Contact]
  let outgoing: [Contact]
  let hooks: [Hook]
  let watcher: Watcher
  let menu: MenuState
}

struct Output {
  let code: Int32
  let out: String
  let err: String
}

final class Client {
  let command: [String]

  init(command: [String]) {
    self.command = command
  }

  func run(_ arguments: [String], onlyFiles: Bool = false) -> Output {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: command[0])
    process.arguments = Array(command.dropFirst()) + arguments
    let out = Pipe()
    let err = Pipe()
    process.standardOutput = out
    process.standardError = err
    process.standardInput = FileHandle.nullDevice
    var environment = ProcessInfo.processInfo.environment
    // The menu is neither Claude Code nor Codex, whatever it was started from.
    environment["HANDOFF_HARNESS"] = "none"
    environment["NODE_NO_WARNINGS"] = "1"
    // Changing "open at login" from inside the menu only writes or removes the definition.
    // Starting or stopping it through launchd would open a second menu or close this one.
    if onlyFiles { environment["HANDOFF_SERVICE_DRY_RUN"] = "1" }
    process.environment = environment
    do {
      try process.run()
    } catch {
      return Output(code: 127, out: "", err: "could not run \(command[0]): \(error.localizedDescription)")
    }
    let outData = out.fileHandleForReading.readDataToEndOfFile()
    let errData = err.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    return Output(code: process.terminationStatus, out: String(decoding: outData, as: UTF8.self), err: String(decoding: errData, as: UTF8.self))
  }

  func status() -> (Status?, String?) {
    let result = run(["status", "--json"])
    guard result.code == 0, let data = result.out.data(using: .utf8) else {
      return (nil, clean(result.err.isEmpty ? "The handoff client gave no answer." : result.err))
    }
    do {
      return (try JSONDecoder().decode(Status.self, from: data), nil)
    } catch {
      return (nil, "This menu and the handoff client are different versions. Run the Handoff install command again.")
    }
  }
}

func clean(_ text: String) -> String {
  var line = text.trimmingCharacters(in: .whitespacesAndNewlines)
  if line.hasPrefix("handoff: ") { line.removeFirst("handoff: ".count) }
  return line.prefix(1).uppercased() + line.dropFirst()
}

// ---- the menu, as data --------------------------------------------------------------------

enum Action {
  case refresh
  case quit
  case setUp
  case copy(String)
  case addAgent
  case inviteAgent
  case renameAgent(String)
  case removeAgent(String)
  case accept(String)
  case decline(String)
  case connect
  case removeContact(String)
  case hook(program: String, name: String, on: Bool)
  case watcher(on: Bool)
  case atLogin(on: Bool)
}

indirect enum Entry {
  case separator
  /** A line that says something and cannot be chosen. */
  case text(String)
  /** A line that does something. `checked` is nil for a plain action and set for a switch. */
  case action(String, checked: Bool?, Action)
  case submenu(String, [Entry])
}

let programNames = ["claude": "Claude Code", "codex": "Codex"]

func label(_ person: Contact) -> String {
  guard let name = person.name, !name.isEmpty else { return person.email }
  return "\(person.email) (“\(name)”)"
}

func plural(_ count: Int, _ one: String) -> String {
  return "\(count) \(one)\(count == 1 ? "" : "s")"
}

func entries(_ status: Status?, _ problem: String?) -> [Entry] {
  var list: [Entry] = []
  let closing: [Entry] = [.action("Refresh", checked: nil, .refresh), .action("Quit Handoff Menu", checked: nil, .quit)]
  guard let s = status else {
    return [.text(problem ?? "Checking Handoff…"), .separator] + closing
  }

  if !s.setUp {
    list.append(.text("Handoff is not set up on this Mac"))
    list.append(.action("Set Up…", checked: nil, .setUp))
    list.append(.separator)
  } else {
    let email = s.email ?? ""
    list.append(.text((s.name ?? "").isEmpty ? email : "\(s.name ?? "") — \(email)"))
    if !s.reachable {
      list.append(.text("The relay is out of reach"))
    } else if let problem = s.problem {
      list.append(.text(clean(problem)))
    } else {
      list.append(.text((s.unread ?? 0) == 0 ? "No unread messages" : plural(s.unread ?? 0, "unread message")))
    }
    list.append(.separator)

    list.append(.text("Agents"))
    for agent in s.agents {
      var notes: [String] = []
      if let program = agent.program { notes.append(programNames[program] ?? program) }
      if !agent.here { notes.append("on another machine") }
      if let unread = agent.unread, unread > 0 { notes.append("\(unread) unread") }
      let address = "\(email)/\(agent.name)"
      list.append(.submenu(agent.name + (notes.isEmpty ? "" : " — " + notes.joined(separator: ", ")), [
        .text(address),
        .action("Copy Address", checked: nil, .copy(address)),
        .action("Rename…", checked: nil, .renameAgent(agent.name)),
        .action("Remove…", checked: nil, .removeAgent(agent.name)),
      ]))
    }
    list.append(.action("Add an Agent…", checked: nil, .addAgent))
    list.append(.action("Add an Agent on Another Machine…", checked: nil, .inviteAgent))
    list.append(.separator)

    list.append(.text(s.incoming.isEmpty ? "No contact requests" : "Contact requests (\(s.incoming.count))"))
    for request in s.incoming {
      list.append(.submenu(label(request), [
        .action("Accept…", checked: nil, .accept(request.email)),
        .action("Decline", checked: nil, .decline(request.email)),
      ]))
    }
    var people: [Entry] = s.contacts.map { contact in
      .submenu(label(contact), [
        .text("Agents: " + ((contact.agents ?? []).isEmpty ? "none listed" : (contact.agents ?? []).joined(separator: ", "))),
        .action("Copy Address", checked: nil, .copy(contact.email)),
        .action("Remove Contact…", checked: nil, .removeContact(contact.email)),
      ])
    }
    people += s.outgoing.map { .text("Waiting for \($0.email) to accept") }
    if !people.isEmpty { people.append(.separator) }
    people.append(.action("Connect with Someone…", checked: nil, .connect))
    list.append(.submenu("Contacts (\(s.contacts.count))", people))
    list.append(.separator)

    list.append(.text("Notices"))
    for hook in s.hooks where hook.present {
      list.append(.action("Tell \(hook.name) sessions about new messages", checked: hook.on, .hook(program: hook.program, name: hook.name, on: !hook.on)))
    }
    list.append(.action("Watch for messages in the background", checked: s.watcher.service, .watcher(on: !s.watcher.service)))
    list.append(.separator)
  }

  if s.menu.available { list.append(.action("Open at Login", checked: s.menu.atLogin, .atLogin(on: !s.menu.atLogin))) }
  list.append(.text("Handoff \(s.version)"))
  return list + closing
}

/**
 What the client is asked to do when a line is chosen. `input` is what the person typed into the
 line's dialog. Nil for a line that needs nothing from the client, and for one that cannot be done.
 */
func command(for action: Action, input: [String], status: Status?) -> (arguments: [String], onlyFiles: Bool)? {
  let typed = { (index: Int) in index < input.count ? input[index] : "" }
  switch action {
  case .refresh, .quit, .copy:
    return nil
  case .setUp:
    var arguments = ["setup", "--email", typed(0)]
    if !typed(1).isEmpty { arguments += ["--name", typed(1)] }
    if !typed(2).isEmpty { arguments += ["--join-code", typed(2)] }
    return (arguments, false)
  case .addAgent:
    return (["agents", "add", typed(0)], false)
  case .inviteAgent:
    return (["agents", "invite", typed(0)], false)
  case .renameAgent(let name):
    return (["agents", "rename", name, typed(0)], false)
  case .removeAgent(let name):
    // An agent is removed by another one. For the agent the menu acts as, that is another
    // agent on this Mac. Without one, it cannot be removed from here.
    guard name == status?.you else { return (["agents", "remove", name], false) }
    guard let other = status?.agents.first(where: { $0.here && $0.name != name })?.name else { return nil }
    return (["--as", other, "agents", "remove", name], false)
  case .accept(let from):
    return (["accept", from], false)
  case .decline(let from):
    return (["decline", from], false)
  case .connect:
    return (["connect", typed(0)], false)
  case .removeContact(let contact):
    return (["remove", contact], false)
  case .hook(let program, _, let on):
    return (["hooks", on ? "install" : "uninstall", "--only", program], false)
  case .watcher(let on):
    return (["watch", on ? "install" : "uninstall"], false)
  case .atLogin(let on):
    // From inside the menu this only writes or removes the definition. Starting or stopping
    // it through launchd would open a second menu or close this one.
    return (["menu", on ? "install" : "uninstall"], true)
  }
}

/** Finds a line by the start of its title, and inside submenus by the start of each title on the way. */
func find(_ path: [String], in list: [Entry]) -> Action? {
  guard let first = path.first else { return nil }
  for entry in list {
    switch entry {
    case .action(let title, _, let action) where path.count == 1 && title.hasPrefix(first):
      return action
    case .submenu(let title, let children) where path.count > 1 && title.hasPrefix(first):
      if let found = find(Array(path.dropFirst()), in: children) { return found }
    default:
      continue
    }
  }
  return nil
}

func dump(_ list: [Entry], indent: String = "") -> String {
  var lines: [String] = []
  for entry in list {
    switch entry {
    case .separator: lines.append(indent + "---")
    case .text(let text): lines.append(indent + text)
    case .action(let title, let checked, _): lines.append(indent + (checked == nil ? "> " : checked! ? "[x] " : "[ ] ") + title)
    case .submenu(let title, let children):
      lines.append(indent + title + ":")
      lines.append(dump(children, indent: indent + "  "))
    }
  }
  return lines.joined(separator: "\n")
}

// ---- the menu, on screen ------------------------------------------------------------------

final class Box: NSObject {
  let action: Action
  init(_ action: Action) {
    self.action = action
  }
}

final class Controller: NSObject, NSMenuDelegate {
  let client: Client
  let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  let menu = NSMenu()
  var status: Status?
  var problem: String?
  var refreshing = false
  /** Set by --open: the menu opens by itself once, after the first answer from the client. */
  var openWhenLoaded = false
  /** Set by --picture: where to save a picture of the open menu before exiting. */
  var picture: String?

  init(client: Client) {
    self.client = client
    super.init()
    menu.autoenablesItems = false
    menu.delegate = self
    item.menu = menu
    if let image = NSImage(systemSymbolName: "arrow.left.arrow.right", accessibilityDescription: "Handoff") {
      image.isTemplate = true
      item.button?.image = image
      item.button?.imagePosition = .imageLeading
    } else {
      item.button?.title = "Handoff"
    }
    render()
    refresh()
    Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in self?.refresh() }
  }

  func menuWillOpen(_ menu: NSMenu) {
    refresh()
  }

  func refresh() {
    if refreshing { return }
    refreshing = true
    DispatchQueue.global().async {
      let (status, problem) = self.client.status()
      DispatchQueue.main.async {
        self.refreshing = false
        if status != nil { self.status = status }
        self.problem = problem
        self.render()
        if self.openWhenLoaded {
          self.openWhenLoaded = false
          if self.picture != nil {
            // The open menu keeps the main thread busy, so the picture is taken from a timer
            // that also runs while a menu is tracked.
            let timer = Timer(timeInterval: 1.0, repeats: false) { _ in self.takePicture() }
            RunLoop.main.add(timer, forMode: .common)
          }
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { self.item.button?.performClick(nil) }
        }
      }
    }
  }

  func render() {
    // The number next to the icon: unread messages plus contact requests that wait.
    let waiting = (status?.unread ?? 0) + (status?.incoming.count ?? 0)
    if item.button?.image != nil { item.button?.title = waiting > 0 ? " \(waiting)" : "" }
    menu.removeAllItems()
    fill(menu, entries(status, problem))
  }

  /** Draws this program's own menu window into a file. Nothing else on the screen is captured. */
  func takePicture() {
    var code: Int32 = 2
    let windows = NSApp.windows.filter { $0.isVisible && $0.frame.height > 60 }
    if let window = windows.max(by: { $0.frame.height < $1.frame.height }), let view = window.contentView?.superview ?? window.contentView,
       let image = view.bitmapImageRepForCachingDisplay(in: view.bounds), let path = picture {
      view.cacheDisplay(in: view.bounds, to: image)
      if let data = image.representation(using: .png, properties: [:]) {
        try? data.write(to: URL(fileURLWithPath: path))
        code = 0
      }
    }
    menu.cancelTracking()
    exit(code)
  }

  func fill(_ menu: NSMenu, _ list: [Entry]) {
    for entry in list {
      switch entry {
      case .separator:
        menu.addItem(.separator())
      case .text(let text):
        let line = NSMenuItem(title: text, action: nil, keyEquivalent: "")
        line.isEnabled = false
        menu.addItem(line)
      case .action(let title, let checked, let action):
        let line = NSMenuItem(title: title, action: #selector(chosen(_:)), keyEquivalent: "")
        line.target = self
        line.state = checked == true ? .on : .off
        line.representedObject = Box(action)
        menu.addItem(line)
      case .submenu(let title, let children):
        let line = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        let inner = NSMenu()
        inner.autoenablesItems = false
        fill(inner, children)
        line.submenu = inner
        menu.addItem(line)
      }
    }
  }

  // ---- dialogs ----

  /** Asks for one or more lines of text. Returns nil when the person cancels or leaves the first one empty. */
  func ask(_ title: String, _ message: String, fields: [String], button: String) -> [String]? {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = message
    alert.addButton(withTitle: button)
    alert.addButton(withTitle: "Cancel")
    let box = NSView(frame: NSRect(x: 0, y: 0, width: 300, height: CGFloat(fields.count) * 30 - 6))
    var inputs: [NSTextField] = []
    for (index, placeholder) in fields.enumerated() {
      let input = NSTextField(frame: NSRect(x: 0, y: CGFloat(fields.count - 1 - index) * 30, width: 300, height: 24))
      input.placeholderString = placeholder
      box.addSubview(input)
      inputs.append(input)
    }
    for (index, input) in inputs.enumerated() where index + 1 < inputs.count { input.nextKeyView = inputs[index + 1] }
    alert.accessoryView = box
    alert.window.initialFirstResponder = inputs.first
    guard alert.runModal() == .alertFirstButtonReturn else { return nil }
    let values = inputs.map { $0.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }
    return values.first?.isEmpty == false ? values : nil
  }

  func confirm(_ title: String, _ message: String, button: String) -> Bool {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = message
    alert.addButton(withTitle: button)
    alert.addButton(withTitle: "Cancel")
    return alert.runModal() == .alertFirstButtonReturn
  }

  /** Shows a message. With `copy`, a second button puts that text on the clipboard. */
  func tell(_ title: String, _ message: String, copy: String? = nil) {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = message
    alert.addButton(withTitle: copy == nil ? "OK" : "Copy Command")
    if copy != nil { alert.addButton(withTitle: "Close") }
    if alert.runModal() == .alertFirstButtonReturn, let copy = copy { put(copy) }
  }

  func put(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }

  /** Runs the client away from the main thread, reports a failure, and shows the new state. */
  func act(_ arguments: [String], onlyFiles: Bool = false, then: ((Output) -> Void)? = nil) {
    DispatchQueue.global().async {
      let result = self.client.run(arguments, onlyFiles: onlyFiles)
      DispatchQueue.main.async {
        if result.code != 0 {
          self.tell("Handoff could not do that", clean(result.err.isEmpty ? result.out : result.err))
        } else {
          then?(result)
        }
        self.refresh()
      }
    }
  }

  // ---- what each line does ----

  @objc func chosen(_ sender: NSMenuItem) {
    guard let box = sender.representedObject as? Box else { return }
    let action = box.action
    let email = status?.email ?? "your account"
    // What the person types or confirms for this line. Nil means they cancelled.
    var input: [String]? = []
    var done: ((Output) -> Void)?
    switch action {
    case .refresh:
      return refresh()
    case .quit:
      return NSApp.terminate(nil)
    case .copy(let text):
      return put(text)
    case .setUp:
      input = ask("Set up Handoff", "Your work email identifies you to your contacts. The join code is only needed when the relay asks for one.", fields: ["Email", "Your name (optional)", "Join code (optional)"], button: "Set Up")
    case .addAgent:
      input = ask("Add an agent", "Each of your AIs gets its own name under \(email). Name it claude or codex to make it the agent of that program on this Mac.", fields: ["Name, such as codex"], button: "Add")
    case .inviteAgent:
      input = ask("Add an agent on another machine", "Choose the name that machine's agent will have. You get a command to run there. It works once, for 15 minutes.", fields: ["Name, such as laptop"], button: "Make Command")
      done = { result in
        let command = result.out.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.first { $0.hasPrefix("handoff setup ") } ?? ""
        self.tell("Run this on the other machine", result.out.trimmingCharacters(in: .whitespacesAndNewlines), copy: command)
      }
    case .renameAgent(let name):
      input = ask("Rename \(name)", "Its address changes to \(email)/<new name>. Messages already sent to it stay with it.", fields: ["New name"], button: "Rename")
    case .removeAgent(let name):
      if command(for: action, input: [], status: status) == nil {
        return tell("This is the only agent on this Mac", "Add another agent first, then remove this one.")
      }
      input = confirm("Remove the agent \(name)?", "\(email)/\(name) stops working. What it had not read goes to your other agents.", button: "Remove") ? [] : nil
    case .accept(let from):
      input = confirm("Accept \(from) as a contact?", "The relay does not verify email addresses. Accept only when you know this request is from them, for example because they told you through another channel.", button: "Accept") ? [] : nil
    case .decline:
      break
    case .connect:
      input = ask("Connect with someone", "They get a request, and you can message each other once they accept it.", fields: ["Their work email"], button: "Send Request")
    case .removeContact(let contact):
      input = confirm("Remove \(contact)?", "Neither of you can message the other until you connect again.", button: "Remove") ? [] : nil
    case .hook(let program, let name, let on):
      done = { _ in
        if on && program == "codex" {
          self.tell("Codex needs your review", "Codex runs new or changed hooks only after you review them. Open Codex, run /hooks, and trust the two Handoff hooks.")
        } else if on {
          self.tell("\(name) sessions will hear about new messages", "New sessions pick this up. Sessions that are already open may need a restart.")
        }
      }
    case .watcher, .atLogin:
      break
    }
    guard let typed = input, let request = command(for: action, input: typed, status: status) else { return }
    act(request.arguments, onlyFiles: request.onlyFiles, then: done)
  }
}

// ---- start --------------------------------------------------------------------------------

var arguments = Array(CommandLine.arguments.dropFirst())
var command: [String] = []
if let index = arguments.firstIndex(of: "--handoff") {
  // Everything after --handoff is the client: one program, or a runtime and a script.
  command = Array(arguments[(index + 1)...])
  arguments = Array(arguments[..<index])
}
if command.isEmpty {
  let beside = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().appendingPathComponent("handoff").path
  command = [FileManager.default.isExecutableFile(atPath: beside) ? beside : NSHomeDirectory() + "/.handoff/bin/handoff"]
}
let client = Client(command: command)

if arguments.contains("--dump") {
  let (status, problem) = client.status()
  print(dump(entries(status, problem)))
  exit(status == nil ? 1 : 0)
}

if let index = arguments.firstIndex(of: "--choose"), index + 1 < arguments.count {
  let (status, problem) = client.status()
  let path = arguments[index + 1].components(separatedBy: " > ")
  var input: [String] = []
  for (position, argument) in arguments.enumerated() where argument == "--input" && position + 1 < arguments.count { input.append(arguments[position + 1]) }
  guard let action = find(path, in: entries(status, problem)) else {
    FileHandle.standardError.write("no such line in the menu: \(arguments[index + 1])\n".data(using: .utf8)!)
    exit(1)
  }
  guard let request = command(for: action, input: input, status: status) else {
    FileHandle.standardError.write("that line asks nothing of the client\n".data(using: .utf8)!)
    exit(3)
  }
  let result = client.run(request.arguments, onlyFiles: request.onlyFiles)
  print(result.out, terminator: "")
  FileHandle.standardError.write(result.err.data(using: .utf8)!)
  exit(result.code)
}

// One menu at a time: a second one that starts, such as at login while one is open, ends at once.
let lockFolder = ProcessInfo.processInfo.environment["HANDOFF_HOME"] ?? NSHomeDirectory() + "/.handoff"
try? FileManager.default.createDirectory(atPath: lockFolder, withIntermediateDirectories: true)
let lock = open(lockFolder + "/menu.lock", O_CREAT | O_RDWR, 0o600)
if lock >= 0 && flock(lock, LOCK_EX | LOCK_NB) != 0 { exit(0) }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let controller = Controller(client: client)
controller.openWhenLoaded = arguments.contains("--open")
if let index = arguments.firstIndex(of: "--picture"), index + 1 < arguments.count {
  controller.picture = arguments[index + 1]
  controller.openWhenLoaded = true
}
app.run()
