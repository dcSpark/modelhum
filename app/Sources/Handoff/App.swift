// The Handoff app: an item in the menu bar and one window.
//
//   Handoff                      opens with its window
//   Handoff --background         starts in the menu bar only, as it does at login
//   Handoff --picture <file.png> [--section channels|devices|people|settings] [--sign-in]
//                                saves a picture of the window, drawn from the app's own
//                                views, and exits. This is how the screens are checked. With
//                                --sign-in the picture is of the sign-in sheet, and with
//                                --menu-bar it is of the app's item in the menu bar. A Mac that
//                                is not set up shows its setup screen instead of a section. A
//                                sheet that is on show is drawn over the window, dimmed behind it.
//   Handoff --do <action> [<value>...]
//                                does what a button in the window does, prints what the app
//                                then knows as JSON, and exits. This is how the buttons are
//                                checked. The actions are listed in `perform` below. With
//                                --picture <file.png> [--section …] before --do, it also saves
//                                a picture of the window after the action, which is how a screen
//                                that only an action reaches is looked at.
//   Handoff --notify <text>      shows a notification as the Handoff app and exits, without a
//                                window or a menu bar item. The watcher runs it. See Notices.swift.
//
// A run with --do, or with --picture of the window, never uses the person's own sign-in. The
// tests give a token of their own instead. Channels and conversations need none: they come from
// the client on this Mac.

import AppKit
import ClerkKit
import SwiftUI

@main
enum Start {
  static func main() {
    // First, so that nothing the app starts carries an AI program's variables. See AgentVariables.
    let removed = AgentVariables.removeFromThisApp()
    let arguments = CommandLine.arguments
    if let index = arguments.firstIndex(of: "--notify") {
      Notices.show(index + 1 < arguments.count ? arguments[index + 1] : "")
    }
    AppLog.write("launch: Handoff \(AppModel.version), pid \(ProcessInfo.processInfo.processIdentifier), arguments [\(arguments.dropFirst().joined(separator: " "))], removed agent variables: \(removed.isEmpty ? "none" : removed.joined(separator: ", "))")
    HandoffApp.main()
  }
}

struct HandoffApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @StateObject private var model = AppDelegate.model

  var body: some Scene {
    Window("Handoff", id: "main") {
      RootView()
        .environmentObject(model)
        .environment(Clerk.shared)
        // What comes to the app through its own address: a program on this Mac that asks for
        // an agent, or a social sign-in on its way back.
        .onOpenURL { url in AppDelegate.opened(url) }
    }
    .windowStyle(.hiddenTitleBar)
    .defaultSize(width: 1040, height: 680)

    MenuBarExtra {
      MenuContent().environmentObject(model)
    } label: {
      // The number counts unread messages, and the contact requests and computers asking to
      // join that wait for the person here.
      let waiting = model.unread + model.waiting + model.joinsToAnswer.count
      Image(systemName: "arrow.left.arrow.right")
      if waiting > 0 { Text("\(waiting)") }
      WindowOpener()
    }
  }
}

/// Keeps the way to open the window where the rest of the app can reach it. The menu bar item is
/// there for as long as the app runs, also while the window is closed.
struct WindowOpener: View {
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    Color.clear.frame(width: 0, height: 0).onAppear { AppDelegate.openMain = { openWindow(id: "main") } }
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  @MainActor static let model = AppModel()
  /// Opens the window from outside a view. Set once the menu bar item is drawn.
  @MainActor static var openMain: (() -> Void)?

  /// Brings the window to the front, opening it if it was closed.
  @MainActor static func showWindow() {
    NSApp.activate(ignoringOtherApps: true)
    if let window = NSApp.windows.first(where: { $0.identifier?.rawValue.contains("main") == true && $0.isVisible }) {
      window.makeKeyAndOrderFront(nil)
    } else {
      openMain?()
    }
  }

  /// Writes a line to the file a developer named with HANDOFF_TRACE_FILE. It is how a request
  /// that reaches the running app is followed, since nothing else shows it outside the window.
  static var traceFile: String? { ProcessInfo.processInfo.environment["HANDOFF_TRACE_FILE"].flatMap { $0.isEmpty ? nil : $0 } }

  static func trace(_ line: String) {
    guard let path = traceFile else { return }
    let data = Data((line + "\n").utf8)
    if let handle = FileHandle(forWritingAtPath: path) {
      handle.seekToEndOfFile()
      handle.write(data)
      try? handle.close()
    } else {
      try? data.write(to: URL(fileURLWithPath: path))
    }
  }

  /// Something came to the app through its own address: the answer of a sign-in service.
  static func opened(_ url: URL) {
    Task { @MainActor in _ = try? await Clerk.shared.handle(url) }
  }

  func application(_ application: NSApplication, open urls: [URL]) {
    urls.forEach(AppDelegate.opened)
  }

  func applicationWillFinishLaunching(_ notification: Notification) {
    Notices.listen()
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let arguments = CommandLine.arguments
    // At login the app lives in the menu bar until the person opens it. A run that only does
    // one action for a test shows no window either, unless it takes a picture of it.
    if arguments.contains("--background") || (arguments.contains("--do") && !arguments.contains("--picture")) {
      DispatchQueue.main.async { NSApp.windows.filter { $0.identifier?.rawValue.contains("main") == true }.forEach { $0.close() } }
    } else {
      NSApp.activate(ignoringOtherApps: true)
    }
    Task { @MainActor in
      if let index = arguments.firstIndex(of: "--section"), index + 1 < arguments.count, let section = Section(rawValue: arguments[index + 1]) {
        AppDelegate.model.section = section
      }
      await AppDelegate.model.start()
      if let index = arguments.firstIndex(of: "--do"), index + 1 < arguments.count {
        let code = await perform(arguments[index + 1], Array(arguments[(index + 2)...]))
        if let picture = arguments.firstIndex(of: "--picture"), picture < index, picture + 1 < arguments.count {
          // Open and in front, as a run with --picture alone is, and laid out before it is drawn.
          // A window that is not ready yet gets a few more tries.
          AppDelegate.showWindow()
          var saved = false
          for _ in 0..<4 where !saved {
            try? await Task.sleep(nanoseconds: 900_000_000)
            saved = savePicture(to: arguments[picture + 1])
          }
          if !saved { exit(2) }
        }
        exit(code)
      }
      if let index = arguments.firstIndex(of: "--picture"), index + 1 < arguments.count {
        let signIn = arguments.contains("--sign-in")
        let menuBar = arguments.contains("--menu-bar")
        if !menuBar { AppDelegate.showWindow() }
        if signIn { AppDelegate.model.signingIn = true }
        // Give the views a moment to lay out what was just loaded. The sign-in sheet asks
        // the sign-in service what it offers first, which takes longer.
        try? await Task.sleep(nanoseconds: signIn ? 4_000_000_000 : 900_000_000)
        exit(savePicture(to: arguments[index + 1], sheet: signIn, menuBar: menuBar) ? 0 : 2)
      }
      // With the watcher on, its notifications are shown as this app. macOS asks the person
      // about that once.
      if AppDelegate.model.status?.watcher.service == true { await Notices.ask() }
    }
  }

  /// Does what a button does, through the same code the button runs, and prints the state after it.
  ///
  ///   show
  ///   accept | decline | connect | remove-contact <email>
  ///   add-agent <program>                           gives an AI on this Mac its agent
  ///   set-up                                        sets this Mac up, as the person approves it on the page
  ///   set-up-here                                   asks to set this Mac up, and shows the request to approve in the app
  ///   approve-here [<agent>...] | decline-here      answers this Mac's request in the app, with these agents or all
  ///   review-code <code>                            shows another computer's request in the app, to approve
  ///   approve-code <code> [<agent>...]              approves another computer's request in the app
  ///   open-code <code>                              opens the page that approves another computer's code
  ///   open-waiting                                  opens the page for this Mac's request that waits
  ///   rename-agent <device>/<agent> <new name>
  ///   remove-agent <device>/<agent>
  ///   default-agent <device>/<agent>                the person's email now reaches it
  ///   device-default <device>/<agent>               its device's address now reaches it
  ///   rename-device <device> <new name>
  ///   remove-device <device>
  ///   hook <program> on|off, open-at-login on|off
  ///   check-updates, update
  ///   export-logs                                   has the client write `handoff logs` into a file
  ///   thread <thread-id>                            shows a channel, or a conversation outside channels
  ///   mark-read <thread-id>|<message-id>            marks what this Mac's agents have not read of it as read
  ///   delete <thread-id>|<message-id>               removes it from this Mac, as the person confirmed it
  ///   close-channel <channel-id> [<when>]           closes or leaves a channel, now or at <when>: 1h, 1d, or 2026-11-20T18:00
  ///   factory-reset                                 Restore to factory settings, as the person confirmed it
  ///   finish-onboarding                             leaves the setup screen for Devices
  ///   open-add-device                               opens Add device, in Devices
  ///   open-add-ai                                   opens Add an AI, for the computer on show
  ///   make-ai-code <minutes>|never [--ai-name <name>] [--computer-name <name>]
  ///                                                 makes the invite for Add an AI's line, lasting that long,
  ///                                                 with the names typed in its fields
  ///   cancel-codes                                  cancels every invite code that waits to be used
  ///   approve-join | decline-join <join-id>         answers a computer that asks to join, as its card in Devices does
  ///
  /// The exit code is 3 when the action left a
  /// problem for the person, and 1 when the action or what it names is unknown.
  @MainActor private func perform(_ action: String, _ values: [String]) async -> Int32 {
    let model = AppDelegate.model
    let value = { (index: Int) in index < values.count ? values[index] : "" }
    let person = { (email: String) in (model.people.incoming + model.people.contacts).first { $0.email == email } ?? Person(email: email, name: nil, agents: nil, verified: nil) }
    let unknown = { (what: String) -> Int32 in
      FileHandle.standardError.write(Data("\(what)\n".utf8))
      return 1
    }
    // An agent is named as the client names one on any device.
    var agent: AgentRow? { model.agentRows.first { $0.onDevice == value(0) } }
    switch action {
    case "show": break
    case "accept": await model.answer(person(value(0)), accept: true)
    case "decline": await model.answer(person(value(0)), accept: false)
    case "connect": await model.connect(value(0))
    case "remove-contact": await model.remove(person(value(0)))
    case "add-agent": await model.addAgent(for: value(0))
    case "set-up": await model.setUpThisMac()
    case "set-up-here": await model.setUpHere()
    case "approve-here", "decline-here":
      if model.approval == nil { await model.reviewWaitingRequest() }
      guard model.approval != nil else { return unknown("no request of this Mac waits") }
      if !values.isEmpty { model.approval?.ticked = Set(values) }
      await model.answerHere(approve: action == "approve-here")
    case "review-code":
      guard let code = AppModel.linkCode(value(0)) else { return unknown("not a code: \(value(0))") }
      await model.reviewCode(code)
    case "approve-code":
      guard let code = AppModel.linkCode(value(0)) else { return unknown("not a code: \(value(0))") }
      await model.reviewCode(code)
      if model.approval != nil {
        if values.count > 1 { model.approval?.ticked = Set(values.dropFirst()) }
        await model.answerHere(approve: true)
      }
    case "open-waiting": model.openWaitingRequest()
    case "open-code":
      guard let code = AppModel.linkCode(value(0)) else { return unknown("not a code: \(value(0))") }
      model.approveCode(code)
    case "rename-agent", "remove-agent", "default-agent", "device-default":
      guard let agent else { return unknown("no agent \(value(0))") }
      switch action {
      case "rename-agent": await model.renameAgent(agent, to: value(1))
      case "remove-agent": await model.removeAgent(agent)
      case "default-agent": await model.makeDefault(agent, of: .identity)
      default: await model.makeDefault(agent, of: .device)
      }
    case "rename-device": await model.renameDevice(value(0), to: value(1))
    case "remove-device": await model.removeDevice(value(0))
    case "hook":
      guard let hook = model.status?.hooks.first(where: { $0.program == value(0) }) else { return unknown("no hook for \(value(0))") }
      await model.setHook(hook, on: value(1) == "on")
    case "open-at-login": await model.setOpenAtLogin(on: value(0) == "on")
    case "check-updates": await model.checkForUpdates()
    // The person looks for a newer release and has it installed.
    case "update":
      await model.checkForUpdates()
      await model.installUpdate()
    case "thread": await model.select(value(0))
    case "mark-read": await model.markRead(value(0))
    case "delete": await model.delete(value(0))
    case "close-channel": await model.closeChannel(value(0), at: values.count > 1 ? value(1) : nil)
    case "factory-reset": await model.factoryReset()
    case "export-logs": await model.exportLogs()
    case "finish-onboarding": model.finishOnboarding()
    case "open-add-device": model.addingDevice = true
    case "open-add-ai": model.addingAI = true
    case "make-ai-code":
      if value(0) == "never" { model.aiCodeMinutes = nil } else if let minutes = Int(value(0)), minutes > 0 { model.aiCodeMinutes = minutes } else { return unknown("make-ai-code takes minutes or never, not \(value(0))") }
      // The names as the person types them, a good one or not.
      var rest = values.dropFirst()
      while let field = rest.popFirst() {
        guard let typed = rest.popFirst(), field == "--ai-name" || field == "--computer-name" else { return unknown("make-ai-code takes --ai-name <name> and --computer-name <name>, not \(field)") }
        if field == "--ai-name" { model.aiLineAgent = typed } else { model.aiLineDevice = typed }
      }
      await model.makeAICode()
    case "cancel-codes":
      await model.loadWaitingCodes()
      for code in model.waitingCodes { await model.cancelCode(code.id) }
    case "approve-join", "decline-join":
      guard let join = model.joins.first(where: { $0.id == value(0) }) else { return unknown("no computer asks to join with the id \(value(0))") }
      // As its card in Devices: one whose line was made elsewhere is answered there, and one
      // that does not match the line made here can only be declined.
      if join.verified == nil { return unknown("\(join.device) asks to join with a line made on another computer, which answers it") }
      if action == "approve-join", join.verified == false { return unknown("\(join.device) does not match the line made here, so it can only be declined") }
      await model.answerJoin(join, approve: action == "approve-join")
    default:
      return unknown("unknown action \(action)")
    }
    // What a message shows. One that is held has its reason and no text.
    let shown = { (message: Message) -> [String: Any] in
      switch message.content {
      case .held(let why): ["title": "", "text": "", "held": why]
      case .open(let title, let text): ["title": title, "text": text, "held": ""]
      }
    }
    let flag = { (known: Bool?) -> Any in known ?? NSNull() }
    let channels = model.channelList
    let state: [String: Any] = [
      "signedIn": model.signedIn,
      "relayHasSignIn": model.relayHasSignIn,
      "email": model.email ?? "",
      "device": model.status?.device ?? "",
      "unread": model.unread,
      "conversations": model.conversations.map { shown($0.last).merging(["id": $0.id, "messages": $0.messages, "unread": $0.unread, "with": counterpart($0.last)]) { $1 } },
      "messages": model.messages.map { shown($0).merging(["id": $0.id, "from": $0.from.address, "to": $0.to.address, "incoming": $0.incoming, "encrypted": $0.encrypted, "client": $0.client ?? ""]) { $1 } },
      // This Mac's ends of channels, as the client lists them, each with the group that Channels
      // lists its channel in: active, waiting, idle or closed.
      "channels": model.channels.map { end in ["id": end.id, "agent": end.agent, "peer": end.peer ?? NSNull(), "role": end.role, "state": channels.channel(end.id)?.state.rawValue ?? ""] as [String: Any] },
      "channelsProblem": model.channelsProblem ?? "",
      "contacts": model.people.contacts.map { ["email": $0.email, "verified": $0.verified ?? false, "agents": ($0.agents ?? []).map { ["address": $0.address, "default": $0.isDefault] }] },
      "incoming": model.people.incoming.map { ["email": $0.email, "verified": $0.verified ?? false] },
      "outgoing": model.people.outgoing.map(\.email),
      // Each device with what Devices says of its version of Handoff (rule P-23).
      "devices": model.devices.map { device in
        let version = model.handoffVersion(email: model.status?.email ?? model.email ?? "", device: device.name)
        return ["name": device.name, "thisMac": device.thisMac, "agents": device.agents.map(\.name), "handoff": VersionLabel(version: version, mine: model.status?.version).words] as [String: Any]
      },
      "agents": model.agentRows.map { ["name": $0.name, "device": $0.device, "address": $0.address, "here": $0.here, "program": $0.program ?? "", "default": flag($0.isDefault), "deviceDefault": flag($0.deviceDefault)] },
      "hooks": (model.status?.hooks ?? []).map { ["program": $0.program, "on": $0.on] },
      "programs": model.programsHere,
      "asking": model.status?.asking?.code ?? "",
      "approval": model.approval.map { ["code": $0.code, "address": $0.request.address, "agents": $0.request.agents.map(\.agent), "thisMac": $0.thisMac] as [String: Any] } ?? [:],
      "approvedElsewhere": model.approvedElsewhere ?? "",
      "unconnected": model.unconnectedHere,
      "watcher": model.status?.watcher.service ?? false,
      "openAtLogin": model.status?.menu.atLogin ?? false,
      "loginItemOff": model.loginItemOff,
      "update": model.update.summary,
      "exportedLogs": model.exportedLogs ?? "",
      "prompts": (model.config?.install?.prompts ?? []).map(\.id),
      "problem": model.problem ?? "",
      "clientProblem": model.clientProblem?.message ?? "",
      "notice": model.notice ?? "",
      "signInRefused": model.signInRefused ?? "",
      "onboarding": model.onboarding,
      "steps": Dictionary(uniqueKeysWithValues: model.onboardingSteps.map { ($0.rawValue, model.state(of: $0).rawValue) }),
      "section": model.section.rawValue,
      // "Who your addresses reach" in Devices, line by line, and the sheet on show over Devices:
      // addDevice, approve, addAI, or "".
      "routes": model.email.map { email in routes(email: email, devices: model.devices).map(\.line) } ?? [],
      "sheet": model.devicesSheet?.rawValue ?? "",
      // The line in Add an AI, with its invite and the names that are good, what each name field
      // says about what was typed in it, and the codes that wait.
      "aiLine": model.aiLine ?? "",
      "aiLineProblems": ["ai": AppModel.nameProblem(model.aiLineAgent) ?? "", "computer": AppModel.nameProblem(model.aiLineDevice) ?? ""],
      // The menu bar item's menu: what waits, line by line, from Channels to the computers that
      // ask to join and the contact requests.
      "menu": model.menuList.lines,
      "waitingCodes": model.waitingCodes.map { ["device": $0.device ?? "", "lasting": $0.expires == nil] },
      // The computers that ask to join, as Devices shows them, and why the client could not list them.
      "joins": model.joins.map { ["id": $0.id, "device": $0.device, "agent": $0.agent, "verified": flag($0.verified)] },
      "joinsProblem": model.joinsProblem ?? "",
    ]
    if let data = try? JSONSerialization.data(withJSONObject: state, options: [.sortedKeys]) { print(String(decoding: data, as: UTF8.self)) }
    return model.problem == nil ? 0 : 3
  }

  /// Keeps running in the menu bar when the window is closed.
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  /// Draws the app's own window into a file. Nothing else on the screen is captured. Says on
  /// standard error why it could not, which is all a test on another machine has to go by.
  @MainActor private func savePicture(to path: String, sheet: Bool = false, menuBar: Bool = false) -> Bool {
    let why = { (reason: String) -> Bool in
      let seen = NSApp.windows.map { "\($0.className) \($0.isVisible ? "shown" : "hidden") \(Int($0.frame.width))x\(Int($0.frame.height))" }.joined(separator: ", ")
      FileHandle.standardError.write(Data("picture: \(reason). Windows: \(seen)\n".utf8))
      return false
    }
    // The item in the menu bar is a small window of its own.
    let windows = menuBar ? NSApp.windows.filter { $0.className.contains("StatusBar") } : NSApp.windows.filter { $0.isVisible && $0.frame.height > 300 && (!sheet || $0.isSheet) }
    guard let window = windows.max(by: { $0.frame.width < $1.frame.width }) else { return why("no window to draw") }
    guard let view = window.contentView, view.bounds.width > 0, view.bounds.height > 0, var image = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return why("the window has nothing to draw") }
    view.cacheDisplay(in: view.bounds, to: image)
    // A sheet is a window of its own, so a picture of the window alone would miss it.
    if !sheet, let over = window.attachedSheet {
      guard let both = drawing(over, onto: image, of: view) else { return why("the sheet could not be drawn over the window") }
      image = both
    }
    guard let data = image.representation(using: .png, properties: [:]) else { return why("the drawing could not be made into a PNG") }
    do {
      try data.write(to: URL(fileURLWithPath: path))
      return true
    } catch {
      return why("the file could not be written: \(error.localizedDescription)")
    }
  }

  /// The picture of a window with its sheet over it, where the sheet is on the screen, and the
  /// window dimmed behind it, as the person sees them.
  @MainActor private func drawing(_ sheet: NSWindow, onto picture: NSBitmapImageRep, of view: NSView) -> NSBitmapImageRep? {
    guard let content = sheet.contentView, content.bounds.width > 0, content.bounds.height > 0, let window = view.window,
          let drawn = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { return nil }
    content.cacheDisplay(in: content.bounds, to: drawn)
    guard let below = picture.cgImage, let above = drawn.cgImage, let space = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(data: nil, width: picture.pixelsWide, height: picture.pixelsHigh, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    let whole = CGRect(x: 0, y: 0, width: picture.pixelsWide, height: picture.pixelsHigh)
    context.draw(below, in: whole)
    context.setFillColor(CGColor(gray: 0, alpha: 0.4))
    context.fill(whole)
    // Both places are in screen points, which start at the bottom left, as the context does.
    let scale = CGFloat(picture.pixelsWide) / view.bounds.width
    let base = window.convertToScreen(view.convert(view.bounds, to: nil))
    let top = sheet.convertToScreen(content.convert(content.bounds, to: nil))
    let place = CGRect(x: (top.minX - base.minX) * scale, y: (top.minY - base.minY) * scale, width: top.width * scale, height: top.height * scale)
    context.addPath(CGPath(roundedRect: place, cornerWidth: 10 * scale, cornerHeight: 10 * scale, transform: nil))
    context.clip()
    context.draw(above, in: place)
    guard let both = context.makeImage() else { return nil }
    let drawing = NSBitmapImageRep(cgImage: both)
    drawing.size = picture.size
    return drawing
  }
}
