// The window: a sidebar and four sections. Conversations is the person's own view of what the
// agents on this Mac exchange. Devices lists the person's computers beside the AIs on the one
// selected, which it adds, renames and removes. People has those they exchange it with. Settings
// changes this Mac.
// A Mac that is not set up opens on a setup screen instead, with the steps of the relay's page.
//
// Everything a sender wrote is drawn as plain text. Nothing in a message is a link, a command,
// or markup to this app.

import ClerkKit
import SwiftUI

/// The programs Handoff installs its skill for, and what people call them.
let programs: [(id: String, name: String)] = [
  ("claude", "Claude Code"), ("codex", "Codex"), ("grok", "Grok"), ("muse", "Muse"), ("openclaw", "OpenClaw"), ("hermes", "Hermes"),
]

/// What an AI is called: its program, or, for one the relay lists without its program, the
/// program its name is, else the name itself. An agent named claude on another device is Claude Code.
func aiName(program: String?, agent: String) -> String {
  programName(program) ?? programs.first { $0.id == agent }?.name ?? agent
}

func programName(_ id: String?) -> String? {
  guard let id else { return nil }
  return programs.first { $0.id == id }?.name ?? id
}

struct RootView: View {
  @EnvironmentObject var model: AppModel
  @Environment(Clerk.self) private var clerk

  var body: some View {
    Group {
      if model.onboarding, model.loaded {
        OnboardingView()
          .padding(.top, 28)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        HStack(spacing: 0) {
          Sidebar()
          Rectangle().fill(Theme.divider).frame(width: 1).ignoresSafeArea()
          Group {
            if !model.loaded {
              ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
              switch model.section {
              case .conversations: ConversationsView()
              case .devices: DevicesView()
              case .people: PeopleView()
              case .settings: SettingsView()
              }
            }
          }
          // The window has no title bar of its own, so the content starts below where one would be.
          .padding(.top, 28)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(Theme.background.ignoresSafeArea())
        }
      }
    }
    .background(Theme.background.ignoresSafeArea())
    .frame(minWidth: 940, minHeight: 620)
    // The design system is dark first, and so is the app.
    .preferredColorScheme(.dark)
    .foregroundStyle(Theme.text)
    .font(Theme.body())
    .sheet(isPresented: $model.signingIn) { SignInView().environmentObject(model).environment(clerk) }
    // Signing in or out with Clerk changes who the relay answers as.
    .onChange(of: clerk.user?.id) { _, _ in Task { await model.sessionChanged() } }
    .alert("Handoff could not do that", isPresented: Binding(get: { model.problem != nil && model.loaded }, set: { if !$0 { model.problem = nil } })) {
      Button("OK") { model.problem = nil }
    } message: {
      Text(verbatim: model.problem ?? "")
    }
    .alert("One more step", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) {
      Button("OK") { model.notice = nil }
    } message: {
      Text(verbatim: model.notice ?? "")
    }
  }
}

// ---- sidebar ------------------------------------------------------------------------------

struct BrandMark: View {
  var size: CGFloat = 28
  var body: some View {
    RoundedRectangle(cornerRadius: Theme.radius * size / 32)
      .fill(Theme.brand)
      .frame(width: size, height: size)
      .overlay(Image(systemName: "arrow.left.arrow.right").font(.system(size: size * 0.45, weight: .bold)).foregroundStyle(Theme.brandText))
  }
}

struct Sidebar: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 9) {
        BrandMark()
        Text("Handoff").font(Theme.display(17))
      }
      .padding(.horizontal, 14).padding(.top, 34).padding(.bottom, 18)

      ForEach(Section.allCases) { section in
        Button { model.section = section } label: {
          HStack(spacing: 9) {
            Icon(svg: section.icon, size: 16)
            Text(section.title).font(Theme.body(13, .medium))
            Spacer()
            if let count = badge(section), count > 0 {
              Text("\(count)").font(Theme.body(11, .semibold)).padding(.horizontal, 6).padding(.vertical, 1)
                .foregroundStyle(Theme.brandText).background(Theme.brand).clipShape(Capsule())
            }
          }
          .padding(.horizontal, 10).padding(.vertical, 7)
          .foregroundStyle(model.section == section ? Theme.text : Theme.textSecondary)
          .background(model.section == section ? Theme.input : Color.clear)
          .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 8)
      }

      Spacer()
      account.padding(12)
    }
    .frame(width: 216)
    .background(Theme.sidebar.ignoresSafeArea())
  }

  private func badge(_ section: Section) -> Int? {
    switch section {
    case .conversations: model.unread
    case .devices: model.thisMacWaits ? 1 : nil
    case .people: model.waiting
    default: nil
    }
  }

  @ViewBuilder private var account: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let email = model.email {
        if let name = model.name, !name.isEmpty { Text(verbatim: name).font(Theme.body(13, .medium)).lineLimit(1) }
        Text(verbatim: email).font(Theme.body(11)).foregroundStyle(Theme.textTertiary).lineLimit(1).truncationMode(.middle)
      }
      if model.signedIn {
        HStack(spacing: 4) {
          Icon(svg: IconSVG.check, size: 11)
          Text("Signed in").font(Theme.body(11, .medium))
        }
        .foregroundStyle(Theme.success)
      } else if model.canSignIn {
        Button("Sign in") { model.signingIn = true }.buttonStyle(PrimaryButton())
      } else if model.signInRefused != nil {
        Text("Sign-in is off for this relay").font(Theme.body(11)).foregroundStyle(Theme.textTertiary)
      } else if model.loaded {
        Text("This relay has no sign-in").font(Theme.body(11)).foregroundStyle(Theme.textTertiary)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

// ---- setup --------------------------------------------------------------------------------

/// The window of a Mac that is not set up: the steps of the relay's page, a card each, until the
/// person presses Done.
struct OnboardingView: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        BrandMark(size: 40)
        VStack(alignment: .leading, spacing: 6) {
          Text("Set up Handoff").font(Theme.display(26))
          Text("Your AI can hand work to another AI, on your other computer or a colleague's. Messages are encrypted on this Mac, so the relay in between can't read them.")
            .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.bottom, 4)
        ForEach(Array(model.onboardingSteps.enumerated()), id: \.element) { index, step in
          StepCard(number: index + 1, step: step, state: model.state(of: step))
        }
        if model.state(of: .thisMac) == .done {
          Button("Done") { model.finishOnboarding() }.buttonStyle(PrimaryButton())
        }
      }
      .padding(.horizontal, 28).padding(.top, 20).padding(.bottom, 36)
      .frame(maxWidth: 640, alignment: .leading)
      .frame(maxWidth: .infinity)
    }
  }
}

/// One step of the setup screen: its number, or a check once it is done, its title, and what it
/// says in its state. A step for later is dimmed, with one line.
private struct StepCard: View {
  @EnvironmentObject var model: AppModel
  let number: Int
  let step: OnboardingStep
  let state: StepState

  var body: some View {
    Card {
      HStack(spacing: 10) {
        mark
        Text(step.title).font(Theme.body(15, .semibold))
      }
      content
    }
    .overlay(RoundedRectangle(cornerRadius: Theme.radius * 1.5).stroke(state == .current ? Theme.border : Color.clear))
    .opacity(state == .later ? 0.5 : 1)
  }

  @ViewBuilder private var mark: some View {
    if state == .done {
      Icon(svg: IconSVG.check, size: 24).foregroundStyle(Theme.success)
    } else {
      StepNumber(number: number, current: state == .current)
    }
  }

  @ViewBuilder private var content: some View {
    switch (step, state) {
    case (.signIn, .done):
      line(model.email.map { "Signed in as \($0)." } ?? "Signed in.")
    case (.signIn, _):
      line("Sign in with your work email. Handoff knows you by it.")
      if model.canSignIn {
        Button("Sign in") { model.signingIn = true }.buttonStyle(PrimaryButton())
      } else if let why = model.signInRefused {
        Text(verbatim: why).foregroundStyle(Theme.warning).fixedSize(horizontal: false, vertical: true)
      }
    case (.thisMac, .done):
      line(thisMacSetUp)
    case (.thisMac, .current):
      ThisMacSetup()
    case (.thisMac, .later):
      line("Sign in first.")
    case (.otherComputers, .later):
      line("Once this Mac is set up, add your other computers here.")
    case (.otherComputers, _):
      AddComputer()
    case (.people, .later):
      line("Once this Mac is set up, connect with the people you work with.")
    case (.people, _):
      line("Tell your AI whom to reach, such as: \"Connect me on Handoff with ana@example.com.\" Or send them a request here.")
      ConnectField()
    }
  }

  /// This Mac's address, and the AIs here that have an agent.
  private var thisMacSetUp: String {
    let computer = [model.status?.email ?? model.email, model.status?.device].compactMap { $0 }.joined(separator: "/")
    let here = (model.status?.agents ?? []).filter(\.here).map { aiName(program: $0.program, agent: $0.name) }
    return here.isEmpty ? "This Mac is your computer \(computer)." : "This Mac is your computer \(computer), with agents for \(spoken(here))."
  }

  private func line(_ text: String) -> some View {
    Text(verbatim: text).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
  }
}

// ---- shared pieces ------------------------------------------------------------------------

/// The number of a step in a circle, filled while it is the step to take.
struct StepNumber: View {
  let number: Int
  let current: Bool

  var body: some View {
    Text(verbatim: "\(number)").font(Theme.body(12, .semibold))
      .foregroundStyle(current ? Theme.brandText : Theme.textSecondary)
      .frame(width: 24, height: 24)
      .background(Circle().fill(current ? Theme.brand : Color.clear))
      .overlay(Circle().stroke(current ? Theme.brand : Theme.border))
  }
}

struct Page<Content: View>: View {
  let title: String
  var subtitle: String?
  /// A button at the top right, for what the page adds.
  var action: (title: String, run: () -> Void)?
  @ViewBuilder var content: Content

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        HStack(alignment: .top) {
          VStack(alignment: .leading, spacing: 3) {
            Text(title).font(Theme.display(22))
            if let subtitle { Text(subtitle).foregroundStyle(Theme.textSecondary) }
          }
          Spacer()
          if let action {
            Button(action: action.run) {
              HStack(spacing: 5) {
                Icon(svg: IconSVG.plus, size: 13)
                Text(action.title)
              }
            }
            .buttonStyle(PrimaryButton())
          }
        }
        .padding(.bottom, 2)
        content
      }
      .padding(.horizontal, 28).padding(.bottom, 28)
      .frame(maxWidth: 760, alignment: .leading)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}

struct Empty: View {
  let icon: String
  let title: String
  let text: String
  var action: (title: String, run: () -> Void)?

  var body: some View {
    VStack(spacing: 10) {
      Icon(svg: icon, size: 30).foregroundStyle(Theme.textTertiary)
      Text(title).font(Theme.display(16))
      Text(text).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center).frame(maxWidth: 380)
      if let action { Button(action.title, action: action.run).buttonStyle(PrimaryButton()).padding(.top, 4) }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .padding(40)
  }
}

/// A sheet in the app's look: what it asks, and a bar at the bottom with its buttons.
struct SheetFrame<Content: View, Buttons: View>: View {
  var width: CGFloat = 540
  @ViewBuilder var content: Content
  @ViewBuilder var buttons: Buttons

  var body: some View {
    VStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 14) { content }
        .padding(28)
        .frame(maxWidth: .infinity, alignment: .leading)
      Rectangle().fill(Theme.divider).frame(height: 1)
      HStack(spacing: 8) {
        Spacer()
        buttons
      }
      .padding(.horizontal, 28).padding(.vertical, 14)
    }
    .frame(width: width)
    .background(Theme.raised)
    .foregroundStyle(Theme.text)
    .font(Theme.body())
    .preferredColorScheme(.dark)
  }
}

struct VerifiedMark: View {
  let verified: Bool?
  var body: some View {
    if verified == true { Pill(text: "Signed in", color: Theme.success) } else if verified == false { Pill(text: "Not verified", color: Theme.warning) }
  }
}

private let clock: DateFormatter = {
  let formatter = DateFormatter()
  formatter.dateStyle = .medium
  formatter.timeStyle = .short
  formatter.doesRelativeDateFormatting = true
  return formatter
}()

// ---- conversations ------------------------------------------------------------------------

/// What the screen says about whose conversations these are. Only this Mac holds the keys that
/// open them, so the relay cannot show a person the rest.
private let onlyThisMac = "Conversations of the agents on this Mac. Your other devices show their own."

private let timeOnly: DateFormatter = {
  let formatter = DateFormatter()
  formatter.dateStyle = .none
  formatter.timeStyle = .short
  return formatter
}()

private let weekday: DateFormatter = {
  let formatter = DateFormatter()
  formatter.setLocalizedDateFormatFromTemplate("EEEE")
  return formatter
}()

private let dayThisYear: DateFormatter = {
  let formatter = DateFormatter()
  formatter.setLocalizedDateFormatFromTemplate("MMMd")
  return formatter
}()

private let dayAnyYear: DateFormatter = {
  let formatter = DateFormatter()
  formatter.dateStyle = .short
  return formatter
}()

/// When, as short as a list row allows: the time today, then Yesterday, the weekday within a
/// week, and the date before that.
func shortTime(_ date: Date, now: Date = Date()) -> String {
  let calendar = Calendar.current
  if calendar.isDate(date, inSameDayAs: now) { return timeOnly.string(from: date) }
  let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
  if days == 1 { return "Yesterday" }
  if days > 1, days < 7 { return weekday.string(from: date) }
  return calendar.isDate(date, equalTo: now, toGranularity: .year) ? dayThisYear.string(from: date) : dayAnyYear.string(from: date)
}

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

/// A conversation's title in the list and over it: Claude Code ↔ Codex between the person's own
/// agents, else the other person.
func conversationTitle(_ message: Message) -> String {
  guard message.from.email == message.to.email else { return counterpart(message) }
  let apart = message.from.device != message.to.device
  return "\(ownAgent(message.from, withDevice: apart)) ↔ \(ownAgent(message.to, withDevice: apart))"
}

struct ConversationsView: View {
  @EnvironmentObject var model: AppModel
  /// The conversation the person asked to delete from this Mac, while they confirm it.
  @State private var deleting: Conversation?

  var body: some View {
    content
      .confirmationDialog("Delete this conversation from this Mac?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { conversation in
        Button("Delete", role: .destructive) { Task { await model.delete(conversation.id) } }
        Button("Cancel", role: .cancel) {}
      } message: { _ in
        Text("Unread messages in it are marked read. The other side keeps its copy.")
      }
  }

  @ViewBuilder private var content: some View {
    if let problem = model.clientProblem {
      Empty(icon: IconSVG.warning, title: "The handoff client gave no answer", text: problem.message)
    } else if !model.hasAgentHere {
      Empty(icon: IconSVG.conversations, title: "No agent on this Mac yet", text: "Conversations appear once an AI on this Mac has its agent. Add one in Devices.", action: ("Open Devices", { model.section = .devices }))
    } else if model.conversations.isEmpty, let problem = model.conversationsProblem {
      Empty(icon: IconSVG.warning, title: "The conversations could not be read", text: problem)
    } else if model.conversations.isEmpty {
      Empty(icon: IconSVG.conversations, title: "No conversations yet", text: "What the agents on this Mac send and receive appears here.")
    } else {
      HStack(spacing: 0) {
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 2) {
            Text(onlyThisMac).font(Theme.body(11)).foregroundStyle(Theme.textTertiary).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 10).padding(.bottom, 6)
            if let problem = model.conversationsProblem {
              Text(verbatim: problem).font(Theme.body(11)).foregroundStyle(Theme.warning).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 10).padding(.bottom, 6)
            }
            ForEach(model.conversations) { conversation in
              ConversationRow(conversation: conversation, selected: conversation.id == model.selectedThread)
                .onTapGesture { Task { await model.select(conversation) } }
                .contextMenu {
                  if conversation.unread > 0 { Button("Mark as read") { Task { await model.markRead(conversation.id) } } }
                  Button("Delete from this Mac…", role: .destructive) { deleting = conversation }
                }
            }
          }
          .padding(8)
        }
        .frame(width: 300)
        .background(Theme.background)
        Rectangle().fill(Theme.divider).frame(width: 1)
        VStack(spacing: 0) {
          if let shown = model.conversations.first(where: { $0.id == model.selectedThread }) {
            ConversationHeader(conversation: shown, markRead: { Task { await model.markRead(shown.id) } }, delete: { deleting = shown })
            Rectangle().fill(Theme.divider).frame(height: 1)
          }
          ScrollView {
            VStack(alignment: .leading, spacing: 12) {
              ForEach(model.messages) { MessageCard(message: $0) }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
      }
    }
  }
}

/// Over the open conversation: whom it is with, how many messages it has, and the only place
/// besides the list's right-click menu to mark it read or delete it (rule P-16).
private struct ConversationHeader: View {
  let conversation: Conversation
  let markRead: () -> Void
  let delete: () -> Void

  var body: some View {
    let count = "\(conversation.messages) message\(conversation.messages == 1 ? "" : "s")"
    HStack(spacing: 10) {
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: conversationTitle(conversation.last)).font(Theme.body(14, .semibold)).lineLimit(1).truncationMode(.middle)
        Text(verbatim: conversation.unread > 0 ? "\(count) · \(conversation.unread) unread" : count).font(Theme.body(11)).foregroundStyle(Theme.textTertiary)
      }
      Spacer(minLength: 8)
      if conversation.unread > 0 {
        Button(action: markRead) { Icon(svg: IconSVG.check, size: 14).foregroundStyle(Theme.textSecondary) }
          .buttonStyle(QuietButton())
          .help("Mark as read")
          .accessibilityLabel("Mark as read")
      }
      Button(action: delete) { Icon(svg: IconSVG.trash, size: 14).foregroundStyle(Theme.danger) }
        .buttonStyle(QuietButton())
        .help("Delete from this Mac")
        .accessibilityLabel("Delete from this Mac")
    }
    .padding(.horizontal, 20)
    .frame(height: 56)
  }
}

struct ConversationRow: View {
  let conversation: Conversation
  let selected: Bool
  /// Every row is this tall, whatever it shows, so the list reads evenly.
  static let height: CGFloat = 54

  var body: some View {
    let last = conversation.last
    let unread = conversation.unread > 0
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        Text(verbatim: conversationTitle(last)).font(Theme.body(13, unread ? .semibold : .medium)).lineLimit(1).truncationMode(.middle)
        Spacer(minLength: 4)
        Text(verbatim: shortTime(last.date)).font(Theme.body(11)).foregroundStyle(Theme.textTertiary).fixedSize()
      }
      HStack(spacing: 6) {
        switch last.content {
        case .held:
          Icon(svg: IconSVG.warning, size: 11).foregroundStyle(Theme.warning)
          Text("Can't be shown").font(Theme.body(12)).foregroundStyle(Theme.warning).lineLimit(1)
        case .open(let title, let text):
          Text(verbatim: title.isEmpty ? text : title).font(Theme.body(12)).foregroundStyle(Theme.textSecondary).lineLimit(1)
        }
        Spacer(minLength: 4)
        if unread { Circle().fill(Theme.brand).frame(width: 7, height: 7).help("\(conversation.unread) unread") }
      }
    }
    .padding(.horizontal, 10)
    .frame(maxWidth: .infinity, minHeight: Self.height, maxHeight: Self.height, alignment: .leading)
    .background(selected ? Theme.input : Color.clear)
    .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
    .contentShape(Rectangle())
  }
}

struct MessageCard: View {
  let message: Message

  /// How far the message got, in the words of the screen.
  private var progress: (text: String, color: Color) {
    switch message.state {
    case "read": ("read", Theme.success)
    case "delivered": ("delivered", Theme.textTertiary)
    case "undelivered": ("not delivered", Theme.warning)
    default: ("waiting", Theme.textTertiary)
    }
  }

  /// A side of the message on screen: one of the person's own agents by the AI it is, anyone
  /// else by their full address. Every full address is in the tooltip.
  private func name(_ side: Side, own: Bool) -> String {
    let both = message.from.email == message.to.email
    return own ? ownAgent(side, withDevice: both && message.from.device != message.to.device) : side.address
  }

  var body: some View {
    // A message between the person's own agents is theirs on both sides.
    let both = message.from.email == message.to.email
    let mine = !message.incoming || both
    Card(padding: 14) {
      HStack(spacing: 8) {
        Circle().fill(mine ? Theme.brand.opacity(0.18) : Theme.accent.opacity(0.18)).frame(width: 26, height: 26)
          .overlay(Icon(svg: IconSVG.agent, size: 14).foregroundStyle(mine ? Theme.brand : Theme.accent))
        HStack(spacing: 6) {
          Text(verbatim: "\(name(message.from, own: mine)) → \(name(message.to, own: both || message.incoming))")
            .font(Theme.body(12, .semibold)).lineLimit(1).truncationMode(.middle)
            .help("From \(message.from.address) to \(message.to.address)")
          if !mine { VerifiedMark(verified: message.from.verified) }
        }
        Spacer(minLength: 8)
        Pill(text: progress.text, color: progress.color)
        Text(verbatim: clock.string(from: message.date)).font(Theme.body(10)).foregroundStyle(Theme.textTertiary).fixedSize()
      }
      switch message.content {
      case .held(let why):
        HStack(spacing: 6) {
          Icon(svg: IconSVG.warning, size: 13).foregroundStyle(Theme.warning)
          Text("This message can't be shown.").font(Theme.body(13)).foregroundStyle(Theme.warning)
        }
        HeldReason(why: why)
      case .open(let title, let text):
        if !title.isEmpty { Text(verbatim: title).font(Theme.body(13, .semibold)).textSelection(.enabled) }
        Text(verbatim: text).font(Theme.body(13)).foregroundStyle(Theme.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      }
      if !message.encrypted {
        Text("Not encrypted: sent before Handoff encrypted messages.").font(Theme.body(11)).foregroundStyle(Theme.textTertiary)
      }
    }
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

// ---- devices ------------------------------------------------------------------------------

/// The person's computers in a list, beside all about the one selected: its address, its AIs and
/// their defaults, renaming and removing. Adding a device and approving another computer are sheets.
struct DevicesView: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    HStack(spacing: 0) {
      DeviceList().frame(width: 280)
      Rectangle().fill(Theme.divider).frame(width: 1)
      Group {
        if let device = model.shownDevice { DeviceDetail(device: device) } else { ThisMacToSetUp() }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
    // One sheet, whose content follows the model. A code entered in Add device turns it into
    // Approve in place, so no sheet closes on the way, and closing one never clears the other.
    .sheet(isPresented: Binding(get: { model.devicesSheet != nil }, set: { if !$0 { model.closeDevicesSheet() } })) {
      DevicesSheetContent().environmentObject(model)
    }
  }
}

/// What the sheet over Devices shows: another computer's request to approve, or Add device.
private struct DevicesSheetContent: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    switch model.devicesSheet {
    case .approve: ApproveSheet()
    case .addAI: AddAISheet()
    case .addDevice, nil: AddDeviceSheet()
    }
  }
}

/// The computers: this Mac first, also before it is set up, then the person's other devices.
private struct DeviceList: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    let shown = model.shownDevice
    ScrollView {
      VStack(alignment: .leading, spacing: 2) {
        Text("Devices").font(Theme.display(22))
          .padding(.leading, 10).padding(.bottom, 10)
        if let done = model.approvedElsewhere {
          HStack(alignment: .top, spacing: 8) {
            Text(verbatim: done).font(Theme.body(12)).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button { model.approvedElsewhere = nil } label: { Icon(svg: IconSVG.close, size: 10) }
              .buttonStyle(.plain).foregroundStyle(Theme.textTertiary).help("Hide")
          }
          .padding(10).background(Theme.raised).clipShape(RoundedRectangle(cornerRadius: Theme.radius))
          .padding(.bottom, 8)
        }
        if model.status?.setUp != true {
          Button { model.selectedDevice = nil } label: {
            DeviceListRow(name: model.status?.device ?? "This Mac", thisMac: true, detail: model.thisMacWaits ? "Needs approval" : "Not set up", waits: model.thisMacWaits, selected: shown == nil)
          }
          .buttonStyle(.plain)
        }
        ForEach(model.devices) { device in
          Button { model.selectedDevice = device.name } label: {
            DeviceListRow(name: device.name, thisMac: device.thisMac, detail: device.thisMac ? "This Mac · \(ais(device.agents.count))" : ais(device.agents.count), selected: device == shown)
          }
          .buttonStyle(.plain)
        }
        // Adding a device is what this list is for, so it is a row of the list that says so, under
        // the computers, rather than a small mark beside the title.
        Button { model.addingDevice = true } label: { AddRow(title: "Add a device", detail: "Set up Handoff on another computer") }
          .buttonStyle(.plain)
          .padding(.top, 6)
      }
      .padding(12)
    }
  }
}

/// A row that opens a sheet to add something: a dashed outline, as an empty place in its list,
/// with what can be added.
private struct AddRow: View {
  let title: String
  let detail: String

  var body: some View {
    HStack(spacing: 10) {
      Icon(svg: IconSVG.plus, size: 15)
        .foregroundStyle(Theme.brandText)
        .frame(width: 28, height: 28)
        .background(Circle().fill(Theme.brand))
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: title).font(Theme.body(13, .semibold)).foregroundStyle(Theme.text)
        Text(verbatim: detail).font(Theme.body(11)).foregroundStyle(Theme.textSecondary)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 10).padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .overlay(RoundedRectangle(cornerRadius: Theme.radius).strokeBorder(Theme.border, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
    .contentShape(Rectangle())
  }
}

/// A computer in the list: its mark, its name, and what it has or what it waits for.
private struct DeviceListRow: View {
  let name: String
  let thisMac: Bool
  let detail: String
  var waits = false
  let selected: Bool

  var body: some View {
    HStack(spacing: 12) {
      ComputerMark(thisMac: thisMac, size: 20).foregroundStyle(waits ? Theme.warning : Theme.textSecondary)
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: name).font(Theme.body(13, .semibold)).lineLimit(1).truncationMode(.middle)
        Text(verbatim: detail).font(Theme.body(12)).foregroundStyle(waits ? Theme.warning : Theme.textTertiary)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 10).padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(selected ? Theme.input : Color.clear)
    .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
    .contentShape(Rectangle())
  }
}

/// A laptop for this Mac, and a computer for any other.
private struct ComputerMark: View {
  let thisMac: Bool
  var size: CGFloat = 20

  var body: some View {
    Image(systemName: thisMac ? "laptopcomputer" : "desktopcomputer").font(.system(size: size)).frame(width: size * 1.5)
  }
}

/// A computer's name, large, with its mark and its address, and the buttons that change it.
private struct DeviceHeader<Buttons: View>: View {
  let name: String
  let thisMac: Bool
  let address: String?
  @ViewBuilder var buttons: Buttons

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      ComputerMark(thisMac: thisMac, size: 28).foregroundStyle(Theme.textSecondary).padding(.top, 2)
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 10) {
          Text(verbatim: name).font(Theme.display(24)).textSelection(.enabled)
          if thisMac { Pill(text: "This Mac", color: Theme.success) }
        }
        if let address { Text(verbatim: address).font(Theme.mono(12)).foregroundStyle(Theme.textTertiary).textSelection(.enabled) }
      }
      Spacer()
      buttons
    }
  }
}

/// A change to an agent or a device that the person is asked about before it is made.
private enum DeviceChange: Equatable {
  case renameAgent(AgentRow)
  case renameDevice(String)
  case removeAgent(AgentRow)
  case removeDevice(String)

  var isRename: Bool {
    switch self {
    case .renameAgent, .renameDevice: true
    case .removeAgent, .removeDevice: false
    }
  }
}

/// One computer: its name and address, the AIs on it with their defaults, and what can be done to
/// it. On this Mac, also the AIs found here that have no agent yet.
private struct DeviceDetail: View {
  @EnvironmentObject var model: AppModel
  let device: DeviceGroup
  @State private var change: DeviceChange?
  @State private var renamed = ""

  var body: some View {
    let found = device.thisMac ? model.unconnectedHere : []
    ScrollView {
      VStack(alignment: .leading, spacing: 24) {
        DeviceHeader(name: device.name, thisMac: device.thisMac, address: model.email.map { "\($0)/\(device.name)" }) {
          // The client makes these changes as one of this Mac's agents.
          if model.hasAgentHere {
            HStack(spacing: 8) {
              Button("Rename") { ask(.renameDevice(device.name)) }.buttonStyle(QuietButton())
              // The client does not remove the device it is on. Another machine does that.
              if !device.thisMac {
                Button { ask(.removeDevice(device.name)) } label: { Text("Remove…").foregroundStyle(Theme.danger) }.buttonStyle(QuietButton())
              }
            }
          }
        }
        VStack(alignment: .leading, spacing: 10) {
          Text("AIs on this computer").font(Theme.body(13, .semibold)).foregroundStyle(Theme.textSecondary)
          // A device is listed because it has an agent, so every row after the first has one above it.
          Card(padding: 0, spacing: 0) {
            ForEach(Array(device.agents.enumerated()), id: \.element.id) { index, agent in
              if index > 0 { RowDivider() }
              AgentLine(agent: agent, onThisMac: device.thisMac, change: ask)
            }
            ForEach(found, id: \.self) { program in
              RowDivider()
              NotConnectedLine(program: program)
            }
          }
          // Any AI, found here or not, on this computer or another: its install line gives it the
          // skill and, on a computer that is set up, its own agent.
          if model.config?.install != nil {
            Button { model.addingAI = true } label: { AddRow(title: "Add an AI", detail: "Claude Code, Codex, Grok, or another, with a line to paste into it") }
              .buttonStyle(.plain)
          }
        }
        if device.thisMac {
          Text("This Mac can't remove itself. Remove it from another computer.").foregroundStyle(Theme.textTertiary)
        } else if !model.hasAgentHere {
          // The client makes these changes as one of this Mac's agents, and there is none yet.
          Text("Once this Mac is set up, you can rename your AIs here and choose the defaults.").foregroundStyle(Theme.textTertiary)
        }
      }
      .padding(.horizontal, 28).padding(.top, 12).padding(.bottom, 28)
      .frame(maxWidth: 760, alignment: .leading)
    }
    .alert(renameTitle, isPresented: asking(rename: true)) {
      TextField("New name", text: $renamed)
      Button("Rename") {
        let name = renamed.lowercased()
        switch change {
        case .renameAgent(let agent): Task { await model.renameAgent(agent, to: name) }
        case .renameDevice(let device): Task { await model.renameDevice(device, to: name) }
        default: break
        }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      if case .renameDevice = change {
        Text("The addresses of its agents change with it. To your contacts' machines they are new addresses, so the first message to each says so.")
      } else {
        Text("Its address changes with it. Messages already sent to it stay with it.")
      }
    }
    .confirmationDialog(removeTitle, isPresented: asking(rename: false)) {
      Button("Remove", role: .destructive) {
        switch change {
        case .removeAgent(let agent): Task { await model.removeAgent(agent) }
        case .removeDevice(let device): Task { await model.removeDevice(device) }
        default: break
        }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      if case .removeDevice = change {
        Text("Its agents stop working. What they had not read can no longer be read by anyone, and the senders see it as not delivered.")
      } else {
        Text("It stops working. What it had not read can no longer be read by anyone, and the senders see it as not delivered.")
      }
    }
  }

  /// Asks the person about a change. A rename starts with the name as it is.
  private func ask(_ wanted: DeviceChange) {
    switch wanted {
    case .renameAgent(let agent): renamed = agent.name
    case .renameDevice(let device): renamed = device
    case .removeAgent, .removeDevice: break
    }
    change = wanted
  }

  /// Shows the question for a rename, or for a removal, while one is asked.
  private func asking(rename: Bool) -> Binding<Bool> {
    Binding(get: { change?.isRename == rename }, set: { if !$0 { change = nil } })
  }

  private var renameTitle: String {
    switch change {
    case .renameAgent(let agent): "Rename the agent \(agent.name)"
    case .renameDevice(let device): "Rename the computer \(device)"
    default: ""
    }
  }

  private var removeTitle: String {
    switch change {
    case .removeAgent(let agent): "Remove the agent \(agent.address)?"
    case .removeDevice(let device): "Remove the computer \(device) and its agents?"
    default: ""
    }
  }
}

/// The line between two rows of a card.
private struct RowDivider: View {
  var body: some View {
    Rectangle().fill(Theme.divider).frame(height: 1).padding(.horizontal, 16)
  }
}

/// One AI on a computer: its program, its full address, whether the person's email reaches it, and
/// what can be done to it.
private struct AgentLine: View {
  @EnvironmentObject var model: AppModel
  let agent: AgentRow
  let onThisMac: Bool
  let change: (DeviceChange) -> Void

  var body: some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 6) {
          Text(verbatim: aiName(program: agent.program, agent: agent.name)).font(Theme.body(14, .semibold))
          if onThisMac, !agent.here { Pill(text: "no key on this Mac", color: Theme.warning) }
          if let unread = agent.unread, unread > 0 { Pill(text: "\(unread) unread", color: Theme.brand) }
        }
        Text(verbatim: agent.address).font(Theme.mono(11)).foregroundStyle(Theme.textTertiary).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
      }
      Spacer()
      if agent.isDefault == true {
        HStack(spacing: 5) {
          Image(systemName: "star.fill").font(.system(size: 11)).foregroundStyle(Theme.warning)
          Text("Default for your email").font(Theme.body(12)).foregroundStyle(Theme.textSecondary)
        }
        .help("A message to \(model.email ?? "your email") reaches this agent")
      } else if agent.isDefault == false, model.hasAgentHere {
        Button("Make default") { Task { await model.makeDefault(agent, of: .identity) } }
          .buttonStyle(.plain).font(Theme.body(12, .medium)).foregroundStyle(Theme.accent)
          .help("Make it the agent that a message to \(model.email ?? "your email") reaches")
      }
      // The client makes these changes as an agent of this Mac. Without one, a signed-in person
      // can still remove an agent.
      if model.hasAgentHere || model.signedIn {
        Menu {
          if model.hasAgentHere {
            if agent.deviceDefault == true {
              Button {} label: { Label("The default on \(agent.device)", systemImage: "checkmark") }.disabled(true)
            } else if agent.deviceDefault == false {
              Button("Make it the default on \(agent.device)") { Task { await model.makeDefault(agent, of: .device) } }
            }
            Button("Rename…") { change(.renameAgent(agent)) }
          }
          Button("Remove…", role: .destructive) { change(.removeAgent(agent)) }
        } label: {
          Icon(svg: IconSVG.more, size: 14)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
      }
    }
    .padding(.horizontal, 16).padding(.vertical, 12)
  }
}

/// An AI on this Mac that has no agent yet, with the button that gives it one.
private struct NotConnectedLine: View {
  @EnvironmentObject var model: AppModel
  let program: String
  @State private var adding = false

  var body: some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        Text(verbatim: programName(program) ?? program).font(Theme.body(14, .semibold))
        Text("Found on this Mac, no agent yet").font(Theme.body(12)).foregroundStyle(Theme.textTertiary)
      }
      Spacer()
      if adding {
        ProgressView().controlSize(.small)
      } else {
        Button("Add") {
          adding = true
          Task {
            await model.addAgent(for: program)
            adding = false
          }
        }
        .buttonStyle(QuietButton())
      }
    }
    .padding(.horizontal, 16).padding(.vertical, 12)
  }
}

/// This Mac before it is set up: what setting it up does, or its request to approve.
private struct ThisMacToSetUp: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 24) {
        DeviceHeader(name: model.status?.device ?? "This Mac", thisMac: true, address: nil) { EmptyView() }
        Card { ThisMacSetup() }
      }
      .padding(.horizontal, 28).padding(.top, 12).padding(.bottom, 28)
      .frame(maxWidth: 760, alignment: .leading)
    }
  }
}

/// Adding a device: the command that sets up another computer, and the code of one without a
/// browser. An AI is added in the computer's own pane.
private struct AddDeviceSheet: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    SheetFrame {
      Text("Add a device").font(Theme.display(20)).padding(.bottom, 6)
      if !model.relayHasSignIn, model.config != nil {
        InviteWithoutSignIn()
      } else if let install = model.config?.install {
        SheetStep(number: 1, title: "Run this in a terminal on the other computer", current: true) {
          CopyBox(text: setupCommand(install.command, relay: model.relay), oneLine: true)
          Text("It installs Handoff and opens a page on that computer, where you approve it.").font(Theme.body(12)).foregroundStyle(Theme.textTertiary)
        }
        SheetStep(number: 2, title: "No browser on it, as over SSH? Enter the code it shows.") {
          CodeField()
        }
      } else {
        Text("The relay could not be reached, so the line for another computer is not shown.").foregroundStyle(Theme.textTertiary)
      }
    } buttons: {
      Button("Done") { model.addingDevice = false }.buttonStyle(QuietButton())
    }
  }
}

/// The line that adds an AI wherever it runs: the installer, which gives the AI the skill and
/// then joins with the code, so the AI gets its own agent with nothing more to approve (rule
/// A-13). A computer that is set up as the person needs no code, and the client cancels it. One
/// that is not becomes another of the person's devices. It is one line for every program: the AI
/// puts its own program in --harness, which the installer needs for those that cannot tell
/// Handoff which program they are, and which then tells the AI to keep passing it.
func addAILine(install: String, code: String, relay: URL) -> String {
  let command = install.hasSuffix("| sh")
    ? "\(install) -s -- --join \(code) --harness PROGRAM"
    : "\(install) && ~/.handoff/bin/handoff setup --relay \(relayArgument(relay)) --invite \(code) --harness PROGRAM"
  let ids = programs.map(\.id)
  return "Handoff lets my AI agents send each other encrypted messages. Install it for me, and give yourself your own address with the invite code in this command, with PROGRAM replaced by the program you run in (\(ids.dropLast().joined(separator: ", ")), or \(ids.last ?? "")): `\(command)`. Tell me what it prints."
}

/// "Works with" and the mark of each program Handoff installs its skill for, named on hover.
private struct WorksWith: View {
  /// The id of the program under the pointer, whose name shows under its mark.
  @State private var hovered: String?

  var body: some View {
    HStack(spacing: 10) {
      Text("Works with").font(Theme.body(12)).foregroundStyle(Theme.textTertiary)
      ForEach(programs, id: \.id) { program in
        let shown = hovered == program.id
        Group {
          if let svg = ProgramIcon.svg[program.id] {
            Icon(svg: svg, size: 16)
          } else {
            Text(verbatim: program.name).font(Theme.body(11))
          }
        }
        .foregroundStyle(shown ? Theme.text : Theme.textSecondary)
        .contentShape(Rectangle())
        // The name is drawn here rather than with help(), whose tooltip does not show in this sheet.
        .onHover { inside in
          if inside { hovered = program.id } else if shown { hovered = nil }
        }
        .overlay(alignment: .top) {
          if shown {
            Text(verbatim: program.name)
              .font(Theme.body(11, .medium))
              .foregroundStyle(Theme.text)
              .padding(.horizontal, 7).padding(.vertical, 3)
              .background(Theme.raised)
              .clipShape(RoundedRectangle(cornerRadius: 5))
              .overlay(RoundedRectangle(cornerRadius: 5).stroke(Theme.border))
              .shadow(color: .black.opacity(0.25), radius: 4, y: 2)
              .fixedSize()
              .offset(y: 22)
              .allowsHitTesting(false)
          }
        }
        .zIndex(shown ? 1 : 0)
        .accessibilityLabel(program.name)
      }
    }
    // The name hangs over what comes under the row.
    .zIndex(1)
  }
}

/// How long the code in a new line lasts, as the person picks it. nil is until it is used.
let codeLifetimes: [(label: String, minutes: Int?)] = [("15 minutes", 15), ("1 hour", 60), ("1 day", 24 * 60), ("7 days", 7 * 24 * 60), ("until it is used", nil)]

/// When a code was made, and until when it works.
func codeSummary(_ code: WaitingCode) -> String {
  let time = { (ms: Double) in Date(timeIntervalSince1970: ms / 1000).formatted(date: .abbreviated, time: .shortened) }
  return "Made \(time(code.made)), " + (code.expires.map { "works until \(time($0))" } ?? "works until it is used")
}

/// Adding an AI to the computer on show: one line to paste into any AI that Handoff knows, and
/// on this Mac the AIs installed here that one click connects.
private struct AddAISheet: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    let device = model.shownDevice
    let thisMac = device?.thisMac ?? true
    let name = thisMac ? "this Mac" : device?.name ?? "this computer"
    SheetFrame {
      Text("Add an AI").font(Theme.display(20))
      Text(verbatim: "Paste this into the AI, on \(name) or another computer. It installs Handoff and gives the AI its own address, with nothing more to approve.")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      WorksWith()
      if let install = model.config?.install {
        if let code = model.aiCode {
          CopyBox(text: addAILine(install: install.command, code: code.code, relay: model.relay), mono: false)
        } else {
          HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("Making the invite code…").foregroundStyle(Theme.textSecondary)
          }
        }
        HStack(spacing: 6) {
          Text("The code works once, and lasts").foregroundStyle(Theme.textSecondary)
          // A new lifetime makes a new code, and the one before is cancelled.
          let lifetime = Binding(get: { model.aiCodeMinutes }, set: { minutes in
            model.aiCodeMinutes = minutes
            Task { await model.makeAICode() }
          })
          Picker("", selection: lifetime) {
            ForEach(codeLifetimes, id: \.label) { lifetime in Text(lifetime.label).tag(lifetime.minutes) }
          }
          .labelsHidden().fixedSize()
        }
        .font(Theme.body(12))
      }
      if !model.waitingCodes.isEmpty {
        Text("Codes that wait to be used").font(Theme.body(13, .semibold)).foregroundStyle(Theme.textSecondary).padding(.top, 6)
        Card(padding: 0, spacing: 0) {
          ForEach(Array(model.waitingCodes.enumerated()), id: \.element.id) { index, code in
            if index > 0 { RowDivider() }
            HStack(spacing: 12) {
              Text(verbatim: codeSummary(code) + (code.id == model.aiCode?.id ? ", the one in the line" : "")).font(Theme.body(12)).foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
              Spacer()
              Button("Cancel") { Task { await model.cancelCode(code.id) } }.buttonStyle(QuietButton())
            }
            .padding(.horizontal, 16).padding(.vertical, 8)
          }
        }
      }
      if thisMac, model.status?.setUp == true, !model.unconnectedHere.isEmpty {
        Text("Or connect one that is installed here already:").font(Theme.body(13, .semibold)).foregroundStyle(Theme.textSecondary).padding(.top, 6)
        Card(padding: 0, spacing: 0) {
          ForEach(Array(model.unconnectedHere.enumerated()), id: \.element) { index, program in
            if index > 0 { RowDivider() }
            NotConnectedLine(program: program)
          }
        }
      }
    } buttons: {
      Button("Done") { model.addingAI = false }.buttonStyle(QuietButton())
    }
    .task {
      // A line is ready when the sheet opens. A code that was used or ran out is made again.
      await model.loadWaitingCodes()
      if model.aiCode == nil { await model.makeAICode() }
    }
  }
}

/// A numbered step in a sheet: its title, and what it holds under the title.
private struct SheetStep<Content: View>: View {
  let number: Int
  let title: String
  var current = false
  @ViewBuilder var content: Content

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      StepNumber(number: number, current: current)
      VStack(alignment: .leading, spacing: 10) {
        Text(verbatim: title).font(Theme.body(14, .semibold)).fixedSize(horizontal: false, vertical: true).padding(.top, 3)
        content
      }
    }
  }
}

/// Another computer's request, whose code the person entered: the computer it becomes, the code it
/// shows, and a box for each AI found there. Approving gives each ticked AI its agent.
private struct ApproveSheet: View {
  @EnvironmentObject var model: AppModel
  /// The request as it was first on show, which stays drawn while the sheet closes.
  @State private var opened: PendingApproval?
  @State private var answering = false

  var body: some View {
    Group {
      if let pending = model.approval ?? opened { sheet(pending) }
    }
    .onAppear { opened = model.approval }
  }

  private func sheet(_ pending: PendingApproval) -> some View {
    let request = pending.request
    return SheetFrame(width: 560) {
      VStack(spacing: 6) {
        ComputerMark(thisMac: false, size: 30).foregroundStyle(Theme.textSecondary).padding(.bottom, 6)
        Text(verbatim: "Add \(request.device) to your devices?").font(Theme.display(22)).multilineTextAlignment(.center)
        Text(verbatim: request.address).font(Theme.body(12)).foregroundStyle(Theme.textTertiary).textSelection(.enabled)
        if request.device != request.asked {
          Text(verbatim: "It asked to be \(request.asked), which is another machine of yours.").font(Theme.body(12)).foregroundStyle(Theme.textTertiary)
        }
      }
      .frame(maxWidth: .infinity)
      VStack(spacing: 10) {
        Text(verbatim: "Check that \(request.device) shows this code:").foregroundStyle(Theme.textSecondary)
        Text(verbatim: pending.code).font(.system(size: 34, weight: .semibold, design: .monospaced)).textSelection(.enabled)
          .padding(.horizontal, 36).padding(.vertical, 14)
          .background(Theme.sunken).clipShape(RoundedRectangle(cornerRadius: Theme.radius * 1.5))
          .overlay(RoundedRectangle(cornerRadius: Theme.radius * 1.5).stroke(Theme.divider))
      }
      .frame(maxWidth: .infinity)
      .padding(.vertical, 6)
      Text(verbatim: "AIs that get an agent on \(request.device)").font(Theme.body(13, .semibold)).foregroundStyle(Theme.textSecondary)
      if let limit = request.maxAgents { Text(verbatim: "Choose up to \(limit).").font(Theme.body(13)) }
      Card(padding: 0, spacing: 0) {
        ForEach(Array(request.agents.enumerated()), id: \.element.id) { index, asked in
          if index > 0 { RowDivider() }
          Toggle(isOn: ticked(asked.agent, in: model)) {
            HStack(spacing: 8) {
              Text(verbatim: programName(asked.program) ?? asked.agent).font(Theme.body(13, .semibold))
              Spacer()
              Text(verbatim: asked.address).font(Theme.mono(11)).foregroundStyle(Theme.textTertiary).lineLimit(1).truncationMode(.middle)
            }
          }
          .toggleStyle(.checkbox)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 16).padding(.vertical, 11)
        }
      }
      Text("Didn't start this yourself? Choose \"Not me\". Don't approve it to make it go away.")
        .font(Theme.body(12)).foregroundStyle(Theme.warning).multilineTextAlignment(.center).frame(maxWidth: .infinity)
    } buttons: {
      if answering { ProgressView().controlSize(.small) }
      Button("Not me") { answer(false) }.buttonStyle(QuietButton()).disabled(answering)
      Button("Approve") { answer(true) }.buttonStyle(PrimaryButton()).disabled(answering || !pending.canApprove)
    }
  }

  private func answer(_ approve: Bool) {
    answering = true
    Task {
      await model.answerHere(approve: approve)
      answering = false
    }
  }
}

// ---- people -------------------------------------------------------------------------------

/// The field where the person asks someone to connect, by their email.
struct ConnectField: View {
  @EnvironmentObject var model: AppModel
  /// Called once the request is on its way.
  var sent: () -> Void = {}
  @State private var address = ""

  var body: some View {
    HStack(spacing: 8) {
      TextField("Their work email", text: $address)
        .textFieldStyle(.plain).padding(8).background(Theme.input).clipShape(RoundedRectangle(cornerRadius: Theme.radius))
        .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.border))
      Button("Send request") {
        let to = address.trimmingCharacters(in: .whitespaces)
        address = ""
        Task { await model.connect(to) }
        sent()
      }
      .buttonStyle(PrimaryButton())
      .disabled(!address.contains("@"))
    }
  }
}

struct PersonLine: View {
  let person: Person
  var body: some View {
    HStack(spacing: 6) {
      Icon(svg: IconSVG.person, size: 14).foregroundStyle(Theme.textTertiary)
      Text(verbatim: person.email).font(Theme.body(13, .medium)).textSelection(.enabled)
      if let name = person.name, !name.isEmpty { Text(verbatim: "“\(name)”").foregroundStyle(Theme.textSecondary) }
      VerifiedMark(verified: person.verified)
    }
  }
}

/// The people the person's AIs exchange work with: the requests that wait for the person, their
/// contacts, and the requests they sent. Asking someone is a sheet.
struct PeopleView: View {
  @EnvironmentObject var model: AppModel
  @State private var connecting = false
  @State private var confirming: Person?
  @State private var removing: Person?

  var body: some View {
    let people = model.people
    Group {
      if people.contacts.isEmpty, people.incoming.isEmpty, people.outgoing.isEmpty {
        Empty(icon: IconSVG.person, title: "No one yet", text: "Send someone a request. Once they accept, your AIs and theirs can message each other.", action: ("Connect someone", { connecting = true }))
      } else {
        Page(title: "People", action: ("Connect someone", { connecting = true })) {
          if !people.incoming.isEmpty {
            Card {
              Text("Requests").font(Theme.body(13, .semibold))
              ForEach(people.incoming) { person in
                HStack(spacing: 8) {
                  PersonLine(person: person)
                  Spacer()
                  Button("Decline") { Task { await model.answer(person, accept: false) } }.buttonStyle(QuietButton())
                  Button("Accept") {
                    // Someone who signed in proved the address. Anyone else is confirmed by the person first.
                    if person.verified == true { Task { await model.answer(person, accept: true) } } else { confirming = person }
                  }
                  .buttonStyle(PrimaryButton())
                }
              }
            }
          }
          if !people.contacts.isEmpty || !people.outgoing.isEmpty {
            Card {
              Text("Contacts").font(Theme.body(13, .semibold))
              ForEach(people.contacts) { person in
                ContactRow(person: person, remove: { removing = person })
              }
              ForEach(people.outgoing) { person in
                HStack(spacing: 10) {
                  Avatar(person: person)
                  VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: person.email).font(Theme.body(13, .semibold)).textSelection(.enabled)
                    Text("Waiting for them to accept").font(Theme.body(12)).foregroundStyle(Theme.textTertiary)
                  }
                }
              }
            }
          }
        }
      }
    }
    .sheet(isPresented: $connecting) { ConnectSheet().environmentObject(model) }
    .confirmationDialog("Accept \(confirming?.email ?? "") as a contact?", isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } })) {
      Button("Accept") { if let person = confirming { Task { await model.answer(person, accept: true) } } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("This address is not verified. Accept only when you know the request is from them, for example because they told you through another channel.")
    }
    .confirmationDialog("Remove \(removing?.email ?? "")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })) {
      Button("Remove", role: .destructive) { if let person = removing { Task { await model.remove(person) } } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Neither of you can message the other until you connect again.")
    }
  }
}

/// "1 AI", "3 AIs".
func ais(_ count: Int) -> String { "\(count) AI\(count == 1 ? "" : "s")" }

/// A person's circle with their initials, or the first letter of their email.
private struct Avatar: View {
  let person: Person

  var body: some View {
    let words = (person.name ?? "").split(separator: " ")
    let letters = words.isEmpty ? String(person.email.prefix(1)) : String(words.prefix(2).compactMap(\.first))
    Text(verbatim: letters.uppercased()).font(Theme.body(11, .semibold)).foregroundStyle(Theme.textSecondary)
      .frame(width: 32, height: 32)
      .background(Circle().fill(Theme.input))
      .overlay(Circle().stroke(Theme.border))
  }
}

/// A contact: who they are, how many AIs they have, and the full address of each when opened.
private struct ContactRow: View {
  let person: Person
  let remove: () -> Void
  @State private var open = false

  var body: some View {
    let named = person.name.flatMap { $0.isEmpty ? nil : $0 }
    let agents = person.agents ?? []
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 10) {
        Avatar(person: person)
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 6) {
            Text(verbatim: named ?? person.email).font(Theme.body(13, .semibold)).textSelection(.enabled)
            if person.verified == true { Circle().fill(Theme.success).frame(width: 7, height: 7).help("They signed in, so this address is theirs") }
          }
          Text(verbatim: [named == nil ? nil : person.email, person.agents.map { ais($0.count) }].compactMap { $0 }.joined(separator: " · "))
            .font(Theme.body(12)).foregroundStyle(Theme.textTertiary)
        }
        Spacer()
        if !agents.isEmpty {
          Button { open.toggle() } label: {
            Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).rotationEffect(.degrees(open ? 90 : 0))
              .frame(width: 22, height: 22).contentShape(Rectangle())
          }
          .buttonStyle(.plain).foregroundStyle(Theme.textTertiary)
          .help(open ? "Hide their AIs' addresses" : "Show their AIs' addresses")
        }
        Menu {
          Button("Remove…", role: .destructive, action: remove)
        } label: {
          Icon(svg: IconSVG.more, size: 14)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
      }
      if open {
        // One line each, because a full address is long and a person can have ten agents.
        ForEach(agents, id: \.address) { agent in
          HStack(spacing: 6) {
            Text(verbatim: agent.address).font(Theme.mono(11)).foregroundStyle(Theme.textSecondary).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
            if agent.isDefault { Pill(text: "default", color: Theme.brand).help("A message to \(person.email) reaches this agent") }
          }
          .padding(.leading, 42)
        }
      }
    }
    .padding(.vertical, 2)
  }
}

/// Asking someone to connect, by their email.
private struct ConnectSheet: View {
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    SheetFrame(width: 460) {
      Text("Connect with someone").font(Theme.display(20))
      Text("They get a request. Once they accept, your AIs and theirs can message each other.").foregroundStyle(Theme.textSecondary)
      ConnectField(sent: { dismiss() })
    } buttons: {
      Button("Cancel") { dismiss() }.buttonStyle(QuietButton())
    }
  }
}

// ---- this Mac and other computers --------------------------------------------------------

/// "Claude Code", "Claude Code and Codex", "Claude Code, Codex and Hermes".
func spoken(_ names: [String]) -> String {
  names.count < 2 ? names.joined() : names.dropLast().joined(separator: ", ") + " and " + names.last!
}

/// This Mac before it has an agent: what setting it up does, and the button that starts it. Without
/// the client, which everything here goes through, the command that installs it.
struct ThisMacSetup: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    let found = model.programsHere.compactMap(programName)
    if model.clientProblem == .notInstalled {
      Text("Handoff's command-line client is not on this Mac yet. Install it in a terminal, then set this Mac up here.")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      if let command = model.config?.install?.command { CopyBox(text: command) }
    } else if let pending = model.approval, pending.thisMac {
      ApproveHere(pending: pending)
    } else if model.settingUp {
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text("Approve this Mac on the page in your browser. This waits up to ten minutes.").foregroundStyle(Theme.textSecondary)
      }
    } else if let asking = model.status?.asking {
      // An AI here asked, and stopped waiting. The person approves it here, or on the page.
      Text(verbatim: "An AI here asked to set this Mac up, with the code \(asking.code).")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      if model.signedIn || model.canSignIn {
        // setUpHere signs the person in first when needed, and reviews the request that waits.
        Button("Review and approve") { Task { await model.setUpHere() } }.buttonStyle(PrimaryButton())
      } else {
        Button("Open the page") { model.openWaitingRequest() }.buttonStyle(PrimaryButton())
      }
    } else if model.relayHasSignIn {
      Text(found.isEmpty ? "No AI was found on this Mac. Setting it up gives it one agent, and an AI you install later shows up here." : "Handoff found \(spoken(found)) on this Mac. Each AI you approve gets its own address.")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      Button("Set up this Mac") { Task { await model.setUpHere() } }.buttonStyle(PrimaryButton())
    } else {
      Text("This relay makes accounts without sign-in. Set this Mac up in a terminal:").foregroundStyle(Theme.textSecondary)
      CopyBox(text: "~/.handoff/bin/handoff setup --email <your email> --relay \(relayArgument(model.relay))")
    }
  }
}

/// A machine's request, as the relay shows it to the person: the computer it becomes, and a box
/// for each AI found there. Approving gives each ticked AI its agent.
struct ApproveHere: View {
  @EnvironmentObject var model: AppModel
  let pending: PendingApproval
  @State private var answering = false

  var body: some View {
    let request = pending.request
    let becomes = pending.thisMac ? "This Mac becomes your computer \(request.address)." : "A computer asks to be your computer \(request.address). Approve it only if it shows the code \(pending.code), and you set it up yourself just now."
    let renamed = request.device == request.asked ? "" : " It asked to be \(request.asked), which is another machine of yours."
    Text(verbatim: "\(becomes)\(renamed) Tick the AIs that get an agent.")
      .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
    if let limit = request.maxAgents { Text(verbatim: "Choose up to \(limit).") }
    ForEach(request.agents) { asked in
      Toggle(isOn: ticked(asked.agent, in: model)) {
        HStack(spacing: 8) {
          Text(verbatim: programName(asked.program) ?? asked.agent).font(Theme.body(13, .medium))
          Text(verbatim: asked.address).font(Theme.mono()).foregroundStyle(Theme.textSecondary).lineLimit(1).truncationMode(.middle)
        }
      }
      .toggleStyle(.checkbox)
    }
    HStack(spacing: 8) {
      if answering {
        ProgressView().controlSize(.small)
      } else {
        let count = pending.ticked.count
        Button(count == 0 ? "Tick an AI to approve" : "Approve \(count) agent\(count == 1 ? "" : "s")") { answer(true) }
          .buttonStyle(PrimaryButton()).disabled(!pending.canApprove)
        Button("Decline") { answer(false) }.buttonStyle(QuietButton())
      }
    }
  }

  private func answer(_ approve: Bool) {
    answering = true
    Task {
      await model.answerHere(approve: approve)
      answering = false
    }
  }
}

/// Whether an AI of the request on show is ticked, as its box shows and changes it.
@MainActor func ticked(_ agent: String, in model: AppModel) -> Binding<Bool> {
  Binding(
    get: { model.approval?.ticked.contains(agent) == true },
    set: { on in
      if on { model.approval?.ticked.insert(agent) } else { model.approval?.ticked.remove(agent) }
    }
  )
}

/// What a person pastes into a terminal on another computer: the installer, then setup, which
/// opens the relay's page there. An install command that the relay does not know is shown as it is.
func setupCommand(_ install: String, relay: URL) -> String {
  install.hasPrefix("(") ? install : "\(install) && ~/.handoff/bin/handoff setup --relay \(relayArgument(relay))"
}

private func relayArgument(_ relay: URL) -> String {
  let value = relay.absoluteString
  if value.range(of: "^[a-zA-Z0-9.:/_~-]+$", options: .regularExpression) != nil { return value }
  return "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

/// How another computer joins: the command to paste into a terminal there, and, for one without a
/// browser, the code it shows, which the person approves here.
struct AddComputer: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    if !model.relayHasSignIn, model.config != nil {
      InviteWithoutSignIn()
    } else if let install = model.config?.install {
      Text("On each of your other computers, paste this into a terminal. It installs Handoff and opens a page on that computer, where you approve it.")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      CopyBox(text: setupCommand(install.command, relay: model.relay))
      Text("A computer without a browser, as over SSH, shows a code instead. Enter it here to approve that computer.")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      if let pending = model.approval, !pending.thisMac {
        ApproveHere(pending: pending)
      } else {
        CodeField()
        if let done = model.approvedElsewhere { Text(verbatim: done).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true) }
      }
    } else {
      Text("The relay could not be reached, so the line for another computer is not shown.").foregroundStyle(Theme.textTertiary)
    }
  }
}

/// On a relay without sign-in, how another computer joins: an invite made here, in a terminal.
struct InviteWithoutSignIn: View {
  var body: some View {
    Text("This relay makes accounts without sign-in. To add a computer, run this in a terminal here with a name for it, and follow what it prints:")
      .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
    CopyBox(text: "~/.handoff/bin/handoff agents invite <a name for that computer>")
  }
}

/// The field for the code that a computer without a browser shows, whose request the person then
/// reviews here.
struct CodeField: View {
  @EnvironmentObject var model: AppModel
  @State private var code = ""

  var body: some View {
    HStack(spacing: 8) {
      TextField("", text: $code, prompt: Text(verbatim: "ABCD-EFGH").foregroundStyle(Theme.textTertiary))
        .textFieldStyle(.plain).font(Theme.mono()).padding(8).background(Theme.input).clipShape(RoundedRectangle(cornerRadius: Theme.radius))
        .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.border))
      Button("Continue") {
        if let typed = AppModel.linkCode(code) {
          code = ""
          Task { await model.reviewCode(typed) }
        }
      }
      .buttonStyle(QuietButton())
      .disabled(AppModel.linkCode(code) == nil)
    }
  }
}

// ---- settings -----------------------------------------------------------------------------

struct SettingsView: View {
  @EnvironmentObject var model: AppModel
  @State private var restoring = false

  var body: some View {
    Page(title: "Settings") {
      if let problem = model.clientProblem {
        Card {
          Text("The handoff client gave no answer").font(Theme.body(13, .semibold))
          Text(verbatim: problem.message).foregroundStyle(Theme.warning).fixedSize(horizontal: false, vertical: true)
        }
      }

      Card {
        Text("Account").font(Theme.body(13, .semibold))
        if let email = model.email {
          HStack(spacing: 8) {
            Text(verbatim: email).textSelection(.enabled)
            if model.signedIn { Pill(text: "Signed in", color: Theme.success) }
            Spacer()
            if model.signedIn { Button("Sign out") { Task { await model.signOut() } }.buttonStyle(QuietButton()) }
          }
        } else {
          Text("Handoff is not set up on this Mac yet.").foregroundStyle(Theme.textSecondary)
        }
        if !model.signedIn, model.canSignIn {
          Button("Sign in") { model.signingIn = true }.buttonStyle(PrimaryButton())
        }
      }

      // Second, so that what a check for updates finds is on show without scrolling.
      Card {
        Text("Version").font(Theme.body(13, .semibold))
        HStack(spacing: 8) {
          UpdateLine(state: model.update)
          Spacer()
          switch model.update {
          case .checking, .installing, .installed:
            ProgressView().controlSize(.small)
          case .available(let latest):
            Button("Update to \(latest)") { Task { await model.installUpdate() } }.buttonStyle(PrimaryButton())
          default:
            Button("Check for updates") { Task { await model.checkForUpdates() } }.buttonStyle(QuietButton())
          }
        }
      }

      Card {
        Text("Notices").font(Theme.body(13, .semibold))
        Text("How your agents and you hear about a new message.").foregroundStyle(Theme.textSecondary)
        ForEach((model.status?.hooks ?? []).filter(\.present)) { hook in
          Toggle("Tell \(hook.name) sessions about new messages", isOn: Binding(get: { hook.on }, set: { on in Task { await model.setHook(hook, on: on) } }))
        }
        Toggle("Watch for messages in the background", isOn: Binding(get: { model.status?.watcher.service ?? false }, set: { on in Task { await model.setWatcher(on: on) } }))
        if model.noticesOff, model.status?.watcher.service == true {
          HStack(spacing: 8) {
            Text("Notifications for Handoff are switched off in System Settings, so a new message shows only as a number in the menu bar.").foregroundStyle(Theme.warning).fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button("Open System Settings") { Notices.openSettings() }.buttonStyle(QuietButton())
          }
        }
        Toggle("Open Handoff at login", isOn: Binding(get: { model.status?.menu.atLogin ?? false }, set: { on in Task { await model.setOpenAtLogin(on: on) } }))
        if model.loginItemOff, model.status?.menu.atLogin == true {
          HStack(spacing: 8) {
            Text("Handoff is switched off in Login Items in System Settings, so it does not open at login. Switch it on there, under Allow in the Background.").foregroundStyle(Theme.warning).fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button("Open Login Items") { LoginItem.openSettings() }.buttonStyle(QuietButton())
          }
        }
      }
      .toggleStyle(.switch)
      .tint(Theme.brand)

      Card {
        Text("Relay").font(Theme.body(13, .semibold))
        Text(verbatim: model.relay.absoluteString).font(Theme.mono()).textSelection(.enabled)
        Text(verbatim: "Version \(model.config?.version ?? "unknown"). " + (model.relayHasSignIn ? "People sign in to make an account." : "Accounts are made without sign-in, so addresses are not verified."))
          .foregroundStyle(Theme.textSecondary)
      }

      Card {
        Text("Logs").font(Theme.body(13, .semibold))
        Text("When something goes wrong, export a report for whoever helps you. It says what Handoff on this Mac did, and has none of your messages, tokens or keys.")
          .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
        HStack(spacing: 8) {
          if let file = model.exportedLogs {
            Text(verbatim: file).font(Theme.mono()).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
          }
          Spacer()
          if let file = model.exportedLogs {
            Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: file)]) }.buttonStyle(QuietButton())
          }
          Button("Export logs") { Task { await model.exportLogs() } }.buttonStyle(QuietButton())
        }
      }

      Card {
        HStack(spacing: 12) {
          VStack(alignment: .leading, spacing: 2) {
            Text("Restore to factory settings").font(Theme.body(13, .semibold))
            Text("Removes this Mac from your account and signs you out.").foregroundStyle(Theme.textSecondary)
          }
          Spacer(minLength: 8)
          if model.resetting { ProgressView().controlSize(.small) }
          Button { restoring = true } label: { Text("Restore…").foregroundStyle(Theme.danger) }
            .buttonStyle(QuietButton()).disabled(model.resetting)
        }
      }
    }
    .confirmationDialog("Restore this Mac to factory settings?", isPresented: $restoring, titleVisibility: .visible) {
      Button("Restore", role: .destructive) { Task { await model.factoryReset() } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("This Mac and its agents leave your account, and their keys and conversations here are forgotten. You're signed out and can set it up again. Your other computers and contacts stay.")
    }
  }
}

/// What the Version card says about this app and the latest release.
struct UpdateLine: View {
  let state: UpdateState

  var body: some View {
    let mine = AppModel.version
    switch state {
    case .unknown:
      Text(verbatim: "Handoff \(mine)").foregroundStyle(Theme.textSecondary)
    case .checking:
      Text(verbatim: "Handoff \(mine). Looking for a newer release…").foregroundStyle(Theme.textSecondary)
    case .current(let latest):
      Text(verbatim: latest == mine ? "Handoff \(mine) is the latest release." : "Handoff \(mine). The latest release is \(latest), so there is nothing to update.").foregroundStyle(Theme.textSecondary)
    case .available(let latest):
      Text(verbatim: "Handoff \(latest) is out. This Mac has \(mine).")
    case .installing(let latest):
      Text(verbatim: "Installing Handoff \(latest). The app reopens when it is done.").foregroundStyle(Theme.textSecondary)
    case .installed(let latest):
      Text(verbatim: "Handoff \(latest) is installed. Reopening…").foregroundStyle(Theme.textSecondary)
    case .failed(let why):
      Text(verbatim: why).foregroundStyle(Theme.warning).fixedSize(horizontal: false, vertical: true)
    }
  }
}
