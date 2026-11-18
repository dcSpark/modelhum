// The window: a sidebar and four sections. Conversations is the person's own view of what the
// agents on this Mac exchange. Connections has the person's computers and the AIs on each, which
// it adds, renames and removes. People has those they exchange it with. Settings changes this Mac.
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
              case .connections: ConnectionsView()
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
      Text(verbatim: "\(number)").font(Theme.body(12, .semibold))
        .foregroundStyle(state == .current ? Theme.brandText : Theme.textSecondary)
        .frame(width: 24, height: 24)
        .background(Circle().fill(state == .current ? Theme.brand : Color.clear))
        .overlay(Circle().stroke(state == .current ? Theme.brand : Theme.border))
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
    let here = (model.status?.agents ?? []).filter(\.here).map { programName($0.program) ?? $0.name }
    return here.isEmpty ? "This Mac is your computer \(computer)." : "This Mac is your computer \(computer), with agents for \(spoken(here))."
  }

  private func line(_ text: String) -> some View {
    Text(verbatim: text).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
  }
}

// ---- shared pieces ------------------------------------------------------------------------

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
private let onlyThisMac = "These are the conversations of the agents on this Mac. What your agents on other devices send and receive is shown on those devices."

struct ConversationsView: View {
  @EnvironmentObject var model: AppModel

  var body: some View {
    if let problem = model.clientProblem {
      Empty(icon: IconSVG.warning, title: "The handoff client gave no answer", text: problem.message)
    } else if !model.hasAgentHere {
      Empty(icon: IconSVG.conversations, title: "No agent on this Mac yet", text: "Conversations are those of the agents on this Mac, which only this Mac can decrypt. They appear once an AI here has its agent, which you add in Connections.", action: ("Open Connections", { model.section = .connections }))
    } else if model.conversations.isEmpty, let problem = model.conversationsProblem {
      Empty(icon: IconSVG.warning, title: "The conversations could not be read", text: problem)
    } else if model.conversations.isEmpty {
      Empty(icon: IconSVG.conversations, title: "No conversations yet", text: "When an agent on this Mac sends or receives a message, it appears here. What your agents on other devices send and receive is shown on those devices.")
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
            }
          }
          .padding(8)
        }
        .frame(width: 300)
        .background(Theme.background)
        Rectangle().fill(Theme.divider).frame(width: 1)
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

/// Who a conversation is with: the other person, or between which of the person's own agents.
func counterpart(_ message: Message) -> String {
  if message.from.email == message.to.email { return "\(message.from.agentOnDevice) and \(message.to.agentOnDevice)" }
  let other = message.incoming ? message.from : message.to
  return other.name.flatMap { $0.isEmpty ? nil : $0 } ?? other.email
}

struct ConversationRow: View {
  let conversation: Conversation
  let selected: Bool

  var body: some View {
    let last = conversation.last
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 6) {
        Text(verbatim: counterpart(last)).font(Theme.body(13, .semibold)).lineLimit(1)
        Spacer()
        if conversation.unread > 0 { Circle().fill(Theme.brand).frame(width: 7, height: 7).help("\(conversation.unread) not read by your agents on this Mac yet") }
        Text(verbatim: clock.string(from: last.date)).font(Theme.body(10)).foregroundStyle(Theme.textTertiary)
      }
      switch last.content {
      case .held:
        Text("Held and not shown").font(Theme.body(12)).foregroundStyle(Theme.warning)
      case .open(let title, let text):
        Text(verbatim: title.isEmpty ? text : title).font(Theme.body(12)).foregroundStyle(Theme.textSecondary).lineLimit(2)
      }
      HStack(spacing: 6) {
        Pill(text: last.kind)
        Text("\(conversation.messages) message\(conversation.messages == 1 ? "" : "s")").font(Theme.body(10)).foregroundStyle(Theme.textTertiary)
      }
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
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

  var body: some View {
    // A message between the person's own agents is theirs on both sides.
    let mine = !message.incoming || message.from.email == message.to.email
    Card(padding: 14) {
      HStack(spacing: 8) {
        Circle().fill(mine ? Theme.brand.opacity(0.18) : Theme.accent.opacity(0.18)).frame(width: 26, height: 26)
          .overlay(Icon(svg: IconSVG.agent, size: 14).foregroundStyle(mine ? Theme.brand : Theme.accent))
        VStack(alignment: .leading, spacing: 1) {
          HStack(spacing: 6) {
            Text(verbatim: message.from.address).font(Theme.body(12, .semibold)).textSelection(.enabled)
            if !mine { VerifiedMark(verified: message.from.verified) }
          }
          Text(verbatim: "to \(message.to.address)").font(Theme.body(11)).foregroundStyle(Theme.textTertiary)
        }
        Spacer()
        Pill(text: message.kind)
        Pill(text: progress.text, color: progress.color)
        Text(verbatim: clock.string(from: message.date)).font(Theme.body(10)).foregroundStyle(Theme.textTertiary)
      }
      switch message.content {
      case .held(let why):
        // The reason is the client's own words, and holds nothing that a sender wrote.
        Text(verbatim: "Held and not shown, because \(why).").font(Theme.body(13)).foregroundStyle(Theme.warning).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      case .open(let title, let text):
        if !title.isEmpty { Text(verbatim: title).font(Theme.body(13, .semibold)).textSelection(.enabled) }
        Text(verbatim: text).font(Theme.body(13)).foregroundStyle(Theme.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      }
      if !message.encrypted {
        Text("Sent before Handoff encrypted messages, so the relay could read it.").font(Theme.body(11)).foregroundStyle(Theme.textTertiary)
      }
    }
  }
}

// ---- connections --------------------------------------------------------------------------

struct ConnectionsView: View {
  var body: some View {
    Page(title: "Connections", subtitle: "Your computers and the AIs on them.") {
      ComputersCard()
      AddComputerCard()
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
        Empty(icon: IconSVG.person, title: "No one yet", text: "Send someone a request, and you can message each other once they accept.", action: ("Connect someone", { connecting = true }))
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
      Text("They get a request. You can message each other once they accept.").foregroundStyle(Theme.textSecondary)
      ConnectField(sent: { dismiss() })
    } buttons: {
      Button("Cancel") { dismiss() }.buttonStyle(QuietButton())
    }
  }
}

// ---- your computers and AIs --------------------------------------------------------------

/// "Claude Code", "Claude Code and Codex", "Claude Code, Codex and Hermes".
func spoken(_ names: [String]) -> String {
  names.count < 2 ? names.joined() : names.dropLast().joined(separator: ", ") + " and " + names.last!
}

/// The person's computers with the AIs on each. On this Mac the person adds an AI that has no
/// agent yet, or sets the Mac up. On any computer they rename, choose the defaults, and remove.
struct ComputersCard: View {
  /// A change to an agent or a device that the person is asked about before it is made.
  private enum Change: Equatable {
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

  @EnvironmentObject var model: AppModel
  @State private var change: Change?
  @State private var renamed = ""

  /// Asks the person about a change. A rename starts with the name as it is.
  private func ask(_ wanted: Change) {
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

  var body: some View {
    Card {
      Text("Your computers and AIs").font(Theme.body(13, .semibold))
      Text(verbatim: "Each AI is an agent with its own address: your email, the computer, and its name. \(model.email ?? "Your email") alone reaches your default agent, and with a computer's name after it, that computer's default agent.")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      if model.status?.setUp != true {
        if model.clientProblem != .notInstalled {
          HStack(spacing: 8) {
            Text(verbatim: model.status?.device ?? "This Mac").font(Theme.body(12, .semibold)).foregroundStyle(Theme.textSecondary)
            Pill(text: "this Mac, not set up", color: Theme.warning)
            Spacer()
          }
          .padding(.top, 6)
        }
        ThisMacSetup()
      }
      ForEach(model.devices) { device in
        DeviceHeader(device: device, change: model.hasAgentHere ? ask : nil)
        ForEach(device.agents) { agent in
          AgentLine(agent: agent, onThisMac: device.thisMac, change: ask)
        }
        if device.thisMac {
          ForEach(model.unconnectedHere, id: \.self) { program in
            NotConnectedLine(program: program)
          }
        }
      }
      if !model.hasAgentHere, !model.agentRows.isEmpty {
        // The client makes these changes as one of this Mac's agents, and there is none yet.
        Text("Once this Mac is set up, you can rename your AIs here and choose the defaults.").foregroundStyle(Theme.textTertiary)
      }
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

  /// A device's name above its agents, with what can be done to the device.
  private struct DeviceHeader: View {
    let device: DeviceGroup
    /// Nil while this Mac has no agent for the client to make a change as.
    let change: ((Change) -> Void)?

    var body: some View {
      HStack(spacing: 8) {
        Text(verbatim: device.name).font(Theme.body(12, .semibold)).foregroundStyle(Theme.textSecondary).textSelection(.enabled)
        if device.thisMac { Pill(text: "this Mac", color: Theme.success) }
        Spacer()
        if let change {
          Menu {
            Button("Rename…") { change(.renameDevice(device.name)) }
            // The client does not remove the device it is on. Another machine does that.
            if !device.thisMac { Button("Remove…", role: .destructive) { change(.removeDevice(device.name)) } }
          } label: {
            Icon(svg: IconSVG.more, size: 14)
          }
          .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        }
      }
      .padding(.top, 6)
    }
  }

  /// One agent: its full address, what reaches it, and what can be done to it.
  private struct AgentLine: View {
    @EnvironmentObject var model: AppModel
    let agent: AgentRow
    let onThisMac: Bool
    let change: (Change) -> Void

    var body: some View {
      HStack(spacing: 8) {
        Icon(svg: IconSVG.agent, size: 15).foregroundStyle(Theme.accent)
        Text(verbatim: agent.address).font(Theme.body(13, .medium)).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
        if let program = programName(agent.program) { Pill(text: program) }
        if agent.isDefault == true { Pill(text: "default", color: Theme.brand).help("A message to \(model.email ?? "your email") reaches this agent") }
        if agent.deviceDefault == true { Pill(text: "default on \(agent.device)").help("A message to \(model.email ?? "your email")/\(agent.device) reaches this agent") }
        if onThisMac, !agent.here { Pill(text: "no key on this Mac", color: Theme.warning) }
        if let unread = agent.unread, unread > 0 { Pill(text: "\(unread) unread", color: Theme.brand) }
        Spacer()
        // The client makes these changes as an agent of this Mac. Without one, a signed-in
        // person can still remove an agent.
        if model.hasAgentHere || model.signedIn {
          Menu {
            if model.hasAgentHere {
              if agent.isDefault == false { Button("Make it the default agent") { Task { await model.makeDefault(agent, of: .identity) } } }
              if agent.deviceDefault == false { Button("Make it the default on \(agent.device)") { Task { await model.makeDefault(agent, of: .device) } } }
              Button("Rename…") { change(.renameAgent(agent)) }
            }
            Button("Remove…", role: .destructive) { change(.removeAgent(agent)) }
          } label: {
            Icon(svg: IconSVG.more, size: 14)
          }
          .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        }
      }
      .padding(.vertical, 2)
    }
  }

  /// An AI on this Mac that has no agent yet, with the button that gives it one.
  private struct NotConnectedLine: View {
    @EnvironmentObject var model: AppModel
    let program: String
    @State private var adding = false

    var body: some View {
      HStack(spacing: 8) {
        Icon(svg: IconSVG.agent, size: 15).foregroundStyle(Theme.textTertiary)
        Text(verbatim: programName(program) ?? program).font(Theme.body(13, .medium)).foregroundStyle(Theme.textSecondary)
        Pill(text: "no agent yet")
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
      .padding(.vertical, 2)
    }
  }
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
      CopyBox(text: "~/.handoff/bin/handoff setup --email <your email>")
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
    ForEach(request.agents) { asked in
      Toggle(isOn: Binding(
        get: { pending.ticked.contains(asked.agent) },
        set: { on in
          guard var changed = model.approval else { return }
          if on { changed.ticked.insert(asked.agent) } else { changed.ticked.remove(asked.agent) }
          model.approval = changed
        }
      )) {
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
          .buttonStyle(PrimaryButton()).disabled(count == 0)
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

/// What a person pastes into a terminal on another computer: the installer, then setup, which
/// opens the relay's page there. An install command that the relay does not know is shown as it is.
func setupCommand(_ install: String) -> String {
  install.hasPrefix("(") ? install : "\(install) && ~/.handoff/bin/handoff setup"
}

struct AddComputerCard: View {
  var body: some View {
    Card {
      Text("Add a computer").font(Theme.body(13, .semibold))
      AddComputer()
    }
  }
}

/// How another computer joins: the command to paste into a terminal there, and, for one without a
/// browser, the code it shows, which the person approves here.
struct AddComputer: View {
  @EnvironmentObject var model: AppModel
  @State private var code = ""

  var body: some View {
    if !model.relayHasSignIn, model.config != nil {
      Text("This relay makes accounts without sign-in. To add a computer, run this in a terminal here with a name for it, and follow what it prints:")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      CopyBox(text: "~/.handoff/bin/handoff agents invite <a name for that computer>")
    } else if let install = model.config?.install {
      Text("On each of your other computers, paste this into a terminal. It installs Handoff and opens a page on that computer, where you approve it.")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      CopyBox(text: setupCommand(install.command))
      Text("A computer without a browser, as over SSH, shows a code instead. Enter it here to approve that computer.")
        .foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
      if let pending = model.approval, !pending.thisMac {
        ApproveHere(pending: pending)
      } else {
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
        if let done = model.approvedElsewhere { Text(verbatim: done).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true) }
      }
    } else {
      Text("The relay could not be reached, so the line for another computer is not shown.").foregroundStyle(Theme.textTertiary)
    }
  }
}

// ---- settings -----------------------------------------------------------------------------

struct SettingsView: View {
  @EnvironmentObject var model: AppModel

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
      }
      .toggleStyle(.switch)
      .tint(Theme.brand)

      Card {
        Text("Relay").font(Theme.body(13, .semibold))
        Text(verbatim: model.relay.absoluteString).font(Theme.mono()).textSelection(.enabled)
        Text(verbatim: "Version \(model.config?.version ?? "unknown"). " + (model.relayHasSignIn ? "People sign in to make an account." : "Accounts are made without sign-in, so addresses are not verified."))
          .foregroundStyle(Theme.textSecondary)
      }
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
