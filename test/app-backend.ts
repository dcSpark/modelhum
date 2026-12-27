// A stand-in for the program around the Modelhum app's window, so that the app's own code runs
// without the app: in Node, and in a page in headless Chrome. Nothing here opens a window.
//
// The window asks everything of a Backend (app/src/backend.ts). In the app that is the Rust side.
// Here it is `standIn`, which runs the real client and asks the real relay of a test, in the
// environment of one of the test's machines. Two ways use it:
//
//   doInNode     runs the app's model as `Modelhum --do <action>` does, and gives what it prints
//   windowServer serves the built window (app/dist) to a browser, with the stand-in behind it,
//                which is how a picture of the window is taken
//
// What only the Rust side does is not checked here: the tray, notifications, the keychain, and
// the app's own log line at launch. The tests in app.test.ts that need those run against the
// built app, in CI.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import type { Backend, HttpAnswer, Launch, Output, Platform, Tray, WindowProblem } from "../app/src/backend.ts";
import { AppModel } from "../app/src/model.ts";
import { runOnce, type Performed } from "../app/src/perform.ts";
import { sentryAddress } from "../client/src/telemetry.ts";
import { signedIn } from "./fake-clerk.ts";

type Environment = Record<string, string | undefined>;

const PLATFORM: Platform = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";

/** The variables that AI programs set for the commands they run, which the app removes. The same test as in the app's Rust side. */
const isAgentVariable = (name: string) => name === "CLAUDECODE" || ["CLAUDE_CODE_", "CODEX_", "OPENCLAW_"].some((prefix) => name.startsWith(prefix));

/**
 * A stand-in for Clerk's Frontend API, as far as the app uses it (app/src/signin.ts): what it
 * offers, an emailed code, a service's page and the way back from it, the tokens of a session,
 * signing out, and the person's own account under /me, with its passkeys. It is this project's reading of that API
 * (Clerk's OpenAPI document of it, https://clerk.com/docs/reference/spec/fapi/latest.json), so
 * it checks the app's own steps and their order, and not Clerk. The tokens it gives are signed as
 * fake-clerk.ts signs them, which the tests' relay takes for a signed-in person.
 */
export function fakeClerk(people: Record<string, string> = {}) {
  /** The code that the stand-in "emails". */
  const CODE = "424242";
  let session: { id: string; email: string } | null = null;
  let next = 1;
  const attempts = new Map<string, { email: string; service: boolean }>();
  const challenge = () => Buffer.from(`challenge-${next++}`).toString("base64url");
  let asked = "";
  /** The credential, when its client data answers the request for `ceremony` that was made last. */
  const answering = (credential: string | undefined, ceremony: "get" | "create"): { id: string } | null => {
    const read = JSON.parse(credential ?? "null") as { id: string; response: { clientDataJSON: string } } | null;
    const data = read && (JSON.parse(Buffer.from(read.response.clientDataJSON, "base64url").toString()) as { type: string; challenge: string });
    return data?.type === `webauthn.${ceremony}` && data.challenge === asked ? read : null;
  };
  /** The passkeys that Clerk is still waiting for. */
  const unmade = new Set<string>();
  const users = new Map<string, FakeUser>();
  const client = () => ({ object: "client", id: "client_1", sessions: session ? [{ id: session.id, status: "active" }] : [], last_active_session_id: session?.id ?? null });
  const answer = (response: object): HttpAnswer => ({ status: 200, body: JSON.stringify({ response, client: client() }) });
  const refuse = (status: number, code: string, message: string): HttpAnswer => ({ status, body: JSON.stringify({ errors: [{ code, message, long_message: message }] }) });
  const begin = (email: string) => {
    session = { id: `sess_${next++}`, email };
    return session.id;
  };
  /** The person's account at the stand-in, made the first time it is asked for. */
  const userOf = (email: string): FakeUser => {
    let user = users.get(email);
    if (!user) {
      const [first = "", ...last] = (people[email] ?? "").split(" ");
      const id = `idn_${next++}`;
      user = {
        first,
        last: last.join(" "),
        primary: id,
        emails: [{ id, address: email, verified: true, from: [] }],
        connections: [],
        password: null,
        passkeys: [],
        devices: [{ id: `sess_${next++}`, last_active_at: Date.UTC(2026, 11, 13, 9, 30), latest_activity: { device_type: "Macintosh", browser_name: "Chrome", browser_version: "143.0.0.0", city: "Lisbon", country: "PT" } }],
      };
      users.set(email, user);
    }
    return user;
  };
  const userJSON = (user: FakeUser) => ({
    object: "user",
    first_name: user.first,
    last_name: user.last,
    primary_email_address_id: user.primary,
    password_enabled: user.password !== null,
    email_addresses: user.emails.map((email) => ({ id: email.id, object: "email_address", email_address: email.address, verification: { status: email.verified ? "verified" : "unverified", strategy: "email_code" }, linked_to: email.from.map((id) => ({ type: "oauth", id })) })),
    external_accounts: user.connections.map(connectionJSON),
    passkeys: user.passkeys.map(({ credential, ...passkey }) => ({ object: "passkey", verification: { status: "verified" }, ...passkey })),
  });
  const connectionJSON = (connection: FakeUser["connections"][number]) => ({
    object: "external_account",
    id: connection.id,
    identification_id: connection.identification,
    provider: connection.provider,
    email_address: connection.email,
    username: null,
    verification: {
      status: connection.verified ? "verified" : "unverified",
      external_verification_redirect_url: connection.verified ? null : `https://accounts.service.test/connect?account=${connection.id}&back=${encodeURIComponent(connection.back)}`,
      error: connection.error ?? null,
    },
  });
  const fake = {
    CODE,
    /** Every request the app made, as "METHOD path". */
    asked: [] as string[],
    /** Every request the app made about the person's account under /me, with what it sent. */
    sent: [] as { route: string; form: Record<string, string> }[],
    /** What /environment says that the person can change in their account. */
    attributes: {
      first_name: { enabled: true },
      last_name: { enabled: true },
      email_address: { enabled: true, used_for_first_factor: true, first_factors: ["email_code"], verifications: ["email_code"] },
      password: { enabled: true },
      passkey: { enabled: true, used_for_first_factor: true },
    } as Record<string, object>,
    /** Whether a change to the account asks the person to confirm who they are first, until they do. */
    asksToConfirm: false,
    confirmed: false,
    /** The person's account, as the stand-in keeps it. */
    user(email: string): FakeUser {
      return userOf(email);
    },
    /** The person finishes connecting the newest account at its service, or the service refuses it with `error`. */
    finishConnecting(error?: { code: string; message: string }) {
      const user = session && userOf(session.email);
      const connection = user?.connections.at(-1);
      if (!user || !connection) throw new Error("no account waits to be connected");
      if (error) {
        connection.error = { ...error, long_message: error.message };
        return;
      }
      connection.verified = true;
      if (!user.emails.some((email) => email.address === connection.email)) user.emails.push({ id: `idn_${next++}`, address: connection.email, verified: true, from: [connection.identification] });
      else user.emails.find((email) => email.address === connection.email)!.from.push(connection.identification);
    },
    /** Whether the app was told to forget the client's token, as at sign-out. */
    forgotten: false,
    /** The passkeys that Clerk has but that were never made. */
    get unfinished() {
      return unmade.size;
    },
    /** Signs the app in, as a sign-in from before it started. */
    startSession(email: string) {
      begin(email);
    },
    /** The people whose account the app deleted. */
    deleted: [] as string[],
    /** How long a token lasts. The app asks for a new one 15 seconds before a token ends. */
    tokenSeconds: 60,
    /** The session ends at the service, as when its lifetime is over. */
    endSession() {
      session = null;
    },
    /** The person signed in earlier, as a session that the app finds when it starts. */
    signedInBefore(email: string) {
      people[email] ??= email;
      begin(email);
    },
    async ask({ method, path, query = {}, form = {} }: { method: string; path: string; query?: Record<string, string>; form?: Record<string, string> }): Promise<HttpAnswer> {
      fake.asked.push(`${method} ${path}`);
      const route = `${method} ${path.replace(/_\d+/g, "_ID")}`;
      const attempt = /\/(sia|sua)_\d+/.exec(path)?.[0].slice(1);
      const made = attempt === undefined ? undefined : attempts.get(attempt);
      if (path.startsWith("/me")) {
        fake.sent.push({ route, form });
        if (!session || query._clerk_session_id !== session.id) return refuse(404, "resource_not_found", "No such session.");
        const user = userOf(session.email);
        const sensitive = method !== "GET";
        if (sensitive && fake.asksToConfirm && !fake.confirmed) return refuse(403, "session_reverification_required", "You need to provide additional verification to perform this operation");
        const email = user.emails.find((one) => path.includes(`/${one.id}`));
        switch (route) {
          case "GET /me":
            return answer(userJSON(user));
          case "PATCH /me":
            if (form.first_name !== undefined) user.first = form.first_name;
            if (form.last_name !== undefined) user.last = form.last_name;
            return answer(userJSON(user));
          case "POST /me/email_addresses": {
            const address = form.email_address ?? "";
            if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return refuse(422, "form_param_format_invalid", "Email address must be a valid email address.");
            if (user.emails.some((one) => one.address === address)) return refuse(422, "form_identifier_exists", "That email address is taken. Please try another.");
            const added = { id: `idn_${next++}`, address, verified: false, from: [] };
            user.emails.push(added);
            return answer({ id: added.id, object: "email_address", email_address: address, verification: null });
          }
          case "POST /me/email_addresses/idn_ID/prepare_verification":
            if (!email || form.strategy !== "email_code") return refuse(422, "form_param_unknown", "That is not a way to verify.");
            return answer({ id: email.id, object: "email_address", email_address: email.address, verification: { status: "unverified", strategy: "email_code" } });
          case "POST /me/email_addresses/idn_ID/attempt_verification":
            if (!email) return refuse(404, "resource_not_found", "No such email address.");
            if (form.code !== CODE) return refuse(422, "form_code_incorrect", "Incorrect code");
            email.verified = true;
            return answer({ id: email.id, object: "email_address", email_address: email.address, verification: { status: "verified", strategy: "email_code" } });
          case "DELETE /me/email_addresses/idn_ID":
            if (!email) return refuse(404, "resource_not_found", "No such email address.");
            if (email.id === user.primary) return refuse(400, "identification_deletion_failed", "You cannot delete your primary email address.");
            user.emails.splice(user.emails.indexOf(email), 1);
            return answer({ object: "email_address", id: email.id, deleted: true });
          case "POST /me/external_accounts": {
            const provider = form.strategy ?? "";
            if (!/^oauth_(google|github)$/.test(provider)) return refuse(422, "form_param_value_invalid", "That service is not on.");
            const connection = { id: `eac_${next++}`, identification: `idn_${next++}`, provider, email: `${session.email.split("@")[0]}@${provider.slice(6)}.test`, verified: false, back: form.redirect_url ?? "" };
            user.connections.push(connection);
            return answer(connectionJSON(connection));
          }
          case "DELETE /me/external_accounts/eac_ID": {
            const connection = user.connections.find((one) => path.endsWith(`/${one.id}`));
            if (!connection) return refuse(404, "external_account_not_found", "External account not found");
            user.connections.splice(user.connections.indexOf(connection), 1);
            for (const one of user.emails) one.from = one.from.filter((id) => id !== connection.identification);
            return answer({ object: "external_account", id: connection.id, deleted: true });
          }
          case "POST /me/change_password":
            if (user.password !== null && form.current_password !== user.password) return refuse(422, "form_password_incorrect", "Password is incorrect. Try again, or use another method.");
            if ((form.new_password ?? "").length < 8) return refuse(422, "form_password_length_too_short", "Passwords must be 8 characters or more.");
            user.password = form.new_password!;
            return answer(userJSON(user));
          case "POST /me/passkeys": {
            const id = `idn_${next++}`;
            unmade.add(id);
            asked = challenge();
            return answer({ id, object: "passkey", verification: { status: "unverified", nonce: JSON.stringify({ challenge: asked, rp: { id: "clerk.modelhum.test" }, user: { id: "dXNlcg", name: session.email } }) } });
          }
          case "POST /me/passkeys/idn_ID/attempt_verification": {
            const id = path.split("/")[3]!;
            const credential = answering(form.public_key_credential, "create");
            if (!unmade.has(id) || !credential) return refuse(422, "passkey_verification_failed", "That passkey was not accepted.");
            unmade.delete(id);
            user.passkeys.push({ id, name: `Passkey ${user.passkeys.length + 1}`, created_at: Date.now(), last_used_at: null, credential: credential.id });
            return answer({ id, object: "passkey", verification: { status: "verified" } });
          }
          case "DELETE /me/passkeys/idn_ID": {
            const id = path.split("/")[3]!;
            const at = user.passkeys.findIndex((one) => one.id === id);
            if (at >= 0) user.passkeys.splice(at, 1);
            else if (!unmade.delete(id)) return refuse(404, "resource_not_found", "No such passkey.");
            return answer({ object: "passkey", id, deleted: true });
          }
          case "GET /me/sessions/active":
            return { status: 200, body: JSON.stringify([{ id: session.id, object: "session", status: "active", last_active_at: Date.now(), latest_activity: { device_type: null, browser_name: null } }, ...user.devices.map((device) => ({ object: "session", status: "active", ...device }))]) };
          case "POST /me/sessions/sess_ID/revoke": {
            const device = user.devices.find((one) => path.includes(`/${one.id}/`));
            if (!device) return refuse(404, "resource_not_found", "No such session.");
            user.devices.splice(user.devices.indexOf(device), 1);
            return { status: 200, body: JSON.stringify({ object: "session", id: device.id, status: "revoked" }) };
          }
        }
      }
      switch (route) {
        case "GET /environment":
          return {
            status: 200,
            body: JSON.stringify({
              user_settings: { social: { oauth_google: { enabled: true }, oauth_github: { enabled: true }, oauth_discord: { enabled: false } }, attributes: fake.attributes },
            }),
          };
        case "POST /client/sessions/sess_ID/verify":
          if (!session || !path.includes(`/${session.id}/`) || form.level !== "first_factor") return refuse(422, "form_param_value_invalid", "That level is not known.");
          return answer({ object: "session_reverification", status: "needs_first_factor", supported_first_factors: [{ strategy: "email_code", email_address_id: userOf(session.email).primary, safe_identifier: session.email }] });
        case "POST /client/sessions/sess_ID/verify/prepare_first_factor":
          if (!session || form.strategy !== "email_code" || form.email_address_id !== userOf(session.email).primary) return refuse(422, "form_param_unknown", "That is not a way to verify.");
          return answer({ object: "session_reverification", status: "needs_first_factor" });
        case "POST /client/sessions/sess_ID/verify/attempt_first_factor":
          if (!session || form.strategy !== "email_code") return refuse(422, "form_param_unknown", "That is not a way to verify.");
          if (form.code !== CODE) return refuse(422, "form_code_incorrect", "Incorrect code");
          fake.confirmed = true;
          return answer({ object: "session_reverification", status: "complete" });
        case "GET /client":
          return { status: 200, body: JSON.stringify({ response: client(), client: null }) };
        case "POST /client/sign_ins": {
          const id = `sia_${next++}`;
          if (form.strategy === "passkey") {
            attempts.set(id, { email: "", service: false });
            asked = challenge();
            return answer({ id, status: "needs_identifier", created_session_id: null, first_factor_verification: { status: "unverified", nonce: JSON.stringify({ challenge: asked, rpId: "clerk.modelhum.test", userVerification: "required" }) } });
          }
          if (form.strategy?.startsWith("oauth_")) {
            attempts.set(id, { email: Object.keys(people)[0] ?? "", service: true });
            return answer({ id, status: "needs_first_factor", created_session_id: null, first_factor_verification: { status: "unverified", external_verification_redirect_url: `https://accounts.service.test/sign-in?attempt=${id}&back=${encodeURIComponent(form.redirect_url ?? "")}` } });
          }
          if (!(form.identifier! in people)) return refuse(422, "form_identifier_not_found", "Couldn't find your account.");
          attempts.set(id, { email: form.identifier!, service: false });
          return answer({ id, status: "needs_first_factor", created_session_id: null, supported_first_factors: [{ strategy: "password" }, { strategy: "email_code", email_address_id: "idn_1" }] });
        }
        case "POST /client/sign_ups": {
          const id = `sua_${next++}`;
          attempts.set(id, { email: form.email_address ?? "", service: false });
          return answer({ id, status: "missing_requirements", created_session_id: null });
        }
        case "POST /client/sign_ins/sia_ID/prepare_first_factor":
        case "POST /client/sign_ups/sua_ID/prepare_verification":
          if (!made || form.strategy !== "email_code") return refuse(422, "form_param_unknown", "That is not a way to verify.");
          return answer({ id: attempt, status: "needs_first_factor", created_session_id: null });
        case "POST /client/sign_ins/sia_ID/attempt_first_factor":
        case "POST /client/sign_ups/sua_ID/attempt_verification": {
          if (!made) return refuse(404, "resource_not_found", "No such attempt.");
          if (form.strategy === "passkey") {
            const id = answering(form.public_key_credential, "get")?.id;
            for (const [email, user] of users) {
              const used = user.passkeys.find((one) => one.credential === id);
              if (!used) continue;
              used.last_used_at = Date.now();
              return answer({ id: attempt, status: "complete", created_session_id: begin(email) });
            }
            return refuse(422, "passkey_not_registered", "No account has that passkey.");
          }
          if (form.code !== CODE) return refuse(422, "form_code_incorrect", "That code is not the one that was sent.");
          people[made.email] ??= made.email;
          return answer({ id: attempt, status: "complete", created_session_id: begin(made.email) });
        }
        // The person came back from a service, which says with the nonce that it signed them in.
        case "GET /client/sign_ins/sia_ID":
          if (!made?.service || !query.rotating_token_nonce) return refuse(404, "resource_not_found", "No such attempt.");
          return answer({ id: attempt, status: "complete", created_session_id: begin(made.email), first_factor_verification: { status: "verified" } });
        case "POST /client/sessions/sess_ID/tokens": {
          if (!session || !path.includes(`/${session.id}/`)) return refuse(401, "session_not_found", "This session has ended.");
          const jwt = signedIn(Date.now, session.email, { name: people[session.email] ?? "", exp: Math.floor(Date.now() / 1000) + fake.tokenSeconds });
          return { status: 200, body: JSON.stringify({ object: "token", jwt }) };
        }
        case "POST /client/sessions/sess_ID/touch":
          return answer({ id: session?.id, status: "active" });
        case "POST /client/sessions/sess_ID/remove":
          session = null;
          return answer({ status: "removed" });
        case "DELETE /me": {
          if (!session || query._clerk_session_id !== session.id) return refuse(404, "resource_not_found", "No such session.");
          const { email } = session;
          delete people[email];
          fake.deleted.push(email);
          session = null;
          return answer({ object: "user", deleted: true });
        }
        default:
          return refuse(404, "resource_not_found", `The stand-in has no ${route}.`);
      }
    },
  };
  return fake;
}

/** A person's account at the stand-in for Clerk. */
export interface FakeUser {
  first: string;
  last: string;
  primary: string;
  emails: { id: string; address: string; verified: boolean; from: string[] }[];
  connections: { id: string; identification: string; provider: string; email: string; verified: boolean; back: string; error?: { code: string; message: string; long_message: string } }[];
  password: string | null;
  /** The person's other sessions, on other devices. */
  devices: { id: string; last_active_at: number; latest_activity: Record<string, string | null> }[];
  passkeys: { id: string; name: string; created_at: number; last_used_at: number | null; credential: string }[];
}

/**
 * A stand-in for the system's passkey dialog (Backend.passkey): it keeps the passkeys that it
 * made, and signs with the last one. A dialog with no passkey to sign with is one that the person
 * closes.
 */
export function fakeAuthenticator() {
  const held: string[] = [];
  const fake = {
    /** The person closes the dialog. */
    closes: false,
    /** The dialog signs another request than the one it was given, which Clerk refuses. */
    stale: false,
    asked: [] as string[],
    async ask({ ceremony, options }: { ceremony: "get" | "create"; options: string }): Promise<string | null> {
      fake.asked.push(ceremony);
      if (fake.closes) return null;
      const { challenge } = JSON.parse(options) as { challenge: string };
      const clientDataJSON = Buffer.from(JSON.stringify({ type: `webauthn.${ceremony}`, challenge: fake.stale ? "stale" : challenge })).toString("base64url");
      if (ceremony === "create") held.push(`credential-${held.length + 1}`);
      const id = held.at(-1);
      return id === undefined ? null : JSON.stringify({ type: "public-key", id, rawId: id, response: { clientDataJSON } });
    },
  };
  return fake;
}

/** What a test can put in the place of the stand-in's own: a sign-in service, and the relay the app counts as the one it was built for. */
export interface Instead {
  clerk?: ReturnType<typeof fakeClerk>;
  builtInRelay?: string;
  /** With it, the system can use a passkey. */
  passkeys?: ReturnType<typeof fakeAuthenticator>;
  /** What the program gives as the way back from a sign-in service. Null, the app's own address, when not set. */
  signInReturn?: string;
  /** Each tray that the app sets, newest last. */
  trays?: Tray[];
  /** Each problem that the window reports, newest last. */
  problems?: WindowProblem[];
}

/** The stand-in: the real client and the real relay, in the environment of one of a test's machines. */
export function standIn(env: Environment, how: Pick<Launch, "mode" | "section" | "action">, instead: Instead = {}): Backend {
  const home = env.MODELHUM_HOME ?? join(env.HOME ?? "", ".modelhum");
  const logs = join(home, "logs");
  const command = env.MODELHUM_BIN ? env.MODELHUM_BIN.split("\n") : [join(home, "bin", process.platform === "win32" ? "modelhum.exe" : "modelhum")];
  // As the app's run with --do has it: no address from a build, only a local ingest that MODELHUM_SENTRY_DSN names.
  const feedbackAddress = sentryAddress(env, null).dsn;
  const log = (line: string) => {
    mkdirSync(logs, { recursive: true });
    appendFileSync(join(logs, "app.log"), `${new Date().toISOString()} ${line.replace(/\s*\n\s*/g, " ")}\n`);
  };
  return {
    async launch() {
      return {
        version: "dev",
        builtInRelay: instead.builtInRelay ?? "https://relay.modelhum.com",
        platform: PLATFORM,
        relay: env.MODELHUM_RELAY ?? null,
        personToken: env.MODELHUM_APP_PERSON_TOKEN || null,
        canSendFeedback: feedbackAddress !== null,
        canUsePasskeys: instead.passkeys !== undefined,
        ...how,
      };
    },
    client(args, options = {}) {
      const environment: Environment = Object.fromEntries(Object.entries(env).filter(([name]) => !isAgentVariable(name)));
      // The app is no AI program, whatever started it.
      environment.MODELHUM_HARNESS = "none";
      environment.NODE_NO_WARNINGS = "1";
      environment.MODELHUM_SENTRY_DSN ??= "off";
      if (how.mode === "do") environment.MODELHUM_ONE_ACTION = "1";
      if (options.onlyFiles) environment.MODELHUM_SERVICE_DRY_RUN = "1";
      return new Promise<Output>((resolve) => {
        const child = spawn(command[0]!, [...command.slice(1), ...args], { env: environment as NodeJS.ProcessEnv, stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
        let out = "";
        let err = "";
        child.stdout!.setEncoding("utf8").on("data", (data) => (out += data));
        child.stderr!.setEncoding("utf8").on("data", (data) => (err += data));
        child.on("error", () => resolve({ code: 127, out: "", err: "", launched: false }));
        child.on("close", (code) => resolve({ code: code ?? 1, out, err, launched: true }));
        if (options.input !== undefined) child.stdin!.end(options.input);
      });
    },
    async http({ method, url, headers, body }) {
      const answer = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(20_000) });
      return { status: answer.status, body: await answer.text() };
    },
    async clerk(request) {
      if (!instead.clerk) throw new Error("this test has no stand-in for the sign-in service");
      return instead.clerk.ask(request);
    },
    async passkey(request) {
      if (!instead.passkeys) throw new Error("this test has no stand-in for the passkey dialog");
      return instead.passkeys.ask(request);
    },
    async clerkForget() {
      if (instead.clerk) instead.clerk.forgotten = true;
    },
    async signInReturn() {
      return instead.signInReturn ?? null;
    },
    async open(url) {
      // As the client does: the address goes to the file that stands in for the browser.
      if (env.MODELHUM_OPEN_FILE) appendFileSync(env.MODELHUM_OPEN_FILE, `${url}\n`);
    },
    async reveal() {},
    async log(line) {
      log(line);
    },
    async report(problem) {
      instead.problems?.push(problem);
      log(`window ${problem.kind}: ${problem.name}: ${problem.message}`.slice(0, 500));
    },
    // The envelope of the app's send_feedback, as far as test/ingest.ts reads it.
    async sendFeedback({ message, email }) {
      if (feedbackAddress === null) throw new Error("This Modelhum app has no address to send feedback to. Send your message by email to contact@shinkai.com.");
      const ingest = new URL(feedbackAddress);
      const project = ingest.pathname.split("/").at(-1)!;
      const id = randomUUID().replaceAll("-", "");
      const feedback = { message, ...(email.trim() === "" ? {} : { contact_email: email.trim() }) };
      const lines = [{ event_id: id }, { type: "feedback" }, { event_id: id, timestamp: Date.now() / 1000, platform: "native", type: "feedback", level: "info", contexts: { feedback } }];
      const answer = await fetch(`${ingest.origin}${ingest.pathname.slice(0, -project.length)}api/${project}/envelope/`, {
        method: "POST",
        headers: { "content-type": "application/x-sentry-envelope" },
        body: lines.map((line) => JSON.stringify(line)).join("\n"),
      });
      if (!answer.ok) throw new Error(`Sentry did not accept the message (HTTP status ${answer.status}). Try again later, or send your message by email to contact@shinkai.com.`);
    },
    async saveState(state) {
      mkdirSync(logs, { recursive: true });
      writeFileSync(join(logs, "app-state.json"), JSON.stringify({ ...state, pid: process.pid }, null, 2));
    },
    async tray(tray) {
      instead.trays?.push(tray);
    },
    async askForNotices() {},
    async noticesOff() {
      return false;
    },
    async openNoticeSettings() {},
    // As the app's own --notify does under test: the text goes to the file that stands in for the desktop.
    async notify(text) {
      if (!env.MODELHUM_NOTIFY_LOG) return false;
      appendFileSync(env.MODELHUM_NOTIFY_LOG, `${text}\n`);
      return true;
    },
    async told() {
      try {
        const ids = JSON.parse(readFileSync(join(home, "app-told-joins.json"), "utf8")) as unknown;
        return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
      } catch {
        return [];
      }
    },
    async keepTold(ids) {
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, "app-told-joins.json"), JSON.stringify(ids));
    },
    async savedRelay() {
      try {
        const value = JSON.parse(readFileSync(join(home, "app-relay.json"), "utf8")) as unknown;
        return typeof value === "string" && (value.startsWith("https://") || value.startsWith("http://")) ? value : null;
      } catch {
        return null;
      }
    },
    async saveRelay(relay) {
      const file = join(home, "app-relay.json");
      if (relay && (relay.startsWith("https://") || relay.startsWith("http://"))) {
        mkdirSync(home, { recursive: true });
        writeFileSync(file, JSON.stringify(relay));
      } else {
        rmSync(file, { force: true });
      }
    },
    // macOS has not been asked about a test's definition, so nothing switched it off.
    async loginItemOff() {
      return false;
    },
    async openLoginItems() {},
    async reopen() {},
    async finish() {},
    listen() {},
  };
}

/** Runs the app's model once, as `Modelhum --do <action> [<value>...]` does. */
export async function doInNode(env: Environment, action: string, values: string[]): Promise<Performed> {
  const model = new AppModel(standIn(env, { mode: "do", section: null, action: [action, ...values] }));
  // What the model saves on the way is written before this returns, as it is before the app exits.
  const result = await runOnce(model, action, values);
  await new Promise((resolve) => setImmediate(resolve));
  return result;
}

// ---- the window in a browser ----------------------------------------------------------------

const DIST = join(import.meta.dirname, "../app/dist");
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

/** Whether the window is built: (cd app && npm ci && npm run build). */
export const windowBuilt = (): boolean => existsSync(join(DIST, "index.html"));

export interface WindowServer {
  pageFor(backend: Backend): string;
  /**
   * The address of the window for one run: the environment of a test's machine, the section to
   * open on, and the action to do before it is drawn. The page reaches its stand-in by the run's
   * name in the address. With `instead` and the mode "window", the page is the window as a
   * person has it, with a stand-in for the sign-in service.
   */
  page(env: Environment, section: string | null, action: string[] | null, instead?: Instead, mode?: Launch["mode"]): string;
  close(): Promise<void>;
}

/** Serves the built window, and each run's stand-in at /backend/<run>/<what it asks>. */
export async function windowServer(): Promise<WindowServer> {
  const runs = new Map<string, Backend>();
  const pending = new Set<Promise<unknown>>();
  const server: Server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://window");
    const asked = /^\/backend\/([a-z0-9]+)\/([a-zA-Z]+)$/.exec(url.pathname);
    if (asked && request.method === "POST") {
      const backend = runs.get(asked[1]!) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>> | undefined;
      const what = asked[2]!;
      if (!backend || typeof backend[what] !== "function" || what === "listen") return response.writeHead(404).end();
      let body = "";
      let task: Promise<unknown> | undefined;
      try {
        for await (const piece of request) body += piece;
        task = backend[what](...(JSON.parse(body) as unknown[]));
        pending.add(task);
        const answer = await task;
        return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer ?? null));
      } catch (problem) {
        return response.writeHead(500, { "content-type": "text/plain" }).end(problem instanceof Error ? problem.message : String(problem));
      } finally {
        if (task) pending.delete(task);
      }
    }
    // A file of the built window, and nothing outside its folder.
    const file = normalize(join(DIST, url.pathname === "/" ? "index.html" : url.pathname));
    if (!file.startsWith(DIST + sep) || !existsSync(file) || !statSync(file).isFile()) return response.writeHead(404).end();
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" }).end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let next = 1;
  const pageFor = (backend: Backend) => {
    const run = `run${next++}`;
    runs.set(run, backend);
    return `${address}/?backend=${run}`;
  };
  return {
    pageFor,
    page(env, section, action, instead = {}, mode = "picture") {
      return pageFor(standIn(env, { mode, section, action }, instead));
    },
    async close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
      await Promise.allSettled(pending);
    },
  };
}
