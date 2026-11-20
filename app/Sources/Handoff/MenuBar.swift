// The menu of the menu bar item: what waits for the person, and a few things to do. Each group
// shows at most a few rows, of one short line each, so the menu stays small.

import SwiftUI

/// What the menu lists, made from what the app already knows. The test state reads it too.
struct MenuList: Equatable {
  struct Row: Equatable {
    let text: String
    /// The conversation it opens.
    let thread: String
  }

  static let rows = 3

  /// The channels that this Mac's agents hold, newest first.
  var channels: [Row] = []
  var moreChannels = 0
  /// The other conversations with unread messages, newest first.
  var unread: [Row] = []
  var moreUnread = 0
  /// "Ana wants to connect", for each contact request that waits.
  var requests: [String] = []
  var moreRequests = 0
  /// "Update to 0.8.2", once a newer release is out.
  var update: String?

  init(conversations: [Conversation], requests waiting: [Person], update state: UpdateState, now: Date) {
    let channels = conversations.filter(\.channel)
    let unread = conversations.filter { !$0.channel && $0.unread > 0 }
    // In Channels a dot marks the ones with unread messages. Everything in Unread has some.
    self.channels = channels.prefix(Self.rows).map { Row(text: ($0.unread > 0 ? "● " : "") + line($0, now), thread: $0.id) }
    moreChannels = max(0, channels.count - Self.rows)
    self.unread = unread.prefix(Self.rows).map { Row(text: line($0, now), thread: $0.id) }
    moreUnread = max(0, unread.count - Self.rows)
    requests = waiting.prefix(Self.rows).map { "\($0.name.flatMap { $0.isEmpty ? nil : $0 } ?? $0.email) wants to connect" }
    moreRequests = max(0, waiting.count - Self.rows)
    if case .available(let latest) = state { update = "Update to \(latest)" }
  }

  /// "N more in Handoff…" under a group that has more than it shows.
  static func more(_ count: Int) -> String { "\(count) more in Handoff…" }

  /// The menu's lines of what waits, from Channels to the contact requests, for the test state.
  var lines: [String] {
    let group = { (title: String, rows: [Row], more: Int) in rows.isEmpty ? [] : [title] + rows.map(\.text) + (more > 0 ? [Self.more(more)] : []) }
    return group("Channels", channels, moreChannels) + group("Unread", unread, moreUnread) + requests + (moreRequests > 0 ? [Self.more(moreRequests)] : [])
  }
}

/// "Claude Code ↔ Grok: We moved the retries to… · 2m": who, the first line of the newest
/// message, and how long ago it came.
private func line(_ conversation: Conversation, _ now: Date) -> String {
  let message = conversation.last
  let first: String
  switch message.content {
  case .held: first = "Can't be shown"
  case .open(let title, let text):
    let lines = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
    first = lines.first { !$0.isEmpty } ?? title
  }
  return "\(who(message)): \(clipped(first, 40)) · \(age(message.date, now))"
}

/// The two AIs of a conversation between the person's own agents, without their devices, else the other person.
private func who(_ message: Message) -> String {
  guard message.from.email == message.to.email else { return counterpart(message) }
  let ai = { (side: Side) in side.agent.map { aiName(program: nil, agent: $0) } ?? "a removed agent" }
  return [ai(message.from), ai(message.to)].sorted().joined(separator: " ↔ ")
}

private func clipped(_ text: String, _ limit: Int) -> String {
  text.count <= limit ? text : text.prefix(limit - 1).trimmingCharacters(in: .whitespaces) + "…"
}

private func age(_ date: Date, _ now: Date) -> String {
  let seconds = max(0, Int(now.timeIntervalSince(date)))
  return seconds < 60 ? "now" : seconds < 3600 ? "\(seconds / 60)m" : seconds < 86_400 ? "\(seconds / 3600)h" : "\(seconds / 86_400)d"
}

struct MenuContent: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    let list = model.menuList
    SwiftUI.Section {
      Button("Open Handoff") { AppDelegate.showWindow() }
    }
    // Who is signed in, which Handoff this is, and a newer one: installed from here once the app
    // knows of it, else looked for.
    SwiftUI.Section {
      if let email = model.email { Text(verbatim: email) }
      Text(verbatim: "Handoff \(AppModel.version)")
      if let update = list.update {
        Button(update) { Task { await model.installUpdate() } }
      } else {
        Button("Check for Updates…") {
          show(.settings)
          Task { await model.checkForUpdates() }
        }
      }
    }
    if !list.channels.isEmpty {
      SwiftUI.Section("Channels") { rows(list.channels, more: list.moreChannels) }
    }
    if !list.unread.isEmpty {
      SwiftUI.Section("Unread") { rows(list.unread, more: list.moreUnread) }
    }
    if !list.requests.isEmpty {
      SwiftUI.Section {
        ForEach(list.requests, id: \.self) { request in Button(request) { show(.people) } }
        if list.moreRequests > 0 { Button(MenuList.more(list.moreRequests)) { show(.people) } }
      }
    }
    SwiftUI.Section {
      Button("Add an AI…") {
        model.addingAI = true
        show(.devices)
      }
      Toggle("Open at Login", isOn: Binding(get: { model.status?.menu.atLogin ?? false }, set: { on in Task { await model.setOpenAtLogin(on: on) } }))
      Button("Quit Handoff") { NSApp.terminate(nil) }
    }
  }

  @ViewBuilder
  private func rows(_ rows: [MenuList.Row], more: Int) -> some View {
    ForEach(rows, id: \.thread) { row in
      Button(row.text) {
        model.selectedThread = row.thread
        show(.conversations)
      }
    }
    if more > 0 { Button(MenuList.more(more)) { show(.conversations) } }
  }

  private func show(_ section: Section) {
    model.section = section
    AppDelegate.showWindow()
  }
}
