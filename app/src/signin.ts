// Signing a person in with Clerk, and their account there, the way a native app does: the app's
// own screen asks, and Clerk's Frontend API does the work. Google, GitHub or Discord sign the
// person in, or connect another account, on their own page, in the person's browser, and come
// back to the app at an address on this computer that the program listens at
// (Backend.signInReturn), or else through the app's own address, io.dcspark.modelhum://callback.
// The program gives either as that address. A code by email stays in the app, and so does a
// passkey, which the system's own dialog asks for (Backend.passkey).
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

/** Clerk wants the person to confirm who they are before this change: startConfirm, then confirm, then try again. */
export class ConfirmFirst extends Error {
  constructor() {
    super("Confirm that it is you.");
  }
}

/** The second step of signing in by email: the code that was sent, for a sign-in or for a new account. */
export type CodeStep = { kind: "sign-in" | "sign-up"; id: string };

/** What this Clerk application lets a person change in their account. */
export interface AccountOffer {
  firstName: boolean;
  lastName: boolean;
  /** Whether the person can add an email, which Clerk verifies with a code. */
  emails: boolean;
  password: boolean;
  /** Whether a verified email signs the person in with a code. */
  emailCode: boolean;
}

export interface Email {
  id: string;
  address: string;
  verified: boolean;
  primary: boolean;
  /** The connected accounts that it came with, by their identification. */
  from: string[];
}

/** An account at Google, GitHub or another service that signs the person in. */
export interface Connection {
  id: string;
  identification: string;
  /** The service's id, such as google, and its name. */
  provider: string;
  service: string;
  /** Its email, or its user name at the service. */
  label: string;
  verified: boolean;
}

export interface Account {
  firstName: string;
  lastName: string;
  emails: Email[];
  connections: Connection[];
  hasPassword: boolean;
  passkeys: Passkey[];
}

export interface Passkey {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

/** A place where the person is signed in to their account: this app, or another app or browser. */
export interface SignedInDevice {
  id: string;
  here: boolean;
  name: string;
  place: string;
  lastActive: number | null;
}

/** Whether the person can still sign in without this connected account: with another one, or with an email that did not come with it. */
export function canRemove(account: Account, offer: AccountOffer, connection: Connection): boolean {
  if (!connection.verified) return true;
  if (account.connections.some((other) => other.id !== connection.id && other.verified)) return true;
  const emailLeft = account.emails.some((email) => email.verified && !email.from.includes(connection.identification));
  return emailLeft && (offer.emailCode || account.hasPassword);
}

interface Problem {
  code: string;
  message: string;
  long_message?: string;
}

interface UserJSON {
  first_name?: string | null;
  last_name?: string | null;
  primary_email_address_id?: string | null;
  password_enabled?: boolean;
  email_addresses?: { id: string; email_address: string; verification?: { status?: string } | null; linked_to?: { id: string }[] | null }[];
  external_accounts?: ExternalAccountJSON[];
  passkeys?: { id: string; name?: string | null; created_at: number; last_used_at?: number | null }[];
}

interface ExternalAccountJSON {
  id: string;
  identification_id?: string;
  provider?: string;
  email_address?: string;
  username?: string | null;
  verification?: { status?: string; external_verification_redirect_url?: string | null; error?: Problem | null } | null;
}

interface ActiveSessionJSON {
  id: string;
  last_active_at?: number | null;
  latest_activity?: { device_type?: string | null; browser_name?: string | null; browser_version?: string | null; city?: string | null; country?: string | null } | null;
}

interface AttributeJSON {
  enabled?: boolean;
  used_for_first_factor?: boolean;
  first_factors?: string[] | null;
  verifications?: string[] | null;
}

interface ReverificationJSON {
  status: "needs_first_factor" | "needs_second_factor" | "complete";
  supported_first_factors?: { strategy: string; email_address_id?: string; safe_identifier?: string }[] | null;
}


function accountOf(user: UserJSON): Account {
  return {
    firstName: user.first_name ?? "",
    lastName: user.last_name ?? "",
    emails: (user.email_addresses ?? []).map((email) => ({
      id: email.id,
      address: email.email_address,
      verified: email.verification?.status === "verified",
      primary: email.id === user.primary_email_address_id,
      from: (email.linked_to ?? []).map((link) => link.id),
    })),
    connections: (user.external_accounts ?? []).map((account) => {
      const provider = (account.provider ?? "").replace(/^oauth_/, "");
      return {
        id: account.id,
        identification: account.identification_id ?? "",
        provider,
        service: KNOWN.find((known) => known.id === provider)?.name ?? provider,
        label: account.email_address || account.username || "",
        verified: account.verification?.status === "verified",
      };
    }),
    hasPassword: user.password_enabled === true,
    passkeys: (user.passkeys ?? []).map((passkey) => ({ id: passkey.id, name: passkey.name || "Passkey", createdAt: passkey.created_at, lastUsedAt: passkey.last_used_at ?? null })),
  };
}

function deviceOf(session: ActiveSessionJSON, here: string | null): SignedInDevice {
  const activity = session.latest_activity ?? {};
  const browser = [activity.browser_name, activity.browser_version].filter(Boolean).join(" ");
  return {
    id: session.id,
    here: session.id === here,
    name: [browser, activity.device_type].filter(Boolean).join(" on ") || "Unknown device",
    place: [activity.city, activity.country].filter(Boolean).join(", "),
    lastActive: session.last_active_at ?? null,
  };
}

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
  private offer: AccountOffer = { firstName: false, lastName: false, emails: false, password: false, emailCode: false };
  /** The sign-in, or the account to connect, that a service is asked about, until the person comes back from it. */
  private waiting: { kind: "sign-in" | "connect"; id: string } | null = null;
  private held: { jwt: string; until: number } | null = null;
  /** Whether the app was last told that someone is signed in. */
  private told = false;
  /** Called when the person becomes signed in or signed out. */
  changed: () => void = () => {};
  /** Called when the person comes back from a service with another connected account. */
  connected: () => void = () => {};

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

  accountOffer(): AccountOffer {
    return this.offer;
  }

  /** Asks Clerk what it offers and whether this app is signed in already. */
  async load(): Promise<void> {
    const environment = await this.ask<{ user_settings?: { social?: Record<string, { enabled?: boolean }>; attributes?: Record<string, AttributeJSON | undefined> } }>("GET", "/environment");
    const passkey = environment.user_settings?.attributes?.passkey;
    this.passkeyOn = passkey?.enabled === true && passkey.used_for_first_factor === true;
    const social = environment.user_settings?.social ?? {};
    this.offered = KNOWN.filter((provider) => social[`oauth_${provider.id}`]?.enabled === true);
    const attributes = environment.user_settings?.attributes ?? {};
    const email = attributes.email_address;
    this.offer = {
      firstName: attributes.first_name?.enabled === true,
      lastName: attributes.last_name?.enabled === true,
      emails: email?.enabled === true && (email.verifications ?? []).includes("email_code"),
      password: attributes.password?.enabled === true,
      emailCode: email?.enabled === true && (email.first_factors ?? []).includes("email_code"),
    };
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
    await this.me("DELETE", "/me");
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
    this.waiting = { kind: "sign-in", id: attempt.id };
    await this.backend.open(page);
  }

  /** The person came back from a service. Clerk makes their account here if they have none. Returns whether they are signed in. */
  async callback(url: string): Promise<boolean> {
    const waiting = this.waiting;
    if (!waiting || !url.startsWith(CALLBACK)) return false;
    this.waiting = null;
    if (waiting.kind === "connect") return this.finishConnecting(waiting.id);
    const nonce = new URL(url).searchParams.get("rotating_token_nonce");
    const attempt = await this.ask<Attempt>("GET", `/client/sign_ins/${waiting.id}`, { query: nonce ? { rotating_token_nonce: nonce } : {} });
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

  // ---- the person's account, which they manage in the app ----

  async account(): Promise<Account> {
    return accountOf(await this.me<UserJSON>("GET", "/me"));
  }

  /** Changes the parts of the name that this Clerk application has. */
  async rename(name: { first?: string; last?: string }): Promise<void> {
    await this.me("PATCH", "/me", { ...(name.first === undefined ? {} : { first_name: name.first }), ...(name.last === undefined ? {} : { last_name: name.last }) });
  }

  /** Adds an email, and sends a code to it. Returns the email's id, for verifyEmail. */
  async addEmail(address: string): Promise<string> {
    const email = await this.me<{ id: string }>("POST", "/me/email_addresses", { email_address: address });
    await this.sendEmailCode(email.id);
    return email.id;
  }

  async sendEmailCode(id: string): Promise<void> {
    await this.me("POST", `/me/email_addresses/${id}/prepare_verification`, { strategy: "email_code" });
  }

  async verifyEmail(id: string, code: string): Promise<void> {
    await this.me("POST", `/me/email_addresses/${id}/attempt_verification`, { code });
  }

  async removeEmail(id: string): Promise<void> {
    await this.me("DELETE", `/me/email_addresses/${id}`);
  }

  /** Connects another account at a service. Its page opens in the person's browser, and `callback` finishes it. */
  async connect(provider: Provider["id"]): Promise<void> {
    const back = (await this.backend.signInReturn()) ?? CALLBACK;
    const account = await this.me<ExternalAccountJSON>("POST", "/me/external_accounts", { strategy: `oauth_${provider}`, redirect_url: back });
    const page = account.verification?.external_verification_redirect_url;
    if (!page) throw new Error("The sign-in service gave no page to connect the account on.");
    this.waiting = { kind: "connect", id: account.id };
    await this.backend.open(page);
  }

  async removeConnection(id: string): Promise<void> {
    await this.me("DELETE", `/me/external_accounts/${id}`);
  }

  /** Makes a passkey for the person who is signed in. False when they closed the system's dialog. */
  async addPasskey(): Promise<boolean> {
    const added = await this.me<{ id: string; verification?: { nonce?: string | null } | null }>("POST", "/me/passkeys");
    // Clerk keeps a passkey that was never made until it is removed.
    const drop = () => this.removePasskey(added.id).catch(() => {});
    try {
      const credential = await this.passkey("create", added.verification?.nonce);
      if (credential === null) {
        await drop();
        return false;
      }
      await this.me("POST", `/me/passkeys/${added.id}/attempt_verification`, { strategy: "passkey", public_key_credential: credential });
      return true;
    } catch (problem) {
      await drop();
      throw problem;
    }
  }

  async removePasskey(id: string): Promise<void> {
    await this.me("DELETE", `/me/passkeys/${id}`);
  }

  /** Sets the password, or changes it with the current one. */
  async setPassword(next: string, current: string | null): Promise<void> {
    await this.me("POST", "/me/change_password", { new_password: next, ...(current === null ? {} : { current_password: current }) });
  }

  /** Where the person is signed in, this app first. */
  async devices(): Promise<SignedInDevice[]> {
    const sessions = await this.me<ActiveSessionJSON[]>("GET", "/me/sessions/active");
    const here = this.sessionId;
    return sessions.map((session) => deviceOf(session, here)).sort((a, b) => Number(b.here) - Number(a.here) || (b.lastActive ?? 0) - (a.lastActive ?? 0));
  }

  /** Signs the person out on another device. This app signs out with signOut. */
  async signOutDevice(id: string): Promise<void> {
    if (id === this.sessionId) throw new Error("This is the sign-in of this app.");
    await this.me("POST", `/me/sessions/${id}/revoke`);
  }

  /** Sends a code to the person's email, which confirms that it is them. Returns the email, as Clerk shows it. */
  async startConfirm(): Promise<string> {
    const session = this.signedInSession();
    const check = await this.ask<ReverificationJSON>("POST", `/client/sessions/${session}/verify`, { form: { level: "first_factor" } });
    const factor = (check.supported_first_factors ?? []).find((f) => f.strategy === "email_code" && f.email_address_id);
    if (!factor) throw new Error("The sign-in service cannot send a code to confirm that it is you.");
    await this.ask("POST", `/client/sessions/${session}/verify/prepare_first_factor`, { form: { strategy: "email_code", email_address_id: factor.email_address_id! } });
    return factor.safe_identifier ?? "";
  }

  async confirm(code: string): Promise<void> {
    const check = await this.ask<ReverificationJSON>("POST", `/client/sessions/${this.signedInSession()}/verify/attempt_first_factor`, { form: { strategy: "email_code", code } });
    this.held = null;
    if (check.status !== "complete") throw new Error("The sign-in service asks for a second step, which the app does not have.");
  }

  private async passkey(ceremony: "get" | "create", options: string | null | undefined): Promise<string | null> {
    if (!options) throw new Error("The sign-in service gave no passkey request.");
    return this.backend.passkey({ publishableKey: this.key, ceremony, options });
  }

  private async finishConnecting(id: string): Promise<boolean> {
    const user = await this.me<UserJSON>("GET", "/me");
    const verification = user.external_accounts?.find((account) => account.id === id)?.verification;
    if (verification?.status === "verified") {
      this.connected();
      return true;
    }
    if (verification?.error) throw new ClerkProblem(verification.error.code, verification.error.long_message ?? verification.error.message);
    return false;
  }

  private signedInSession(): string {
    if (!this.session) throw new SignInEnded();
    return this.session.id;
  }

  /** A request about the person's own account, as the session of this app. */
  private me<T>(method: string, path: string, form?: Record<string, string>): Promise<T> {
    return this.ask<T>(method, path, { query: { _clerk_session_id: this.signedInSession() }, ...(form ? { form } : {}) });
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
      if (answer.status === 403 && first?.code === "session_reverification_required") throw new ConfirmFirst();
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
