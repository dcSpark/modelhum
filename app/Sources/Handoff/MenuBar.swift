// The menu of the menu bar item: what waits for the person, and a few things to do. Each channel
// is a group of its own, and each group shows a few short lines, so the menu stays small.

import SwiftUI

/// What the menu lists, made from what the app already knows. The test state reads it too.
struct MenuList: Equatable {
  struct Row: Equatable {
    let text: String
    /// The conversation it opens.
    let thread: String
  }

  /// A channel as a group of its own, like a short report: its two ends, how it stands since
  /// when, its messages, and its newest one.
  struct Channel: Equatable {
    let title: String
    let report: [String]
    let latest: Row
  }

  static let rows = 3

  /// The channels that this Mac's agents hold, newest first.
  var channels: [Channel] = []
  var moreChannels = 0
  /// The other conversations with unread messages, newest first.
  var unread: [Row] = []
  var moreUnread = 0
  /// "grok-vm wants to join · Approve in Handoff…", for each computer that asks to join.
  var joins: [String] = []
  var moreJoins = 0
  /// "Ana wants to connect", for each contact request that waits.
  var requests: [String] = []
  var moreRequests = 0
  /// "Update to 0.8.2", once a newer release is out.
  var update: String?

  init(conversations: [Conversation], requests waiting: [Person], joins asking: [JoinRequest], update state: UpdateState, now: Date) {
    let channels = conversations.filter(\.channel)
    let unread = conversations.filter { !$0.channel && $0.unread > 0 }
    self.channels = channels.prefix(Self.rows).map { channel($0, now) }
    moreChannels = max(0, channels.count - Self.rows)
    self.unread = unread.prefix(Self.rows).map { Row(text: line($0, now), thread: $0.id) }
    moreUnread = max(0, unread.count - Self.rows)
    // What the person does about each in Devices: approve it, decline one that does not match
    // the line, or approve it on the computer that made the line.
    joins = asking.prefix(Self.rows).map { join in
      "\(join.device) wants to join · " + (join.verified == true ? "Approve in Handoff…" : join.verified == false ? "Decline in Handoff…" : "Approve on the computer that made the line")
    }
    moreJoins = max(0, asking.count - Self.rows)
    requests = waiting.prefix(Self.rows).map { "\($0.name.flatMap { $0.isEmpty ? nil : $0 } ?? $0.email) wants to connect" }
    moreRequests = max(0, waiting.count - Self.rows)
    if case .available(let latest) = state { update = "Update to \(latest)" }
  }

  /// "N more in Handoff…" under a group that has more than it shows.
  static func more(_ count: Int) -> String { "\(count) more in Handoff…" }

  /// The menu's lines of what waits, from the channels to the computers that ask to join and the
  /// contact requests, for the test state.
  var lines: [String] {
    let group = { (title: String, rows: [Row], more: Int) in rows.isEmpty ? [] : [title] + rows.map(\.text) + (more > 0 ? [Self.more(more)] : []) }
    return channels.flatMap { [$0.title] + $0.report + [$0.latest.text] } + (moreChannels > 0 ? [Self.more(moreChannels)] : [])
      + group("Unread", unread, moreUnread) + joins + (moreJoins > 0 ? [Self.more(moreJoins)] : [])
      + requests + (moreRequests > 0 ? [Self.more(moreRequests)] : [])
  }
}

/// A channel's group, as a short report:
///   Claude Code ↔ Codex
///   Active · opened 2h ago                       Idle after a day without a message
///   6 messages · 1 unread · expires in 30 days   the relay keeps a message 30 days
///   Last from Codex: Updated draft · 31m ago     opens the channel
private func channel(_ conversation: Conversation, _ now: Date) -> MenuList.Channel {
  let last = conversation.last
  let idle = Int(max(0, now.timeIntervalSince(last.date)) / 86_400)
  let days = { (n: Int) in n == 1 ? "1 day" : "\(n) days" }
  let state = "\(idle < 1 ? "Active" : "Idle \(days(idle))") · opened \(ago(Date(timeIntervalSince1970: conversation.started / 1000), now))"
  let counts = [conversation.messages == 1 ? "1 message" : "\(conversation.messages) messages", conversation.unread > 0 ? "\(conversation.unread) unread" : nil, "expires in \(days(max(0, 30 - idle)))"]
  // The sender: one of the person's AIs by its program, or the other person by name.
  let ours = last.from.email == last.to.email || !last.incoming
  let sender = ours ? (last.from.agent.map { aiName(program: nil, agent: $0) } ?? "a removed agent") : (last.from.name.flatMap { $0.isEmpty ? nil : $0 } ?? last.from.email)
  let newest = "Last from \(sender): \(clipped(firstLine(last), 32)) · \(ago(last.date, now))"
  return MenuList.Channel(title: who(last), report: [state, counts.compactMap { $0 }.joined(separator: " · ")], latest: MenuList.Row(text: newest, thread: conversation.id))
}

/// "31m ago", or "just now".
func ago(_ date: Date, _ now: Date) -> String {
  let short = age(date, now)
  return short == "now" ? "just now" : "\(short) ago"
}

/// "Claude Code ↔ Grok: We moved the retries to… · 2m": who, the first line of the newest
/// message, and how long ago it came.
private func line(_ conversation: Conversation, _ now: Date) -> String {
  "\(who(conversation.last)): \(clipped(firstLine(conversation.last), 40)) · \(age(conversation.last.date, now))"
}

/// The first line of a message's text, or its title, or that it cannot be shown.
private func firstLine(_ message: Message) -> String {
  switch message.content {
  case .held: return "Can't be shown"
  case .open(let title, let text):
    let lines = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
    return lines.first { !$0.isEmpty } ?? title
  }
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
    // Each channel is a group: its ends as the header, then a short report, then its newest message.
    ForEach(list.channels, id: \.latest.thread) { channel in
      SwiftUI.Section(channel.title) {
        ForEach(channel.report, id: \.self) { line in Text(verbatim: line) }
        Button(channel.latest.text) { show(channel.latest.thread) }
      }
    }
    if list.moreChannels > 0 {
      SwiftUI.Section { Button(MenuList.more(list.moreChannels)) { show(.channels) } }
    }
    if !list.unread.isEmpty {
      SwiftUI.Section("Unread") { rows(list.unread, more: list.moreUnread) }
    }
    // A computer that asks to join is approved in Devices, which these open.
    if !list.joins.isEmpty {
      SwiftUI.Section {
        // Two computers can ask for the same name, so a row is known by its place.
        ForEach(Array(list.joins.enumerated()), id: \.offset) { _, join in Button(join) { show(.devices) } }
        if list.moreJoins > 0 { Button(MenuList.more(list.moreJoins)) { show(.devices) } }
      }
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
      Button(row.text) { show(row.thread) }
    }
    if more > 0 { Button(MenuList.more(more)) { show(.channels) } }
  }

  private func show(_ section: Section) {
    model.section = section
    AppDelegate.showWindow()
  }

  /// Opens Channels on a channel or a conversation, by its id.
  private func show(_ thread: String) {
    show(.channels)
    Task { await model.select(thread) }
  }
}
