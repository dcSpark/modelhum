// The window: a sidebar and four sections. Conversations and Connections are the person's own
// view of what their agents exchange. Settings and Install change this Mac.
//
// Everything a sender wrote is drawn as plain text. Nothing in a message is a link, a command,
// or markup to this app.

import ClerkKit
import ClerkKitUI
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
          case .settings: SettingsView()
          case .install: InstallView()
          }
        }
      }
      // The window has no title bar of its own, so the content starts below where one would be.
      .padding(.top, 28)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Theme.background.ignoresSafeArea())
    }
    .background(Theme.background.ignoresSafeArea())
    .frame(minWidth: 940, minHeight: 620)
    // The design system is dark first, and so is the app.
    .preferredColorScheme(.dark)
    .foregroundStyle(Theme.text)
    .font(Theme.body())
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
  @State private var signingIn = false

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
    .sheet(isPresented: $signingIn) { AuthView().frame(minWidth: 420, minHeight: 560) }
  }

  private func badge(_ section: Section) -> Int? {
    switch section {
    case .conversations: model.unread
    case .connections: model.waiting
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
      } else if model.relayHasSignIn {
        Button("Sign in") { signingIn = true }.buttonStyle(PrimaryButton())
      } else if model.loaded {
        Text("This relay has no sign-in").font(Theme.body(11)).foregroundStyle(Theme.textTertiary)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

// ---- shared pieces ------------------------------------------------------------------------

struct Page<Content: View>: View {
  let title: String
  var subtitle: String?
  @ViewBuilder var content: Content

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        VStack(alignment: .leading, spacing: 3) {
          Text(title).font(Theme.display(22))
          if let subtitle { Text(subtitle).foregroundStyle(Theme.textSecondary) }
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

struct ConversationsView: View {
  @EnvironmentObject var model: AppModel
  @State private var signingIn = false

  var body: some View {
    if !model.relayHasSignIn {
      Empty(icon: IconSVG.lock, title: "Conversations need sign-in", text: "This relay has no sign-in, so it cannot show a person their messages. Your agents still read them, one at a time.")
    } else if !model.signedIn {
      Empty(icon: IconSVG.conversations, title: "Sign in to see your conversations", text: "What your agents send and receive is shown here once the relay knows it is you.", action: ("Sign in", { signingIn = true }))
        .sheet(isPresented: $signingIn) { AuthView().frame(minWidth: 420, minHeight: 560) }
    } else if model.threads.isEmpty {
      Empty(icon: IconSVG.conversations, title: "No conversations yet", text: "When one of your agents sends or receives a message, it appears here.")
    } else {
      HStack(spacing: 0) {
        ScrollView {
          LazyVStack(spacing: 2) {
            ForEach(model.threads) { thread in
              ThreadRow(thread: thread, me: model.email ?? "", selected: thread.id == model.selectedThread)
                .onTapGesture {
                  model.selectedThread = thread.id
                  Task { await model.loadThread() }
                }
            }
          }
          .padding(8)
        }
        .frame(width: 300)
        .background(Theme.background)
        Rectangle().fill(Theme.divider).frame(width: 1)
        ScrollView {
          VStack(alignment: .leading, spacing: 12) {
            ForEach(model.messages) { MessageCard(message: $0, me: model.email ?? "") }
          }
          .padding(20)
          .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
    }
  }
}

/// Who a conversation is with: the other person, or between which of the person's own agents.
func counterpart(_ message: Message, me: String) -> String {
  if message.from.email == message.to.email { return "\(message.from.agent ?? "you") and \(message.to.agent ?? "all your agents")" }
  let other = message.from.email == me ? message.to : message.from
  return other.name.flatMap { $0.isEmpty ? nil : $0 } ?? other.email
}

struct ThreadRow: View {
  let thread: ThreadSummary
  let me: String
  let selected: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 6) {
        Text(verbatim: counterpart(thread.last, me: me)).font(Theme.body(13, .semibold)).lineLimit(1)
        Spacer()
        if thread.unread > 0 { Circle().fill(Theme.brand).frame(width: 7, height: 7).help("\(thread.unread) not read by your agents yet") }
        Text(verbatim: clock.string(from: thread.last.date)).font(Theme.body(10)).foregroundStyle(Theme.textTertiary)
      }
      Text(verbatim: (thread.last.title?.isEmpty == false ? thread.last.title : thread.last.preview) ?? "")
        .font(Theme.body(12)).foregroundStyle(Theme.textSecondary).lineLimit(2)
      HStack(spacing: 6) {
        Pill(text: thread.last.kind)
        Text("\(thread.messages) message\(thread.messages == 1 ? "" : "s")").font(Theme.body(10)).foregroundStyle(Theme.textTertiary)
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
  let me: String

  var body: some View {
    let mine = message.from.email == me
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
        Pill(text: message.state == "read" ? "read" : message.state == "delivered" ? "delivered" : "waiting", color: message.state == "read" ? Theme.success : Theme.textTertiary)
        Text(verbatim: clock.string(from: message.date)).font(Theme.body(10)).foregroundStyle(Theme.textTertiary)
      }
      if let title = message.title, !title.isEmpty { Text(verbatim: title).font(Theme.body(13, .semibold)).textSelection(.enabled) }
      Text(verbatim: message.body ?? "").font(Theme.body(13)).foregroundStyle(Theme.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
    }
  }
}

// ---- connections --------------------------------------------------------------------------

struct ConnectionsView: View {
  @EnvironmentObject var model: AppModel
  @State private var address = ""
  @State private var confirming: Person?
  @State private var removing: Person?

  var body: some View {
    Page(title: "Connections", subtitle: "Messages flow only between people who both agreed.") {
      Card {
        Text(model.people.incoming.isEmpty ? "No requests are waiting" : "Requests waiting for you").font(Theme.body(13, .semibold))
        ForEach(model.people.incoming) { person in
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

      Card {
        Text("Contacts").font(Theme.body(13, .semibold))
        if model.people.contacts.isEmpty { Text("Nobody yet.").foregroundStyle(Theme.textTertiary) }
        ForEach(model.people.contacts) { person in
          HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
              PersonLine(person: person)
              if let agents = person.agents, !agents.isEmpty {
                HStack(spacing: 4) { ForEach(agents, id: \.self) { Pill(text: "\(person.email)/\($0)") } }
              }
            }
            Spacer()
            Button("Remove") { removing = person }.buttonStyle(QuietButton())
          }
          .padding(.vertical, 2)
        }
        ForEach(model.people.outgoing) { person in
          Text(verbatim: "Waiting for \(person.email) to accept").font(Theme.body(12)).foregroundStyle(Theme.textTertiary)
        }
      }

      Card {
        Text("Connect with someone").font(Theme.body(13, .semibold))
        Text("They get a request, and you can message each other once they accept it.").foregroundStyle(Theme.textSecondary)
        HStack(spacing: 8) {
          TextField("Their work email", text: $address)
            .textFieldStyle(.plain).padding(8).background(Theme.input).clipShape(RoundedRectangle(cornerRadius: Theme.radius))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.border))
          Button("Send request") {
            let to = address.trimmingCharacters(in: .whitespaces)
            address = ""
            Task { await model.connect(to) }
          }
          .buttonStyle(PrimaryButton())
          .disabled(!address.contains("@"))
        }
      }
    }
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

// ---- settings -----------------------------------------------------------------------------

struct SettingsView: View {
  @EnvironmentObject var model: AppModel
  @State private var newAgent = ""
  @State private var renaming: ClientStatus.Agent?
  @State private var renamed = ""
  @State private var removing: ClientStatus.Agent?
  @State private var signingIn = false

  var body: some View {
    Page(title: "Settings") {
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
        if !model.signedIn, model.relayHasSignIn {
          Button("Sign in") { signingIn = true }.buttonStyle(PrimaryButton())
        }
      }
      .sheet(isPresented: $signingIn) { AuthView().frame(minWidth: 420, minHeight: 560) }

      Card {
        Text("Agents").font(Theme.body(13, .semibold))
        Text("Each of your AIs has its own name under your email. A message to the email alone reaches all of them.").foregroundStyle(Theme.textSecondary)
        ForEach(model.status?.agents ?? []) { agent in
          HStack(spacing: 8) {
            Icon(svg: IconSVG.agent, size: 15).foregroundStyle(Theme.accent)
            Text(verbatim: "\(model.email ?? "")/\(agent.name)").font(Theme.body(13, .medium)).textSelection(.enabled)
            if let program = programName(agent.program) { Pill(text: program) }
            if !agent.here { Pill(text: "on another machine") }
            if let unread = agent.unread, unread > 0 { Pill(text: "\(unread) unread", color: Theme.brand) }
            Spacer()
            Menu {
              Button("Rename…") {
                renamed = agent.name
                renaming = agent
              }
              Button("Remove…", role: .destructive) { removing = agent }
            } label: {
              Icon(svg: IconSVG.more, size: 14)
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
          }
          .padding(.vertical, 2)
        }
        let missing = programs.filter { program in !(model.status?.agents ?? []).contains { $0.here && ($0.program == program.id || $0.name == program.id) } }
        if model.email != nil {
          HStack(spacing: 6) {
            Text("Add an agent for").foregroundStyle(Theme.textSecondary)
            ForEach(missing.prefix(6), id: \.id) { program in
              Button(program.name) { Task { await model.addAgent(named: program.id, for: program.id) } }.buttonStyle(QuietButton())
            }
          }
          HStack(spacing: 8) {
            TextField("Or another name, such as laptop", text: $newAgent)
              .textFieldStyle(.plain).padding(8).background(Theme.input).clipShape(RoundedRectangle(cornerRadius: Theme.radius))
              .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.border))
            Button("Add") {
              let name = newAgent.trimmingCharacters(in: .whitespaces).lowercased()
              newAgent = ""
              Task { await model.addAgent(named: name, for: nil) }
            }
            .buttonStyle(QuietButton())
            .disabled(newAgent.trimmingCharacters(in: .whitespaces).isEmpty)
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
        Toggle("Open Handoff at login", isOn: Binding(get: { model.status?.menu.atLogin ?? false }, set: { on in Task { await model.setOpenAtLogin(on: on) } }))
      }
      .toggleStyle(.switch)
      .tint(Theme.brand)

      Card {
        Text("Relay").font(Theme.body(13, .semibold))
        Text(verbatim: model.relay.absoluteString).font(Theme.mono()).textSelection(.enabled)
        Text(verbatim: "Version \(model.config?.version ?? "unknown"). " + (model.relayHasSignIn ? "People sign in to make an account." : "Accounts are made without sign-in, so addresses are not verified."))
          .foregroundStyle(Theme.textSecondary)
        if model.status == nil || model.tool.isInstalled == false {
          Text("The handoff client is not installed on this Mac. The Install section has the command.").foregroundStyle(Theme.warning)
        }
      }
    }
    .alert("Rename \(renaming?.name ?? "")", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
      TextField("New name", text: $renamed)
      Button("Rename") { if let agent = renaming { Task { await model.renameAgent(agent.name, to: renamed.lowercased()) } } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Its address changes with it. Messages already sent to it stay with it.")
    }
    .confirmationDialog("Remove the agent \(removing?.name ?? "")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })) {
      Button("Remove", role: .destructive) { if let agent = removing { Task { await model.removeAgent(agent.name) } } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("It stops working. What it had not read goes to your other agents.")
    }
  }
}

// ---- install ------------------------------------------------------------------------------

struct InstallView: View {
  @EnvironmentObject var model: AppModel
  @State private var chosen = "claude"

  var body: some View {
    Page(title: "Install", subtitle: "Give an agent program the Handoff skill by pasting one line into it.") {
      if let install = model.config?.install {
        Card {
          HStack(spacing: 6) {
            ForEach(install.prompts) { prompt in
              Button { chosen = prompt.id } label: {
                Text(verbatim: prompt.name).font(Theme.body(12, .medium)).padding(.horizontal, 11).padding(.vertical, 5)
                  .foregroundStyle(chosen == prompt.id ? Theme.background : Theme.textSecondary)
                  .background(chosen == prompt.id ? Theme.text : Color.clear)
                  .clipShape(Capsule())
                  .overlay(Capsule().stroke(chosen == prompt.id ? Color.clear : Theme.border))
              }
              .buttonStyle(.plain)
            }
          }
          let prompt = install.prompts.first { $0.id == chosen } ?? install.prompts.first
          Text("Paste this into \(prompt?.name ?? "the program"). The agent shows you the install command and runs it after you agree.").foregroundStyle(Theme.textSecondary)
          CopyBox(text: prompt?.prompt ?? "", mono: false)
        }
        Card {
          Text("Or run the installer yourself").font(Theme.body(13, .semibold))
          CopyBox(text: install.command)
          Button {
            NSWorkspace.shared.open(model.relay.appendingPathComponent("install.sh"))
          } label: {
            HStack(spacing: 6) {
              Icon(svg: IconSVG.install, size: 14)
              Text("Download the installer")
            }
          }
          .buttonStyle(QuietButton())
        }
      } else {
        Empty(icon: IconSVG.install, title: "The relay could not be reached", text: "The install prompts come from the relay. Check the connection and try again.")
      }
    }
  }
}
