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
 * A stand-in for Clerk's Frontend API, as far as the app's sign-in uses it (app/src/signin.ts):
 * what it offers, an emailed code, a service's page and the way back from it, passkeys, the
 * tokens of a session, and signing out. It is this project's reading of that API, so it checks the app's own
 * steps and their order, and not Clerk. The tokens it gives are signed as fake-clerk.ts signs
 * them, which the tests' relay takes for a signed-in person.
 */
export function fakeClerk(people: Record<string, string> = {}) {
  /** The code that the stand-in "emails". */
  const CODE = "424242";
  let session: { id: string; email: string } | null = null;
  let next = 1;
  const attempts = new Map<string, { email: string; service: boolean }>();
  /** The passkeys that Clerk verified, by the credential's id, and those that it is still waiting for. */
  const passkeys = new Map<string, string>();
  const unmade = new Set<string>();
  const challenge = () => Buffer.from(`challenge-${next++}`).toString("base64url");
  let asked = "";
  /** The credential, when its client data answers the request for `ceremony` that was made last. */
  const answering = (credential: string | undefined, ceremony: "get" | "create"): { id: string } | null => {
    const read = JSON.parse(credential ?? "null") as { id: string; response: { clientDataJSON: string } } | null;
    const data = read && (JSON.parse(Buffer.from(read.response.clientDataJSON, "base64url").toString()) as { type: string; challenge: string });
    return data?.type === `webauthn.${ceremony}` && data.challenge === asked ? read : null;
  };
  const client = () => ({ object: "client", id: "client_1", sessions: session ? [{ id: session.id, status: "active" }] : [], last_active_session_id: session?.id ?? null });
  const answer = (response: object): HttpAnswer => ({ status: 200, body: JSON.stringify({ response, client: client() }) });
  const refuse = (status: number, code: string, message: string): HttpAnswer => ({ status, body: JSON.stringify({ errors: [{ code, message, long_message: message }] }) });
  const begin = (email: string) => {
    session = { id: `sess_${next++}`, email };
    return session.id;
  };
  const fake = {
    CODE,
    /** Every request the app made, as "METHOD path". */
    asked: [] as string[],
    /** Whether the app was told to forget the client's token, as at sign-out. */
    forgotten: false,
    /** Whether Clerk wants a new sign-in before it adds a passkey. */
    reverify: false,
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
      switch (route) {
        case "GET /environment":
          return {
            status: 200,
            body: JSON.stringify({
              user_settings: { social: { oauth_google: { enabled: true }, oauth_github: { enabled: true }, oauth_discord: { enabled: false } }, attributes: { passkey: { enabled: true, used_for_first_factor: true } } },
              display_config: { user_profile_url: "https://accounts.service.test/user" },
            }),
          };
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
            const email = passkeys.get(answering(form.public_key_credential, "get")?.id ?? "");
            if (email === undefined) return refuse(422, "passkey_not_registered", "No account has that passkey.");
            return answer({ id: attempt, status: "complete", created_session_id: begin(email) });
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
        case "POST /me/passkeys": {
          if (!session || query._clerk_session_id !== session.id) return refuse(401, "session_not_found", "This session has ended.");
          if (fake.reverify) return refuse(403, "session_reverification_required", "Verify again.");
          const id = `idn_${next++}`;
          unmade.add(id);
          asked = challenge();
          return answer({ id, verification: { status: "unverified", nonce: JSON.stringify({ challenge: asked, rp: { id: "clerk.modelhum.test" }, user: { id: "dXNlcg", name: session.email } }) } });
        }
        case "POST /me/passkeys/idn_ID/attempt_verification": {
          const id = path.split("/")[3]!;
          const credential = answering(form.public_key_credential, "create");
          if (!session || !unmade.has(id) || !credential) return refuse(422, "passkey_verification_failed", "That passkey was not accepted.");
          unmade.delete(id);
          passkeys.set(credential.id, session.email);
          return answer({ id, verification: { status: "verified" } });
        }
        case "POST /me/passkeys/idn_ID":
          if (query._method !== "DELETE" || !unmade.delete(path.split("/")[3]!)) return refuse(404, "resource_not_found", "No such passkey.");
          return answer({ deleted: true });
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
    asked: [] as string[],
    async ask({ ceremony, options }: { ceremony: "get" | "create"; options: string }): Promise<string | null> {
      fake.asked.push(ceremony);
      if (fake.closes) return null;
      const { challenge } = JSON.parse(options) as { challenge: string };
      const clientDataJSON = Buffer.from(JSON.stringify({ type: `webauthn.${ceremony}`, challenge })).toString("base64url");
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
