// Channels: the channels between AI sessions that this Mac's agents hold an end of, grouped by
// how they stand, and the conversations outside any channel. Handoff is no place to chat, so the
// screen is for what is connected, what waits, and what closes. The messages stay reachable as
// each channel's record of what happened on it.
//
// Everything a sender wrote is drawn as plain text. Nothing in a message is a link, a command,
// or markup to this app.

import AppKit
import SwiftUI

// ---- what the screen lists ----------------------------------------------------------------

/// How a channel stands, which is the group the screen lists it in.
enum ChannelState: String, CaseIterable, Identifiable {
  /// Both ends are connected, and a message came within a day.
  case active
  /// It waits for its other side to connect.
  case waiting
  /// Both ends are connected, and nothing came for a day or more.
  case idle
  /// The relay closed it.
  case closed

  var id: String { rawValue }

  var title: String {
    switch self {
    case .active: "Active"
    case .waiting: "Waiting"
    case .idle: "Idle"
    case .closed: "Closed"
    }
  }
}

/// One end of a channel, by its full address: email/device/agent.
struct ChannelSide: Hashable {
  let address: String
  let email: String
  let device: String
  let agent: String
  /// Its AI program, when the client says which.
  let program: String?
  /// Whether it is the person's own agent, on this Mac or on another of their computers.
  let own: Bool
  /// The other person's name, for an agent of someone else's, when their messages say it.
  let person: String?

  init(address: String, program: String?, ownEmail: String, person: String?) {
    let parts = address.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    self.address = address
    email = parts.first ?? address
    device = parts.count > 1 ? parts[1] : ""
    agent = parts.count > 2 ? parts[2...].joined(separator: "/") : ""
    self.program = program
    own = email.lowercased() == ownEmail.lowercased()
    self.person = person
  }

  /// The AI, as people call it.
  var ai: String { agent.isEmpty ? email : aiName(program: program, agent: agent) }
  /// Its computer, with whose it is when it is not the person's own.
  var computer: String { own ? device : "\(device) · \(owner ?? email)" }
  /// Whose it is, when it is not the person's own.
  var owner: String? { own ? nil : person ?? email }
  var icon: String { ProgramIcon.svg[program ?? agent] ?? IconSVG.agent }
  var tint: Color { programTint(program ?? agent) }
}

/// A channel as the screen shows it: this Mac's ends of it as one, with its conversation.
struct ChannelItem: Identifiable, Hashable {
  let id: String
  /// The end that opened the channel, and the one that joined it, which is nil while it waits.
  let opener: ChannelSide
  let joiner: ChannelSide?
  /// Whether an end on this Mac opened it. Such an end closes the channel, and one that joined leaves it.
  let openedHere: Bool
  /// When this Mac's end was made.
  let opened: Date
  /// When the relay closes it: past once it is closed, nil while no close is set.
  let closesAt: Date?
  let state: ChannelState
  /// The line that connects its other side, while it waits for it.
  let line: String?
  /// Its conversation, once it has a message.
  let conversation: Conversation?

  init(ends: [ChannelEnd], conversation: Conversation?, programs: [String: String], now: Date) {
    // With both ends on this Mac, the one that opened it speaks for it.
    let mine = ends.first(where: \.openedHere) ?? ends[0]
    let ownEmail = String(mine.address.split(separator: "/").first ?? "")
    let sides = [conversation?.last.from, conversation?.last.to].compactMap { $0 }
    let side = { (address: String) in
      let email = String(address.split(separator: "/").first ?? "").lowercased()
      let named = sides.first { $0.email.lowercased() == email }?.name.flatMap { $0.isEmpty ? nil : $0 }
      return ChannelSide(address: address, program: programs[address], ownEmail: ownEmail, person: named)
    }
    let here = side(mine.address)
    let other = mine.peer.map(side)
    id = mine.id
    openedHere = mine.openedHere
    if mine.openedHere || other == nil {
      opener = here
      joiner = other
    } else {
      opener = other ?? here
      joiner = here
    }
    opened = Date(timeIntervalSince1970: (ends.map(\.opened).min() ?? mine.opened) / 1000)
    closesAt = ends.compactMap(\.closesAt).min().map { Date(timeIntervalSince1970: $0 / 1000) }
    line = ends.compactMap(\.line).first
    self.conversation = conversation
    if ends.contains(where: \.closed) {
      state = .closed
    } else if joiner == nil {
      state = .waiting
    } else if let last = conversation?.last.date, now.timeIntervalSince(last) < 86_400 {
      state = .active
    } else {
      state = .idle
    }
  }

  /// This Mac's end, which closes or leaves it.
  var mine: ChannelSide { openedHere ? opener : (joiner ?? opener) }
  /// "Close" for an end that opened the channel, "Leave" for one that joined it.
  var closeVerb: String { openedHere ? "Close" : "Leave" }
  /// The newest that happened on it: its newest message, else its opening.
  var lastActivity: Date { conversation?.last.date ?? opened }
  /// The relay keeps a message 30 days, so a channel with no close set ends 30 days after its newest message.
  var expires: Date? { conversation.map { $0.last.date.addingTimeInterval(30 * 86_400) } }
  var unread: Int { conversation?.unread ?? 0 }

  /// "Claude Code ↔ Codex", or one AI while it waits.
  var names: String { joiner.map { "\(opener.ai) ↔ \($0.ai)" } ?? opener.ai }
  /// "studio ↔ laptop", or one computer while it waits.
  var computers: String { joiner.map { "\(opener.computer) ↔ \($0.computer)" } ?? opener.computer }
}

/// This Mac's channels as the screen groups them, and the conversations outside them.
struct ChannelList {
  /// Active, Waiting, Idle and Closed, in that order, each with the newest first.
  let groups: [(state: ChannelState, items: [ChannelItem])]
  /// The conversations that are no channel's, newest first.
  let outside: [Conversation]

  init(ends: [ChannelEnd], conversations: [Conversation], programs: [String: String], now: Date) {
    // A channel with both ends here comes twice. It is listed once, where it first came.
    var ids: [String] = []
    var seen = Set<String>()
    for end in ends where seen.insert(end.id).inserted { ids.append(end.id) }
    let byId = Dictionary(grouping: ends, by: \.id)
    let threads = Dictionary(conversations.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let items = ids.map { ChannelItem(ends: byId[$0] ?? [], conversation: threads[$0], programs: programs, now: now) }
    groups = ChannelState.allCases.map { state in (state, items.filter { $0.state == state }.sorted { $0.lastActivity > $1.lastActivity }) }
    outside = conversations.filter { !seen.contains($0.id) }
  }

  func items(_ state: ChannelState) -> [ChannelItem] { groups.first { $0.state == state }?.items ?? [] }
  var isEmpty: Bool { groups.allSatisfy { $0.items.isEmpty } && outside.isEmpty }

  func channel(_ id: String?) -> ChannelItem? { groups.lazy.flatMap { $0.items }.first { $0.id == id } }
  func conversation(_ id: String?) -> Conversation? { outside.first { $0.id == id } }
  func contains(_ id: String?) -> Bool { channel(id) != nil || conversation(id) != nil }

  /// What is on show before the person picks: the first channel that is not closed, else the
  /// newest conversation outside channels, else the newest closed channel.
  var first: String? {
    groups.filter { $0.state != .closed }.flatMap { $0.items }.first?.id ?? outside.first?.id ?? items(.closed).first?.id
  }
}

// ---- how it reads -------------------------------------------------------------------------

/// The colour of an AI program's mark. Claude's is its own orange, and the others are drawn in the text colour.
func programTint(_ program: String) -> Color {
  program == "claude" ? Color(nsColor: NSColor(h: 15, s: 63, l: 60)) : Theme.text
}

/// "in 5m", "in 2h", "in 30 days".
func fromNow(_ date: Date, _ now: Date = Date()) -> String {
  let seconds = max(0, date.timeIntervalSince(now))
  if seconds < 3600 { return "in \(max(1, Int(seconds / 60)))m" }
  if seconds < 86_400 { return "in \(Int(seconds / 3600))h" }
  let days = Int((seconds / 86_400).rounded())
  return days == 1 ? "in 1 day" : "in \(days) days"
}

func messageCount(_ count: Int) -> String { count == 1 ? "1 message" : "\(count) messages" }

private let stamp: DateFormatter = {
  let formatter = DateFormatter()
  formatter.dateStyle = .medium
  formatter.timeStyle = .short
  formatter.doesRelativeDateFormatting = true
  return formatter
}()

/// What the client takes after --at: a local date and time, to the minute.
private let localMinute: DateFormatter = {
  let formatter = DateFormatter()
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.dateFormat = "yyyy-MM-dd'T'HH:mm"
  return formatter
}()

/// Who a conversation is with: the other person, or between which of the person's own agents.
/// The test state reads this one, with each agent's device.
func counterpart(_ message: Message) -> String {
  if message.from.email == message.to.email { return "\(message.from.agentOnDevice) and \(message.to.agentOnDevice)" }
  let other = message.incoming ? message.from : message.to
  return other.name.flatMap { $0.isEmpty ? nil : $0 } ?? other.email
}

/// An agent of the person's own by the AI it is, with its device when the other side is on another one.
private func ownAgent(_ side: Side, withDevice: Bool) -> String {
  guard let agent = side.agent else { return "a removed agent" }
  let ai = aiName(program: nil, agent: agent)
  return withDevice ? "\(ai) on \(side.device ?? "")" : ai
}

/// Whether a side of a message is one of the person's own agents.
private func isOwn(_ side: Side, of message: Message) -> Bool {
  if message.from.email == message.to.email { return true }
  return side == message.to ? message.incoming : !message.incoming
}

/// A side of a message as the screen names it: one of the person's own agents by the AI it is,
/// anyone else by their name, else their email.
private func sideName(_ side: Side, of message: Message) -> String {
  guard isOwn(side, of: message) else { return side.name.flatMap { $0.isEmpty ? nil : $0 } ?? side.email }
  return ownAgent(side, withDevice: message.from.email == message.to.email && message.from.device != message.to.device)
}

/// A message's title, else the first line of its text, else that it cannot be shown.
private func headline(_ message: Message) -> String {
  switch message.content {
  case .held: return "Can't be shown"
  case .open(let title, let text):
    if !title.isEmpty { return title }
    let lines = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
    return lines.first { !$0.isEmpty } ?? "(no text)"
  }
}

// ---- the screen ---------------------------------------------------------------------------

/// What the person asked to remove from this Mac, while they confirm it.
private struct Removal: Identifiable {
  /// The thread id of the closed channel's or the conversation's messages.
  let id: String
  let channel: Bool
}

struct ChannelsView: View {
  @EnvironmentObject var model: AppModel
  @State private var showClosed = false
  /// The channel the person asked to close or leave, while they say when.
  @State private var closing: ChannelItem?
  /// The channel to close at a time the person picks, while they pick it.
  @State private var closingAt: ChannelItem?
  @State private var removing: Removal?

  var body: some View {
    content
      .confirmationDialog(closing.map { "\($0.closeVerb) this channel?" } ?? "", isPresented: Binding(get: { closing != nil }, set: { if !$0 { closing = nil } }), titleVisibility: .visible, presenting: closing) { channel in
        Button("Now", role: .destructive) { Task { await model.closeChannel(channel.id, at: nil) } }
        Button("In 1 hour") { Task { await model.closeChannel(channel.id, at: "1h") } }
        Button("In 1 day") { Task { await model.closeChannel(channel.id, at: "1d") } }
        // The sheet opens once the question has gone.
        Button("At a time…") { DispatchQueue.main.async { closingAt = channel } }
        Button("Cancel", role: .cancel) {}
      } message: { channel in
        Text(verbatim: "\(channel.mine.ai) says so on the channel with one last message. Then the relay closes it, and neither side can send on it any more.")
      }
      .confirmationDialog(removing?.channel == true ? "Remove this channel from this Mac?" : "Remove this conversation from this Mac?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { removal in
        Button("Remove", role: .destructive) { Task { await model.delete(removal.id) } }
        Button("Cancel", role: .cancel) {}
      } message: { _ in
        Text("Unread messages in it are marked read. The other side keeps its copy.")
      }
      .sheet(item: $closingAt) { channel in CloseAtSheet(channel: channel).environmentObject(model) }
  }

  @ViewBuilder private var content: some View {
    let list = model.channelList
    if let problem = model.clientProblem {
      Empty(icon: IconSVG.warning, title: "The handoff client gave no answer", text: problem.message)
    } else if !model.hasAgentHere {
      Empty(icon: IconSVG.conversations, title: "No agent on this Mac yet", text: "Channels appear once an AI on this Mac has its agent. Add one in Devices.", action: ("Open Devices", { model.section = .devices }))
    } else if list.isEmpty, let problem = model.channelsProblem {
      Empty(icon: IconSVG.warning, title: "The channels could not be read", text: problem)
    } else if list.isEmpty {
      Empty(icon: IconSVG.conversations, title: "No channels yet", text: "Run /create-channel-here in an AI session, and paste the line it gives into another session. The channel between them shows here.")
    } else {
      VStack(alignment: .leading, spacing: 14) {
        VStack(alignment: .leading, spacing: 3) {
          Text("Channels").font(Theme.display(24))
          // Only this Mac holds the keys that open these messages, so the relay cannot show the rest.
          Text("The channels of the AIs on this Mac. Your other computers show their own.").font(Theme.body(12)).foregroundStyle(Theme.textTertiary)
          if let problem = model.channelsProblem {
            Text(verbatim: problem).font(Theme.body(12)).foregroundStyle(Theme.warning).fixedSize(horizontal: false, vertical: true)
          }
        }
        GeometryReader { space in
          HStack(alignment: .top, spacing: 20) {
            ScrollView {
              groups(list).padding(.bottom, 12)
            }
            .frame(width: min(410, max(330, (space.size.width - 20) * 0.52)))
            detail(list).frame(maxWidth: .infinity, maxHeight: .infinity)
          }
        }
      }
      .padding(.horizontal, 28).padding(.top, 12).padding(.bottom, 20)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }

  // ---- the list ----

  @ViewBuilder private func groups(_ list: ChannelList) -> some View {
    let closed = list.items(.closed)
    // A closed channel on show keeps its group open.
    let closedOpen = showClosed || list.channel(model.selectedThread)?.state == .closed
    VStack(alignment: .leading, spacing: 6) {
      ForEach([ChannelState.active, .waiting, .idle]) { state in
        let items = list.items(state)
        if !items.isEmpty {
          GroupTitle(title: state.title, count: items.count)
          ForEach(items) { row($0) }
          GroupDivider()
        }
      }
      if !closed.isEmpty {
        Button { showClosed = !closedOpen } label: {
          GroupTitle(title: "Closed", count: closed.count, open: closedOpen).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(closedOpen ? "Hide the closed channels" : "Show the closed channels")
        if closedOpen { ForEach(closed) { row($0) } }
        GroupDivider()
      }
      if !list.outside.isEmpty {
        GroupTitle(title: "Outside channels", count: nil)
        ForEach(list.outside) { conversation in
          OutsideRow(conversation: conversation, selected: conversation.id == model.selectedThread)
            .onTapGesture { Task { await model.select(conversation.id) } }
            .contextMenu {
              if conversation.unread > 0 { Button("Mark as read") { Task { await model.markRead(conversation.id) } } }
              Button("Remove from this Mac…", role: .destructive) { removing = Removal(id: conversation.id, channel: false) }
            }
        }
      }
    }
  }

  private func row(_ channel: ChannelItem) -> some View {
    ChannelRow(channel: channel, selected: channel.id == model.selectedThread)
      .onTapGesture { Task { await model.select(channel.id) } }
      .contextMenu {
        if channel.unread > 0 { Button("Mark as read") { Task { await model.markRead(channel.id) } } }
        if channel.state == .waiting, let line = channel.line { Button("Copy connect line") { copy(line) } }
        if channel.state == .closed {
          if channel.conversation != nil { Button("Remove from this Mac…", role: .destructive) { removing = Removal(id: channel.id, channel: true) } }
        } else {
          Button("\(channel.closeVerb) channel…", role: .destructive) { closing = channel }
        }
      }
  }

  // ---- the one on show ----

  @ViewBuilder private func detail(_ list: ChannelList) -> some View {
    let selected = model.selectedThread
    // The messages of the one on show only, also while another one's are still on their way.
    let messages = model.messages.filter { $0.thread == selected }
    if let channel = list.channel(selected) {
      ChannelDetail(channel: channel, messages: messages, close: { closing = channel }, remove: { removing = Removal(id: channel.id, channel: true) })
        .id(channel.id)
    } else if let conversation = list.conversation(selected) {
      ConversationDetail(conversation: conversation, messages: messages, remove: { removing = Removal(id: conversation.id, channel: false) })
        .id(conversation.id)
    } else {
      VStack(spacing: 8) {
        Icon(svg: IconSVG.conversations, size: 26).foregroundStyle(Theme.textTertiary)
        Text("Pick a channel to see its two ends and what happened on it.").foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
      }
      .padding(24)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Theme.raised.opacity(0.5))
      .clipShape(RoundedRectangle(cornerRadius: Theme.radius * 1.5))
      .overlay(RoundedRectangle(cornerRadius: Theme.radius * 1.5).stroke(Theme.divider))
    }
  }
}

private func copy(_ text: String) {
  NSPasteboard.general.clearContents()
  NSPasteboard.general.setString(text, forType: .string)
}

/// "Active (2)": a group's name, and how many it has.
private struct GroupTitle: View {
  let title: String
  let count: Int?
  /// Whether a group that opens and closes is open. Nil for one that is always open.
  var open: Bool?

  var body: some View {
    HStack(spacing: 6) {
      Text(title).font(Theme.display(16))
      if let count { Text(verbatim: "(\(count))").font(Theme.display(16)).foregroundStyle(Theme.textTertiary) }
      if let open {
        Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.textTertiary)
          .rotationEffect(.degrees(open ? 90 : 0))
        Spacer()
      }
    }
    .padding(.horizontal, 4).padding(.top, 10).padding(.bottom, 2)
  }
}

private struct GroupDivider: View {
  var body: some View {
    Rectangle().fill(Theme.divider).frame(height: 1).padding(.top, 8)
  }
}

/// The marks of a channel's two AIs, the second over the edge of the first.
private struct EndMarks: View {
  let first: ChannelSide
  let second: ChannelSide?

  var body: some View {
    HStack(spacing: -10) {
      mark(first)
      if let second { mark(second) }
    }
    .frame(width: 42, alignment: .leading)
  }

  private func mark(_ side: ChannelSide) -> some View {
    Circle().fill(Theme.input).frame(width: 28, height: 28)
      .overlay(Icon(svg: side.icon, size: 15).foregroundStyle(side.tint))
      .overlay(Circle().stroke(Theme.background, lineWidth: 2))
      .help(side.address)
  }
}

/// A channel in the list: its two ends and their computers, and how it stands, in a few words.
private struct ChannelRow: View {
  let channel: ChannelItem
  let selected: Bool

  var body: some View {
    // The status beside the names, as in a wide list, else under them, so that the names stay whole.
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) {
        EndMarks(first: channel.opener, second: channel.joiner)
        names.fixedSize()
        Spacer(minLength: 0)
        Rectangle().fill(Theme.divider).frame(width: 1, height: 30)
        status.fixedSize()
        copyLine
      }
      HStack(alignment: .top, spacing: 8) {
        EndMarks(first: channel.opener, second: channel.joiner)
        VStack(alignment: .leading, spacing: 8) {
          names
          HStack(alignment: .center, spacing: 8) {
            status
            Spacer(minLength: 0)
            copyLine
          }
        }
      }
    }
    .padding(.horizontal, 12).padding(.vertical, 10)
    .background(RoundedRectangle(cornerRadius: Theme.radius * 1.5).fill(selected ? Theme.raised : Color.clear))
    .overlay(RoundedRectangle(cornerRadius: Theme.radius * 1.5).stroke(selected ? Theme.accent : Color.clear, lineWidth: 1.5))
    .contentShape(Rectangle())
  }

  private var names: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(verbatim: channel.names).font(Theme.body(13, .semibold)).lineLimit(1).truncationMode(.middle)
      Text(verbatim: channel.computers).font(Theme.body(11)).foregroundStyle(Theme.textTertiary).lineLimit(1).truncationMode(.middle)
    }
  }

  @ViewBuilder private var copyLine: some View {
    if channel.state == .waiting, let line = channel.line { CopyLine(line: line, compact: true) }
  }

  @ViewBuilder private var status: some View {
    let now = Date()
    VStack(alignment: .leading, spacing: 4) {
      if channel.state == .waiting {
        StatusLine {
          Circle().strokeBorder(Theme.textSecondary, style: StrokeStyle(lineWidth: 1, dash: [2, 2])).frame(width: 10, height: 10)
        } text: {
          Text("Waiting for peer")
        }
        StatusLine { Image(systemName: "clock").font(.system(size: 10)) } text: { Text(verbatim: "Opened \(ago(channel.opened, now))") }
      } else {
        if let conversation = channel.conversation {
          StatusLine {
            if channel.state == .active { Circle().fill(Theme.success).frame(width: 7, height: 7) }
          } text: {
            Text(verbatim: "\(messageCount(conversation.messages)) · \(ago(conversation.last.date, now))")
          }
        }
        if channel.state == .closed {
          StatusLine { Image(systemName: "xmark.circle").font(.system(size: 10)) } text: {
            Text(verbatim: "\(channel.openedHere ? "Closed" : "Left") \(channel.closesAt.map { ago($0, now) } ?? "")")
          }
        } else if channel.unread > 0 {
          StatusLine { Icon(svg: IconSVG.conversations, size: 10) } text: { Text(verbatim: "\(channel.unread) unread") }
            .foregroundStyle(Theme.text)
        } else if let closesAt = channel.closesAt {
          StatusLine { Image(systemName: "clock").font(.system(size: 10)) } text: { Text(verbatim: "Closes \(fromNow(closesAt, now))") }
            .foregroundStyle(Theme.warning)
        } else if channel.state == .idle, let expires = channel.expires {
          StatusLine { Image(systemName: "calendar").font(.system(size: 10)) } text: { Text(verbatim: "Expires \(fromNow(expires, now))") }
        }
      }
    }
    .font(Theme.body(11))
    .foregroundStyle(Theme.textSecondary)
  }
}

/// A short line of a row's status, after a small mark.
private struct StatusLine<Mark: View, Words: View>: View {
  @ViewBuilder var mark: Mark
  @ViewBuilder var text: Words

  var body: some View {
    HStack(spacing: 5) {
      mark
      text.lineLimit(1)
    }
  }
}

/// A conversation outside channels, as one line: who sent its newest message to whom, what it
/// is about, and how long ago it came.
private struct OutsideRow: View {
  let conversation: Conversation
  let selected: Bool

  var body: some View {
    let last = conversation.last
    let fromOwn = isOwn(last.from, of: last)
    HStack(spacing: 8) {
      Icon(svg: fromOwn && isOwn(last.to, of: last) ? IconSVG.agent : IconSVG.person, size: 14).foregroundStyle(Theme.textTertiary)
      Text(verbatim: "\(sideName(last.from, of: last)) → \(sideName(last.to, of: last))").font(Theme.body(13, conversation.unread > 0 ? .semibold : .medium))
        .lineLimit(1).truncationMode(.middle).layoutPriority(1)
      Text(verbatim: "· \(headline(last)) · \(ago(last.date, Date()))").font(Theme.body(12)).foregroundStyle(Theme.textSecondary).lineLimit(1)
      Spacer(minLength: 4)
      if conversation.unread > 0 { Circle().fill(Theme.accent).frame(width: 7, height: 7).help("\(conversation.unread) unread") }
    }
    .padding(.horizontal, 12).padding(.vertical, 9)
    .background(RoundedRectangle(cornerRadius: Theme.radius * 1.5).fill(selected ? Theme.raised : Color.clear))
    .overlay(RoundedRectangle(cornerRadius: Theme.radius * 1.5).stroke(selected ? Theme.accent : Color.clear, lineWidth: 1.5))
    .contentShape(Rectangle())
  }
}

/// The button that copies a waiting channel's connect line, which the other AI session runs.
private struct CopyLine: View {
  let line: String
  var compact = false
  @State private var copied = false

  var body: some View {
    Button {
      copy(line)
      copied = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { copied = false }
    } label: {
      HStack(spacing: 5) {
        Icon(svg: copied ? IconSVG.check : IconSVG.link, size: compact ? 11 : 13)
        Text(copied ? "Copied" : (compact ? "Copy line" : "Copy connect line"))
      }
      .foregroundStyle(copied ? Theme.success : (compact ? Theme.accent : Theme.text))
    }
    .modifier(CopyLineStyle(compact: compact))
    .fixedSize()
    .help("Copy \(line)")
  }
}

/// A row's small outlined button, or the detail's own quiet one.
private struct CopyLineStyle: ViewModifier {
  let compact: Bool

  @ViewBuilder func body(content: Content) -> some View {
    if compact {
      content.buttonStyle(.plain).font(Theme.body(11, .medium))
        .padding(.horizontal, 8).padding(.vertical, 4)
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.accent.opacity(0.7)))
    } else {
      content.buttonStyle(QuietButton())
    }
  }
}

// ---- the detail ---------------------------------------------------------------------------

/// The panel on the right, with the button that puts it away.
private struct DetailPanel<Content: View>: View {
  @EnvironmentObject var model: AppModel
  @ViewBuilder var content: Content

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) { content }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .background(Theme.raised)
    .clipShape(RoundedRectangle(cornerRadius: Theme.radius * 1.5))
    .overlay(RoundedRectangle(cornerRadius: Theme.radius * 1.5).stroke(Theme.divider))
    .overlay(alignment: .topTrailing) {
      Button { Task { await model.select(nil) } } label: {
        Icon(svg: IconSVG.close, size: 11).frame(width: 24, height: 24).contentShape(Rectangle())
      }
      .buttonStyle(.plain).foregroundStyle(Theme.textTertiary)
      .help("Close")
      .padding(10)
    }
  }
}

/// One end in the detail's header: its AI's mark and name, and its computer.
private struct EndView: View {
  let icon: String
  let tint: Color
  let name: String
  let computer: String
  /// Whose it is, for someone else's.
  var owner: String?
  let address: String
  /// The version of Handoff on its computer, and this Mac's, to compare with (rule P-23).
  let version: String?
  let mine: String?

  var body: some View {
    VStack(spacing: 5) {
      Icon(svg: icon, size: 28).foregroundStyle(tint).padding(.bottom, 2)
      Text(verbatim: name).font(Theme.body(15, .semibold)).lineLimit(1).truncationMode(.middle)
      if !computer.isEmpty {
        HStack(spacing: 5) {
          Image(systemName: "laptopcomputer").font(.system(size: 11))
          Text(verbatim: computer).lineLimit(1).truncationMode(.middle)
        }
        .font(Theme.body(12)).foregroundStyle(Theme.textSecondary)
      }
      if let owner { Text(verbatim: owner).font(Theme.body(11)).foregroundStyle(Theme.textTertiary).lineLimit(1).truncationMode(.middle) }
      VersionLabel(version: version, mine: mine)
    }
    .frame(maxWidth: .infinity)
    .help(address)
  }
}

/// Both ends, side by side.
private struct Ends<Left: View, Right: View>: View {
  @ViewBuilder var left: Left
  @ViewBuilder var right: Right

  var body: some View {
    VStack(spacing: 16) {
      HStack(alignment: .top, spacing: 8) {
        left
        Image(systemName: "arrow.left.and.right").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.textSecondary).padding(.top, 8)
        right
      }
      .padding(.horizontal, 8)
      Rectangle().fill(Theme.divider).frame(height: 1)
    }
  }
}

/// When things happened, as "15m ago", with the date and time on hover.
private struct Facts: View {
  struct Fact: Identifiable {
    let label: String
    let value: String
    var date: Date?
    var color: Color = Theme.text
    var id: String { label }
  }

  let facts: [Fact]

  var body: some View {
    Grid(alignment: .leading, horizontalSpacing: 28, verticalSpacing: 8) {
      ForEach(facts) { fact in
        GridRow {
          Text(fact.label).foregroundStyle(Theme.textSecondary)
          Text(verbatim: fact.value).foregroundStyle(fact.color).fixedSize(horizontal: false, vertical: true).help(fact.date.map { stamp.string(from: $0) } ?? "")
        }
      }
    }
  }
}

/// The detail's buttons in a row, or one under another where the row does not fit.
private struct Actions<Buttons: View>: View {
  @ViewBuilder var buttons: Buttons

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) { buttons }
      VStack(alignment: .leading, spacing: 8) { buttons }
    }
  }
}

private struct IconLabel: View {
  let icon: String
  let text: String

  var body: some View {
    HStack(spacing: 6) {
      Icon(svg: icon, size: 13)
      Text(text)
    }
  }
}

/// A channel: its two ends, when it opened, connected, was last used and ends, what the person
/// can do with it, and what happened on it.
private struct ChannelDetail: View {
  @EnvironmentObject var model: AppModel
  let channel: ChannelItem
  let messages: [Message]
  let close: () -> Void
  let remove: () -> Void

  var body: some View {
    DetailPanel {
      Ends {
        end(channel.opener)
      } right: {
        if let joiner = channel.joiner {
          end(joiner)
        } else {
          VStack(spacing: 5) {
            Circle().strokeBorder(Theme.textTertiary, style: StrokeStyle(lineWidth: 1.5, dash: [3, 3])).frame(width: 28, height: 28).padding(.bottom, 2)
            Text("Waiting for peer").font(Theme.body(15, .semibold)).foregroundStyle(Theme.textSecondary)
            Text("Not connected yet").font(Theme.body(12)).foregroundStyle(Theme.textTertiary)
          }
          .frame(maxWidth: .infinity)
        }
      }
      Facts(facts: facts)
      Actions {
        if channel.state == .waiting, let line = channel.line { CopyLine(line: line) }
        if channel.unread > 0 {
          Button { Task { await model.markRead(channel.id) } } label: { IconLabel(icon: IconSVG.check, text: "Mark as read") }.buttonStyle(QuietButton())
        }
        if channel.state == .closed {
          if channel.conversation != nil {
            Button(action: remove) { IconLabel(icon: IconSVG.trash, text: "Remove from this Mac") }.buttonStyle(QuietButton())
          }
        } else {
          Button(action: close) { Text("\(channel.closeVerb) channel") }.buttonStyle(PrimaryButton(danger: true))
            .help(channel.openedHere ? "Close this channel, now or later" : "Leave this channel, now or later")
        }
      }
      Rectangle().fill(Theme.divider).frame(height: 1)
      Text("Activity").font(Theme.display(17))
      Timeline(moments: moments)
    }
  }

  private func end(_ side: ChannelSide) -> some View {
    EndView(
      icon: side.icon, tint: side.tint, name: side.ai, computer: side.device, owner: side.owner, address: side.address,
      version: model.handoffVersion(email: side.email, device: side.device), mine: model.status?.version
    )
  }

  private var facts: [Facts.Fact] {
    let now = Date()
    var facts = [Facts.Fact(label: "Opened", value: ago(channel.opened, now), date: channel.opened)]
    if let conversation = channel.conversation {
      facts.append(.init(label: "Connected", value: ago(conversation.startedDate, now), date: conversation.startedDate))
      facts.append(.init(label: "Last activity", value: ago(conversation.last.date, now), date: conversation.last.date))
    } else {
      facts.append(.init(label: "Connected", value: channel.state == .waiting ? "Not yet" : "No message here", color: Theme.textSecondary))
    }
    if channel.state == .closed, let closesAt = channel.closesAt {
      facts.append(.init(label: channel.openedHere ? "Closed" : "Left", value: ago(closesAt, now), date: closesAt))
    } else if let closesAt = channel.closesAt {
      facts.append(.init(label: "Closes at", value: "\(stamp.string(from: closesAt)) (\(fromNow(closesAt, now)))", date: closesAt, color: Theme.warning))
    } else if let expires = channel.expires {
      facts.append(.init(label: "Expires", value: fromNow(expires, now), date: expires))
    }
    return facts
  }

  /// What happened on it, oldest first: its opening, its connection, each message, and its end.
  private var moments: [Moment] {
    var moments: [Moment] = [.marker(id: "opened", title: "Channel opened", at: channel.opened, kind: .start)]
    if let conversation = channel.conversation {
      moments.append(.marker(id: "connected", title: "Connected", at: conversation.startedDate, kind: .start))
    }
    moments += messages.map { .message($0) }
    if let closesAt = channel.closesAt {
      let word = channel.openedHere ? "Closed" : "Left"
      moments.append(channel.state == .closed
        ? .marker(id: "closed", title: word, at: closesAt, kind: .end)
        : .marker(id: "closes", title: channel.openedHere ? "Closes" : "Leaves", at: closesAt, kind: .later))
    }
    return moments
  }
}

/// A conversation outside channels: its two sides, when it started and was last used, what the
/// person can do with it, and its messages.
private struct ConversationDetail: View {
  @EnvironmentObject var model: AppModel
  let conversation: Conversation
  let messages: [Message]
  let remove: () -> Void

  var body: some View {
    let last = conversation.last
    // The other person on the left, and the person's own AI on the right.
    let sides = [last.from, last.to].sorted { a, b in
      let (ownA, ownB) = (isOwn(a, of: last), isOwn(b, of: last))
      return ownA == ownB ? a.address < b.address : ownB
    }
    let now = Date()
    DetailPanel {
      Ends {
        end(sides[0], of: last)
      } right: {
        end(sides[1], of: last)
      }
      Facts(facts: [
        .init(label: "Started", value: ago(conversation.startedDate, now), date: conversation.startedDate),
        .init(label: "Last activity", value: ago(last.date, now), date: last.date),
        .init(label: "Expires", value: fromNow(last.date.addingTimeInterval(30 * 86_400), now), date: last.date.addingTimeInterval(30 * 86_400)),
      ])
      Actions {
        if conversation.unread > 0 {
          Button { Task { await model.markRead(conversation.id) } } label: { IconLabel(icon: IconSVG.check, text: "Mark as read") }.buttonStyle(QuietButton())
        }
        Button(action: remove) { IconLabel(icon: IconSVG.trash, text: "Remove from this Mac") }.buttonStyle(QuietButton())
      }
      Rectangle().fill(Theme.divider).frame(height: 1)
      Text("Activity").font(Theme.display(17))
      Timeline(moments: messages.map { .message($0) })
    }
  }

  private func end(_ side: Side, of message: Message) -> some View {
    let own = isOwn(side, of: message)
    let device = side.device ?? ""
    return EndView(
      icon: own ? (side.agent.flatMap { ProgramIcon.svg[$0] } ?? IconSVG.agent) : IconSVG.person,
      tint: own ? programTint(side.agent ?? "") : Theme.text,
      name: sideName(side, of: message),
      computer: device,
      owner: own ? nil : side.email,
      address: side.address,
      version: model.handoffVersion(email: side.email, device: device),
      mine: model.status?.version
    )
  }
}

// ---- the timeline -------------------------------------------------------------------------

/// Something on a channel's timeline.
private enum Moment: Identifiable {
  enum Kind { case start, end, later }

  case marker(id: String, title: String, at: Date, kind: Kind)
  case message(Message)

  var id: String {
    switch self {
    case .marker(let id, _, _, _): id
    case .message(let message): message.id
    }
  }
}

/// What happened, one under another, on a line that ties them.
private struct Timeline: View {
  let moments: [Moment]
  @State private var open: Set<String> = []

  var body: some View {
    if moments.isEmpty {
      Text("Nothing here yet.").foregroundStyle(Theme.textTertiary)
    } else {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(moments.enumerated()), id: \.element.id) { index, moment in
          row(moment, first: index == 0, last: index == moments.count - 1)
        }
      }
    }
  }

  @ViewBuilder private func row(_ moment: Moment, first: Bool, last: Bool) -> some View {
    switch moment {
    case .marker(_, let title, let at, let kind):
      TimelineRow(first: first, last: last, at: at) {
        switch kind {
        case .start: Circle().stroke(Theme.textSecondary, lineWidth: 1.5).frame(width: 9, height: 9)
        case .end: Circle().fill(Theme.danger).frame(width: 9, height: 9)
        case .later: Circle().strokeBorder(Theme.warning, style: StrokeStyle(lineWidth: 1.5, dash: [2, 2])).frame(width: 10, height: 10)
        }
      } content: {
        Text(verbatim: title)
          .font(Theme.body(13, .semibold))
          .foregroundStyle(kind == .later ? Theme.warning : Theme.text)
      }
    case .message(let message):
      let unread = message.incoming && message.state != "read"
      TimelineRow(first: first, last: last, at: message.date) {
        Icon(svg: IconSVG.conversations, size: 14).foregroundStyle(unread ? Theme.accent : Theme.textSecondary)
      } content: {
        MessageEntry(message: message, open: Binding(get: { open.contains(message.id) }, set: { shown in
          if shown { open.insert(message.id) } else { open.remove(message.id) }
        }))
      }
    }
  }
}

/// A row of the timeline: its mark on the line, when, and what.
private struct TimelineRow<Mark: View, Content: View>: View {
  let first: Bool
  let last: Bool
  let at: Date
  @ViewBuilder var mark: Mark
  @ViewBuilder var content: Content

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      VStack(spacing: 0) {
        Rectangle().fill(first ? Color.clear : Theme.border).frame(width: 1, height: 6)
        mark.frame(width: 18, height: 18)
        Rectangle().fill(last ? Color.clear : Theme.border).frame(width: 1).frame(maxHeight: .infinity)
      }
      .frame(width: 18)
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .top, spacing: 12) {
          Text(verbatim: at > Date() ? fromNow(at) : ago(at, Date())).font(Theme.body(12)).foregroundStyle(Theme.textSecondary)
            .frame(width: 64, alignment: .leading).padding(.top, 1)
            .help(stamp.string(from: at))
          content.frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.top, 6).padding(.bottom, 12)
        if !last { Rectangle().fill(Theme.divider).frame(height: 1) }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }
}

/// A message on the timeline: its title or first line, who sent it to whom, and whether it was
/// read. Clicked, it opens to all of its text.
private struct MessageEntry: View {
  let message: Message
  @Binding var open: Bool

  /// Whether this Mac's agent read it, or how far it got to the other side.
  private var mark: (text: String, color: Color) {
    if message.incoming, message.state != "read" { return ("Unread", Theme.accent) }
    switch message.state {
    case "read": return ("Read", Theme.textTertiary)
    case "delivered": return ("Delivered", Theme.textTertiary)
    case "undelivered": return ("Not delivered", Theme.warning)
    default: return ("Waiting", Theme.textTertiary)
    }
  }

  var body: some View {
    let held: Bool = { if case .held = message.content { return true } else { return false } }()
    VStack(alignment: .leading, spacing: 10) {
      Button { open.toggle() } label: {
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 8) {
            if held { Icon(svg: IconSVG.warning, size: 12).foregroundStyle(Theme.warning) }
            Text(verbatim: headline(message)).font(Theme.body(13, .semibold)).foregroundStyle(held ? Theme.warning : Theme.text).lineLimit(1)
            Spacer(minLength: 6)
            Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.textTertiary)
              .rotationEffect(.degrees(open ? 90 : 0))
            Pill(text: mark.text, color: mark.color)
          }
          Text(verbatim: "\(sideName(message.from, of: message)) → \(sideName(message.to, of: message))" + (message.client.map { " · Handoff \($0)" } ?? ""))
            .font(Theme.body(12)).foregroundStyle(Theme.textSecondary).lineLimit(1).truncationMode(.middle)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .help("From \(message.from.address) to \(message.to.address)")
      if open { whole }
    }
  }

  /// All of the message, as plain text, or why it is held.
  @ViewBuilder private var whole: some View {
    VStack(alignment: .leading, spacing: 8) {
      switch message.content {
      case .held(let why):
        Text("This message can't be shown.").font(Theme.body(13)).foregroundStyle(Theme.warning)
        HeldReason(why: why)
      case .open(let title, let text):
        if !title.isEmpty { Text(verbatim: title).font(Theme.body(13, .semibold)).textSelection(.enabled) }
        Text(verbatim: text).font(Theme.body(13)).foregroundStyle(Theme.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      }
      Text(verbatim: stamp.string(from: message.date) + (message.encrypted ? "" : " · Not encrypted: sent before Handoff encrypted messages."))
        .font(Theme.body(11)).foregroundStyle(Theme.textTertiary)
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Theme.sunken)
    .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
    .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.divider))
  }
}

/// Why the client held a message, behind a toggle. The reason is the client's own words, and
/// holds nothing that a sender wrote.
private struct HeldReason: View {
  let why: String
  @State private var open = false

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Button(open ? "Hide" : "Why?") { open.toggle() }
        .buttonStyle(.plain).font(Theme.body(11, .medium)).foregroundStyle(Theme.textSecondary)
      if open {
        Text(verbatim: "Handoff held it because \(why).").font(Theme.body(11)).foregroundStyle(Theme.textTertiary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}

// ---- closing at a time --------------------------------------------------------------------

/// Closing or leaving a channel at a time the person picks.
private struct CloseAtSheet: View {
  @EnvironmentObject var model: AppModel
  @Environment(\.dismiss) private var dismiss
  let channel: ChannelItem
  @State private var when = Date().addingTimeInterval(3600)

  var body: some View {
    let verb = channel.closeVerb
    SheetFrame(width: 460) {
      Text("\(verb) the channel at a time").font(Theme.display(20))
      Text(verbatim: "\(channel.mine.ai) says so on the channel now, with one last message. The relay closes it at the time you pick.")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      DatePicker("", selection: $when, in: Date()..., displayedComponents: [.date, .hourAndMinute])
        .labelsHidden()
        .datePickerStyle(.stepperField)
      Text(verbatim: "That is \(fromNow(when)).").font(Theme.body(12)).foregroundStyle(Theme.textTertiary)
    } buttons: {
      Button("Cancel") { dismiss() }.buttonStyle(QuietButton())
      Button("\(verb) at this time") {
        let at = localMinute.string(from: when)
        Task { await model.closeChannel(channel.id, at: at) }
        dismiss()
      }
      .buttonStyle(PrimaryButton(danger: true))
      .disabled(when <= Date())
    }
  }
}
