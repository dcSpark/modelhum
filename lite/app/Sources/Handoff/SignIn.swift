// The sign-in screen. It is the app's own, in the app's look. Clerk does the work underneath:
// it sends the person to Google, GitHub or Discord in the system's sign-in window, or emails
// them a code, and tells the app when they are signed in.
//
// A service's own sign-in page always opens in the system's window, never inside the app. No
// app is allowed to collect a Google or GitHub password in its own fields.

import ClerkKit
import SwiftUI

struct SignInView: View {
  @EnvironmentObject var model: AppModel
  @Environment(Clerk.self) private var clerk

  /// The second step of signing in by email: the code that was sent, for a sign-in or for a new account.
  private enum Step: Equatable {
    case start
    case code(newAccount: Bool)
  }

  @State private var step = Step.start
  @State private var email = ""
  @State private var code = ""
  @State private var busy = false
  @State private var problem: String?

  /// The services this Clerk application offers, in the order the app shows them.
  private var providers: [(provider: OAuthProvider, name: String, icon: String)] {
    let known: [(OAuthProvider, String, String)] = [(.google, "Google", IconSVG.google), (.github, "GitHub", IconSVG.github), (.discord, "Discord", IconSVG.discord)]
    let offered = clerk.environment?.userSettings.social ?? [:]
    return known.filter { offered[$0.0.strategy]?.enabled == true }.map { (provider: $0.0, name: $0.1, icon: $0.2) }
  }

  var body: some View {
    VStack(spacing: 18) {
      VStack(spacing: 10) {
        BrandMark(size: 40)
        Text("Sign in to Handoff").font(Theme.display(20))
        Text(step == .start ? "Your email is how your contacts know it is you." : "Enter the code that was sent to \(email).")
          .foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
      }
      .padding(.top, 6)

      if step == .start { start } else { codeEntry }

      if let problem {
        Text(verbatim: problem).font(Theme.body(12)).foregroundStyle(Theme.danger).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
      }

      HStack {
        Button("Cancel") { model.signingIn = false }.buttonStyle(.plain).foregroundStyle(Theme.textTertiary)
        Spacer()
        if busy { ProgressView().controlSize(.small) }
      }
    }
    .padding(28)
    .frame(width: 400)
    .background(Theme.background)
    .foregroundStyle(Theme.text)
    .font(Theme.body())
    .preferredColorScheme(.dark)
    .disabled(busy)
  }

  @ViewBuilder private var start: some View {
    VStack(spacing: 10) {
      ForEach(providers, id: \.name) { entry in
        Button { Task { await signIn(with: entry.provider) } } label: {
          HStack(spacing: 10) {
            Icon(svg: entry.icon, size: 16)
            Text("Continue with \(entry.name)").font(Theme.body(13, .medium))
          }
          .frame(maxWidth: .infinity).padding(.vertical, 10)
          .background(Theme.raised)
          .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
          .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.border))
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    }

    if !providers.isEmpty {
      HStack(spacing: 10) {
        Rectangle().fill(Theme.divider).frame(height: 1)
        Text("or").font(Theme.body(11)).foregroundStyle(Theme.textTertiary)
        Rectangle().fill(Theme.divider).frame(height: 1)
      }
    }

    VStack(spacing: 10) {
      field("Your work email", text: $email).onSubmit { Task { await sendCode() } }
      Button { Task { await sendCode() } } label: {
        Text("Email me a code").frame(maxWidth: .infinity)
      }
      .buttonStyle(PrimaryButton())
      .disabled(!email.contains("@"))
    }
  }

  @ViewBuilder private var codeEntry: some View {
    VStack(spacing: 10) {
      field("6-digit code", text: $code).onSubmit { Task { await verify() } }
      Button { Task { await verify() } } label: {
        Text("Verify").frame(maxWidth: .infinity)
      }
      .buttonStyle(PrimaryButton())
      .disabled(code.trimmingCharacters(in: .whitespaces).count < 6)
      Button("Use another email") {
        step = .start
        code = ""
        problem = nil
      }
      .buttonStyle(.plain).foregroundStyle(Theme.textTertiary)
    }
  }

  private func field(_ placeholder: String, text: Binding<String>) -> some View {
    TextField(placeholder, text: text)
      .textFieldStyle(.plain)
      .padding(10)
      .background(Theme.input)
      .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
      .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.border))
  }

  // ---- what the buttons do ----

  private func work(_ action: () async throws -> Void) async {
    busy = true
    problem = nil
    do {
      try await action()
    } catch {
      // Closing the service's sign-in window is not a problem to report.
      let text = (error as? ClerkAPIError).flatMap { $0.longMessage ?? $0.message } ?? error.localizedDescription
      let cancelled = (error as NSError).domain == "com.apple.AuthenticationServices.WebAuthenticationSession" && (error as NSError).code == 1
      if !cancelled { problem = text }
    }
    busy = false
  }

  /// Google, GitHub or Discord. The service signs the person in, in the system's window, and
  /// Clerk makes their account here if they have none.
  private func signIn(with provider: OAuthProvider) async {
    await work { try await clerk.auth.signInWithOAuth(provider: provider) }
  }

  /// A code by email. Someone without an account gets one, and the code verifies their address.
  private func sendCode() async {
    let address = email.trimmingCharacters(in: .whitespaces)
    await work {
      do {
        try await clerk.auth.signInWithEmailCode(emailAddress: address)
        step = .code(newAccount: false)
      } catch let error as ClerkAPIError where error.code == "form_identifier_not_found" {
        let signUp = try await clerk.auth.signUp(emailAddress: address)
        try await signUp.sendEmailCode()
        step = .code(newAccount: true)
      }
    }
  }

  private func verify() async {
    let entered = code.trimmingCharacters(in: .whitespaces)
    await work {
      var finished = false
      if step == .code(newAccount: true), let signUp = clerk.auth.currentSignUp {
        finished = try await signUp.verifyEmailCode(entered).status == .complete
      } else if let signIn = clerk.auth.currentSignIn {
        finished = try await signIn.verifyCode(entered).status == .complete
      }
      // Signed in: the app notices that Clerk has a user and closes this screen.
      if !finished { problem = "The sign-in needs a step that this screen does not offer. Use another email, or go back and sign in with a service." }
    }
  }
}
