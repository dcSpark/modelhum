// The Handoff app: an item in the menu bar and one window.
//
//   Handoff                      opens with its window
//   Handoff --background         starts in the menu bar only, as it does at login
//   Handoff --picture <file.png> [--section conversations|connections|settings|install] [--sign-in]
//                                saves a picture of the window, drawn from the app's own
//                                views, and exits. This is how the screens are checked. With
//                                --sign-in the picture is of the sign-in sheet, and with
//                                --menu-bar it is of the app's item in the menu bar.
//   Handoff --do <action> [<value>...]
//                                does what a button in the window does, prints what the app
//                                then knows as JSON, and exits. This is how the buttons are
//                                checked. The actions are listed in `perform` below.
//   Handoff --notify <text>      shows a notification as the Handoff app and exits, without a
//                                window or a menu bar item. The watcher runs it. See Notices.swift.
//
// A run with --do, or with --picture of the window, never uses the person's own sign-in. The
// tests give a token of their own instead.

import AppKit
import ClerkKit
import SwiftUI

@main
enum Start {
  static func main() {
    let arguments = CommandLine.arguments
    if let index = arguments.firstIndex(of: "--notify") {
      Notices.show(index + 1 < arguments.count ? arguments[index + 1] : "")
    }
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
      // The number counts unread messages and contact requests that wait.
      let waiting = model.unread + model.waiting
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

struct MenuContent: View {
  @EnvironmentObject var model: AppModel
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    Button("Open Handoff") {
      openWindow(id: "main")
      NSApp.activate(ignoringOtherApps: true)
    }
    Divider()
    if let email = model.email { Text(verbatim: email) }
    Text(model.unread == 0 ? "No unread messages" : "\(model.unread) unread message\(model.unread == 1 ? "" : "s")")
    if model.waiting > 0 { Text("\(model.waiting) contact request\(model.waiting == 1 ? "" : "s") waiting") }
    Divider()
    Button("Check for Updates…") {
      model.section = .settings
      openWindow(id: "main")
      NSApp.activate(ignoringOtherApps: true)
      Task { await model.checkForUpdates() }
    }
    Button("Quit Handoff") { NSApp.terminate(nil) }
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

  /// Something came to the app through its own address.
  static func opened(_ url: URL) {
    Task { @MainActor in
      if let request = AgentRequest(link: url) {
        showWindow()
        model.agentAsked(request)
        guard traceFile != nil else { return }
        trace("asked for \(request.agent); waiting for the person: \(model.asked != nil)")
        try? await Task.sleep(nanoseconds: 2_500_000_000)
        let main = NSApp.windows.first { $0.identifier?.rawValue.contains("main") == true }
        trace("window on show: \(main?.isVisible == true); dialog on show: \(main?.attachedSheet != nil || NSApp.modalWindow != nil)")
      } else {
        _ = try? await Clerk.shared.handle(url)
      }
    }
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
    // one action for a test shows no window either.
    if arguments.contains("--background") || arguments.contains("--do") {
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
        exit(await perform(arguments[index + 1], Array(arguments[(index + 2)...])))
      }
      if let index = arguments.firstIndex(of: "--picture"), index + 1 < arguments.count {
        let signIn = arguments.contains("--sign-in")
        if signIn { AppDelegate.model.signingIn = true }
        // Give the views a moment to lay out what was just loaded. The sign-in sheet asks
        // the sign-in service what it offers first, which takes longer.
        try? await Task.sleep(nanoseconds: signIn ? 4_000_000_000 : 900_000_000)
        exit(savePicture(to: arguments[index + 1], sheet: signIn, menuBar: arguments.contains("--menu-bar")) ? 0 : 2)
      }
      // With the watcher on, its notifications are shown as this app. macOS asks the person
      // about that once.
      if AppDelegate.model.status?.watcher.service == true { await Notices.ask() }
    }
  }

  /// Does what a button does, through the same code the button runs, and prints the state after it.
  @MainActor private func perform(_ action: String, _ values: [String]) async -> Int32 {
    let model = AppDelegate.model
    let value = { (index: Int) in index < values.count ? values[index] : "" }
    let person = { (email: String) in (model.people.incoming + model.people.contacts).first { $0.email == email } ?? Person(email: email, name: nil, agents: nil, verified: nil) }
    switch action {
    case "show": break
    case "accept": await model.answer(person(value(0)), accept: true)
    case "decline": await model.answer(person(value(0)), accept: false)
    case "connect": await model.connect(value(0))
    case "remove-contact": await model.remove(person(value(0)))
    case "add-agent": await model.addAgent(named: value(0), for: value(1).isEmpty ? nil : value(1))
    // A program asked for an agent, the way handoff setup does, and the person agreed.
    case "link":
      guard let url = URL(string: value(0)), let request = AgentRequest(link: url) else { return 1 }
      model.agentAsked(request)
      await model.answerAsked(agree: true)
    case "use-here": await model.useHere(AgentRequest(agent: value(0), program: value(1).isEmpty ? nil : value(1)))
    case "add-another": await model.addAnother(AgentRequest(agent: value(0), program: value(1).isEmpty ? nil : value(1)))
    case "rename-agent": await model.renameAgent(value(0), to: value(1))
    case "remove-agent": await model.removeAgent(value(0))
    case "hook":
      guard let hook = model.status?.hooks.first(where: { $0.program == value(0) }) else { return 1 }
      await model.setHook(hook, on: value(1) == "on")
    case "watcher": await model.setWatcher(on: value(0) == "on")
    case "open-at-login": await model.setOpenAtLogin(on: value(0) == "on")
    case "check-updates": await model.checkForUpdates()
    // The person looks for a newer release and has it installed.
    case "update":
      await model.checkForUpdates()
      await model.installUpdate()
    case "thread":
      model.selectedThread = value(0)
      await model.loadThread()
    default:
      FileHandle.standardError.write(Data("unknown action \(action)\n".utf8))
      return 1
    }
    let state: [String: Any] = [
      "signedIn": model.signedIn,
      "relayHasSignIn": model.relayHasSignIn,
      "email": model.email ?? "",
      "unread": model.unread,
      "threads": model.threads.map { ["id": $0.id, "messages": $0.messages, "unread": $0.unread, "with": counterpart($0.last, me: model.email ?? "")] },
      "messages": model.messages.map { ["id": $0.id, "from": $0.from.address, "to": $0.to.address, "kind": $0.kind, "body": $0.body ?? ""] },
      "contacts": model.people.contacts.map { ["email": $0.email, "verified": $0.verified ?? false, "agents": $0.agents ?? []] },
      "incoming": model.people.incoming.map { ["email": $0.email, "verified": $0.verified ?? false] },
      "outgoing": model.people.outgoing.map(\.email),
      "agents": model.agentRows.map { ["name": $0.name, "here": $0.here, "program": $0.program ?? ""] },
      "asked": model.asked?.agent ?? "",
      "taken": model.taken?.agent ?? "",
      "hooks": (model.status?.hooks ?? []).map { ["program": $0.program, "on": $0.on] },
      "watcher": model.status?.watcher.service ?? false,
      "openAtLogin": model.status?.menu.atLogin ?? false,
      "update": model.update.summary,
      "prompts": (model.config?.install?.prompts ?? []).map(\.id),
      "problem": model.problem ?? "",
      "notice": model.notice ?? "",
      "signInRefused": model.signInRefused ?? "",
    ]
    if let data = try? JSONSerialization.data(withJSONObject: state, options: [.sortedKeys]) { print(String(decoding: data, as: UTF8.self)) }
    return model.problem == nil ? 0 : 3
  }

  /// Keeps running in the menu bar when the window is closed.
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  /// Draws the app's own window into a file. Nothing else on the screen is captured.
  @MainActor private func savePicture(to path: String, sheet: Bool = false, menuBar: Bool = false) -> Bool {
    // The item in the menu bar is a small window of its own.
    let windows = menuBar ? NSApp.windows.filter { $0.className.contains("StatusBar") } : NSApp.windows.filter { $0.isVisible && $0.frame.height > 300 && (!sheet || $0.isSheet) }
    guard let window = windows.max(by: { $0.frame.width < $1.frame.width }),
          let view = window.contentView,
          let image = view.bitmapImageRepForCachingDisplay(in: view.bounds)
    else { return false }
    view.cacheDisplay(in: view.bounds, to: image)
    guard let data = image.representation(using: .png, properties: [:]) else { return false }
    return (try? data.write(to: URL(fileURLWithPath: path))) != nil
  }
}
