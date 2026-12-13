// Signing a person in with Clerk, the way a native app does: the app's own screen asks, and
// Clerk's Frontend API does the work. Google, GitHub or Discord sign the person in on their own
// page, in the person's browser, and come back to the app at an address on this computer that the
// program listens at (Backend.signInReturn), or else through the app's own address,
// io.dcspark.modelhum://callback. The program gives either as that address. A code by email stays
// in the app, and so does a passkey, which the system's own dialog asks for (Backend.passkey).
//
// A native app is known to Clerk by a client token, which stands for every sign-in made with it.
// The program around the window keeps that token in the system's keychain and adds it to each
// request (Backend.clerk). This file never sees it. What it does see is a session token: one
// that Clerk signs for a minute, and that the relay takes as proof of who the person is.

import type { Backend } from "./backend.ts";
import { FLAVOR } from "../../client/src/flavor.ts";

/** The app's own address, which the program also gives the way back from a sign-in service as. The app is registered for it. */
export const CALLBACK = `${FLAVOR.identifier}://callback`;

/** The services the app offers, in the order it shows them, when the Clerk application has them on. */
const KNOWN = [
  { id: "google", name: "Google" },
  { id: "github", name: "GitHub" },
  { id: "discord", name: "Discord" },
] as const;

export type Provider = (typeof KNOWN)[number];

/** What Clerk said was wrong, in its own words. */
export class ClerkProblem extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Clerk no longer has the person's session: it ended there, or it was removed. */
export class SignInEnded extends Error {
  constructor() {
    super("Your sign-in ended.\n\nSign in again.");
  }
}

/** The second step of signing in by email: the code that was sent, for a sign-in or for a new account. */
export type CodeStep = { kind: "sign-in" | "sign-up"; id: string };

interface Session {
  id: string;
  status: string;
}

interface Attempt {
  id: string;
  status: string;
  created_session_id: string | null;
  supported_first_factors?: { strategy: string; email_address_id?: string }[] | null;
  first_factor_verification?: { status: string; nonce?: string | null; external_verification_redirect_url?: string | null; error?: { code: string; message: string; long_message?: string } | null } | null;
}

/** An address that the browser may open: https only, as it comes from an answer of the sign-in service. */
function webPage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** The part of a token that says when it ends, in milliseconds. Zero when it cannot be read. */
function endOf(jwt: string): number {
  try {
    const payload = jwt.split(".")[1] ?? "";
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: number };
    return typeof claims.exp === "number" ? claims.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

export class ClerkSignIn {
  private readonly backend: Backend;
  private readonly key: string;
  private session: Session | null = null;
  private offered: Provider[] = [];
  private passkeyOn = false;
  private page: string | null = null;
  /** The sign-in that a service is asked about, until the person comes back from it. */
  private waiting: string | null = null;
  private held: { jwt: string; until: number } | null = null;
  /** Whether the app was last told that someone is signed in. */
  private told = false;
  /** Called when the person becomes signed in or signed out. */
  changed: () => void = () => {};

  constructor(backend: Backend, publishableKey: string) {
    this.backend = backend;
    this.key = publishableKey;
  }

  get signedIn(): boolean {
    return this.session !== null;
  }

  get sessionId(): string | null {
    return this.session?.id ?? null;
  }

  providers(): Provider[] {
    return this.offered;
  }

  /** Whether the Clerk application signs people in with a passkey. */
  offersPasskey(): boolean {
    return this.passkeyOn;
  }

  /** The page where the person manages their account at the sign-in service, as Clerk names it. null when it names none. */
  get accountPage(): string | null {
    return this.page;
  }

  /** Asks Clerk what it offers and whether this app is signed in already. */
  async load(): Promise<void> {
    const environment = await this.ask<{
      user_settings?: { social?: Record<string, { enabled?: boolean }>; attributes?: { passkey?: { enabled?: boolean; used_for_first_factor?: boolean } } };
      display_config?: { user_profile_url?: unknown };
    }>("GET", "/environment");
    const passkey = environment.user_settings?.attributes?.passkey;
    this.passkeyOn = passkey?.enabled === true && passkey.used_for_first_factor === true;
    const social = environment.user_settings?.social ?? {};
    this.offered = KNOWN.filter((provider) => social[`oauth_${provider.id}`]?.enabled === true);
    this.page = webPage(environment.display_config?.user_profile_url);
    await this.ask("GET", "/client");
    this.told = this.signedIn;
  }

  /** A token that says who the person is, which the relay checks. Clerk signs one for a minute, so one is kept until shortly before it ends. */
  async token(): Promise<string> {
    if (!this.session) throw new Error("Nobody is signed in.");
    if (this.held && this.held.until > Date.now()) return this.held.jwt;
    const answer = await this.ask<{ jwt?: string }>("POST", `/client/sessions/${this.session.id}/tokens`);
    if (typeof answer.jwt !== "string") throw new Error("The sign-in service gave no token.");
    this.held = { jwt: answer.jwt, until: endOf(answer.jwt) - 15_000 };
    return answer.jwt;
  }

  /** Deletes the user of the given session, and refuses when that session is no longer the one signed in. */
  async deleteUser(sessionId: string): Promise<void> {
    if (this.session?.id !== sessionId) throw new Error("The sign-in changed.");
    await this.ask("DELETE", "/me", { query: { _clerk_session_id: sessionId } });
    this.end();
    await this.backend.clerkForget(this.key);
    this.tell();
  }

  async signOut(): Promise<void> {
    const session = this.session;
    this.end();
    try {
      if (session) await this.ask("POST", `/client/sessions/${session.id}/remove`);
    } catch {
      // The token below is what signed this app in, and it is forgotten either way.
    }
    await this.backend.clerkForget(this.key);
    this.tell();
  }

  /** Google, GitHub or Discord. The service's own page opens in the person's browser, and `callback` finishes it. */
  async withProvider(provider: Provider["id"]): Promise<void> {
    const back = (await this.backend.signInReturn()) ?? CALLBACK;
    const attempt = await this.ask<Attempt>("POST", "/client/sign_ins", { form: { strategy: `oauth_${provider}`, redirect_url: back } });
    const page = attempt.first_factor_verification?.external_verification_redirect_url;
    if (!page) throw new Error("The sign-in service gave no page to sign in on.");
    this.waiting = attempt.id;
    await this.backend.open(page);
  }

  /** The person came back from a service. Clerk makes their account here if they have none. Returns whether they are signed in. */
  async callback(url: string): Promise<boolean> {
    const waiting = this.waiting;
    if (!waiting || !url.startsWith(CALLBACK)) return false;
    this.waiting = null;
    const nonce = new URL(url).searchParams.get("rotating_token_nonce");
    const attempt = await this.ask<Attempt>("GET", `/client/sign_ins/${waiting}`, { query: nonce ? { rotating_token_nonce: nonce } : {} });
    const verification = attempt.first_factor_verification;
    if (attempt.status === "complete") return this.finish(attempt.created_session_id);
    if (verification?.status === "transferable") {
      const account = await this.ask<Attempt>("POST", "/client/sign_ups", { form: { transfer: "true" } });
      if (account.status === "complete") return this.finish(account.created_session_id);
      return false;
    }
    if (verification?.error) throw new ClerkProblem(verification.error.code, verification.error.long_message ?? verification.error.message);
    return false;
  }

  /** A code by email. Someone without an account gets one, and the code verifies their address. */
  async sendCode(email: string): Promise<CodeStep> {
    let attempt: Attempt;
    try {
      attempt = await this.ask<Attempt>("POST", "/client/sign_ins", { form: { identifier: email } });
    } catch (problem) {
      if (!(problem instanceof ClerkProblem) || problem.code !== "form_identifier_not_found") throw problem;
      const account = await this.ask<Attempt>("POST", "/client/sign_ups", { form: { email_address: email } });
      await this.ask("POST", `/client/sign_ups/${account.id}/prepare_verification`, { form: { strategy: "email_code" } });
      return { kind: "sign-up", id: account.id };
    }
    const factor = (attempt.supported_first_factors ?? []).find((f) => f.strategy === "email_code" && f.email_address_id);
    if (!factor) throw new Error("This account does not sign in with an emailed code. Go back and sign in with a service.");
    await this.ask("POST", `/client/sign_ins/${attempt.id}/prepare_first_factor`, { form: { strategy: "email_code", email_address_id: factor.email_address_id! } });
    return { kind: "sign-in", id: attempt.id };
  }

  /** Checks the code the person typed. Returns whether they are signed in. False means the sign-in needs a step that the app's screen does not offer. */
  async verify(step: CodeStep, code: string): Promise<boolean> {
    const path = step.kind === "sign-in" ? `/client/sign_ins/${step.id}/attempt_first_factor` : `/client/sign_ups/${step.id}/attempt_verification`;
    const attempt = await this.ask<Attempt>("POST", path, { form: { strategy: "email_code", code } });
    return attempt.status === "complete" ? this.finish(attempt.created_session_id) : false;
  }

  /** A passkey on this computer, on a phone or on a security key. False when the person closed the system's dialog. */
  async withPasskey(): Promise<boolean> {
    const attempt = await this.ask<Attempt>("POST", "/client/sign_ins", { form: { strategy: "passkey" } });
    const credential = await this.passkey("get", attempt.first_factor_verification?.nonce);
    if (credential === null) return false;
    const signed = await this.ask<Attempt>("POST", `/client/sign_ins/${attempt.id}/attempt_first_factor`, { form: { strategy: "passkey", public_key_credential: credential } });
    if (signed.status === "complete" && (await this.finish(signed.created_session_id))) return true;
    throw new Error("The sign-in needs a step that this screen does not offer. Sign in another way.");
  }

  /** Makes a passkey for the person who is signed in. False when they closed the system's dialog. */
  async addPasskey(): Promise<boolean> {
    if (!this.session) throw new Error("Nobody is signed in.");
    const query = { _clerk_session_id: this.session.id };
    let added: { id: string; verification?: { nonce?: string | null } | null };
    try {
      added = await this.ask("POST", "/me/passkeys", { query });
    } catch (problem) {
      // Clerk adds a passkey only shortly after the person proved who they are.
      if (problem instanceof ClerkProblem && problem.code === "session_reverification_required") throw new Error("Sign out, sign in again, and then add the passkey.");
      throw problem;
    }
    // Clerk keeps a passkey that was never made until it is deleted. Its API takes a DELETE as a POST with _method.
    const drop = () => this.ask("POST", `/me/passkeys/${added.id}`, { query: { ...query, _method: "DELETE" } }).catch(() => {});
    let credential: string | null;
    try {
      credential = await this.passkey("create", added.verification?.nonce);
    } catch (problem) {
      await drop();
      throw problem;
    }
    if (credential === null) {
      await drop();
      return false;
    }
    await this.ask("POST", `/me/passkeys/${added.id}/attempt_verification`, { query, form: { strategy: "passkey", public_key_credential: credential } });
    return true;
  }

  private async passkey(ceremony: "get" | "create", options: string | null | undefined): Promise<string | null> {
    if (!options) throw new Error("The sign-in service gave no passkey request.");
    return this.backend.passkey({ publishableKey: this.key, ceremony, options });
  }

  private async finish(created: string | null): Promise<boolean> {
    if (!created) return false;
    this.session = { id: created, status: "active" };
    this.held = null;
    try {
      // Makes it the session that Clerk gives this app the next time it starts.
      await this.ask("POST", `/client/sessions/${created}/touch`);
    } catch {
      // It is signed in without that.
    }
    this.tell();
    return true;
  }

  /** Tells the app once when the person becomes signed in or signed out. */
  private tell(): void {
    if (this.told === this.signedIn) return;
    this.told = this.signedIn;
    this.changed();
  }

  private end(): void {
    this.session = null;
    this.held = null;
    this.waiting = null;
  }

  /** One request. Clerk answers with what was asked for, and with the client, which says which sessions this app has. */
  private async ask<T>(method: string, path: string, more: { query?: Record<string, string>; form?: Record<string, string> } = {}): Promise<T> {
    const answer = await this.backend.clerk({ publishableKey: this.key, method, path, ...more });
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(answer.body) as Record<string, unknown>;
    } catch {
      // An answer without JSON is told by its status below.
    }
    if (answer.status < 200 || answer.status >= 300) {
      if (answer.status === 401 && this.session) {
        this.end();
        this.tell();
        throw new SignInEnded();
      }
      const first = (body.errors as { code?: string; message?: string; long_message?: string }[] | undefined)?.[0];
      throw new ClerkProblem(first?.code ?? `status_${answer.status}`, first?.long_message ?? first?.message ?? "The sign-in service did not accept that.");
    }
    const client = (path === "/client" ? body.response : body.client) as { sessions?: Session[]; last_active_session_id?: string | null } | null | undefined;
    if (client && Array.isArray(client.sessions)) {
      const active = client.sessions.filter((session) => session.status === "active");
      const before = this.session?.id;
      this.session = active.find((session) => session.id === before) ?? active.find((session) => session.id === client.last_active_session_id) ?? active[0] ?? null;
      if (this.session?.id !== before) this.held = null;
    }
    return ("response" in body ? body.response : body) as T;
  }
}
