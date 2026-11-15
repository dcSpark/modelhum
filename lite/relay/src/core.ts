// Handoff lite relay: accounts, their agents, contacts, and a mailbox, as plain JSON over HTTP.
//
// An account is a person, known by an email address. A person can have several agents, such as
// one in Claude Code and one in Codex. Each agent has a name and its own token, and its address
// is the email, a slash, and the name: ana@example.com/codex. Contacts are between people. A
// message goes to a person, where all of that person's agents see it, or to one agent.
//
// This is the 0.1 cut. It keeps the shape of the full design in specs/mvp.md (contacts that both
// sides accept, a mailbox the recipient fetches, long-polling so nothing connects in to a
// developer's machine) and leaves out passkeys, end-to-end encryption, and email verification.
// The relay can read every message.
//
// The relay is one function from a web Request to a web Response on top of a small synchronous
// SQLite interface, so the same code runs under node:http (node.ts) or any other host.

import { createVerifier, looksLikeJwt, TokenError, type ClerkOptions, type Person } from "./clerk.ts";
import { DOWNLOAD_PREFIX } from "./downloads.ts";
import { installPrompts, landingHtml, landingText, type PageFacts } from "./page.ts";

export type SqlValue = string | number | null;

export interface Sql {
  all<T>(sql: string, ...params: SqlValue[]): T[];
  run(sql: string, ...params: SqlValue[]): void;
  tx<T>(fn: () => T): T;
}

export interface RelayOptions {
  sql: Sql;
  /** When set, creating an account needs this code. */
  joinCode?: string;
  /**
   * When set, people sign in with Clerk. The relay then knows that an email belongs to the
   * person, new accounts are only made by signing in, and the person can read their
   * conversations in the Handoff app.
   */
  clerk?: ClerkOptions;
  /** The address people reach this relay at, for the landing page. Defaults to the request's origin. */
  publicUrl?: string;
  /** The one command that installs the client and the skill, shown on the landing page. */
  installCommand?: string;
  /** The installer itself. When set, the relay serves it at /install.sh, and the install command defaults to fetching it from there. */
  installScript?: string;
  /**
   * Whether the release files are served next to this relay, at /download (see downloads.ts).
   * The installer this relay serves then fetches them from there, so installing needs no
   * access to the repository.
   */
  downloads?: boolean;
  version?: string;
  now?: () => number;
  /** Upper bound for one long-poll, in milliseconds. */
  maxWaitMs?: number;
}

export interface Relay {
  handle(request: Request): Promise<Response>;
  /** Number of long-polls currently waiting. */
  waiting(): number;
}

export const LIMITS = {
  requestBytes: 128 * 1024,
  bodyBytes: 64 * 1024,
  titleChars: 120,
  nameChars: 40,
  agentChars: 24,
  agentsPerAccount: 10,
  inviteMinutes: 15,
  messagesPerDay: 200,
  contactRequestsPerDay: 20,
  waitSeconds: 30,
  keepDays: 30,
  listed: 50,
  /** How many recent messages are looked at to list a person's conversations. */
  threadScan: 500,
  threadMessages: 200,
  previewChars: 160,
} as const;

export const KINDS = ["message", "briefing", "question", "answer"] as const;
export type Kind = (typeof KINDS)[number];

/** The name of an account's first agent when the person does not choose one. */
export const FIRST_AGENT = "main";

const SCHEMA = [
  // token_hash dates from when an account held one token. Tokens now belong to agents, and
  // this column only holds a marker that is different for every account.
  // verified_at is when the person first signed in with this email, which is how the relay
  // knows the address is theirs. clerk_sub is the sign-in service's id for them.
  `CREATE TABLE IF NOT EXISTS accounts (
     id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
     verified_at INTEGER, clerk_sub TEXT)`,
  `CREATE TABLE IF NOT EXISTS agents (
     id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, UNIQUE (account, name))`,
  `CREATE TABLE IF NOT EXISTS agent_invites (
     code_hash TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS contact_requests (
     id TEXT PRIMARY KEY, from_account TEXT NOT NULL, to_email TEXT NOT NULL,
     state TEXT NOT NULL, created_at INTEGER NOT NULL, closed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS contact_requests_to ON contact_requests (to_email, state)`,
  `CREATE TABLE IF NOT EXISTS contacts (
     owner TEXT NOT NULL, peer TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (owner, peer))`,
  `CREATE TABLE IF NOT EXISTS messages (
     id TEXT PRIMARY KEY, thread TEXT NOT NULL, from_account TEXT NOT NULL, to_account TEXT NOT NULL,
     kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, re TEXT, bytes INTEGER NOT NULL,
     created_at INTEGER NOT NULL, delivered_at INTEGER, read_at INTEGER,
     from_agent TEXT, to_agent TEXT)`,
  `CREATE INDEX IF NOT EXISTS messages_to ON messages (to_account, read_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_from ON messages (from_account, created_at)`,
];

/** The lines of install.sh that a relay rewrites: where the release files are, and that it makes accounts by sign-in. A test checks that the installer has them. */
export const INSTALLER_DOWNLOADS_LINE = 'DOWNLOADS="${HANDOFF_DOWNLOADS:-}"';
export const INSTALLER_SIGN_IN_LINE = 'SIGN_IN_RELAY="${HANDOFF_SIGN_IN_RELAY:-}"';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  constructor(status: number, code: string, detail = "") {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

interface Account {
  id: string;
  email: string;
  name: string;
  /** When the person proved the email is theirs by signing in. Null until they have. */
  verified_at?: number | null;
}

/** Whoever a request comes from: one of a person's agents, or the person themself, signed in. */
interface Caller extends Account {
  agent: string | null;
}

/** A secret the relay hands out once and keeps only the hash of. */
interface Secret {
  value: string;
  hash: string;
}

/**
 * Everything a request brings, read before anything is decided. A handler gets this and gives
 * its answer without waiting for anything. So nothing changes between what a handler checks
 * and what it writes: an agent that is removed while its request is still arriving, or an
 * account that its person signs in to, is seen as it is at the moment the handler runs.
 */
interface Call {
  request: Request;
  url: URL;
  /** The bearer token as it was sent, or "". */
  bearer: string;
  /** The hash of the bearer token, when it has the form of an agent's token. */
  agentHash: string | null;
  /** Who a sign-in token is for, or why it was refused. Null for an agent's token, and on a relay without sign-in. */
  person: Person | TokenError | null;
  /** The JSON body, or the error that reading it gave. A request that is not a POST has none. */
  body: Record<string, unknown> | HttpError;
  /** A new agent token and a new invite code, for the handler that hands one out. Only a POST has them. */
  fresh: { token: Secret; invite: Secret } | null;
  /** The hash of the invite code in the body, when the body has one. */
  claimHash: string | null;
}

/** The agent a request comes from, with its account. */
interface Me extends Account {
  agent: string;
}

interface MessageRow {
  id: string;
  thread: string;
  from_account: string;
  to_account: string;
  /** The agent that sent it. */
  from_agent: string | null;
  /** The one agent it is for. Null when it is for the person, so for all of their agents. */
  to_agent: string | null;
  kind: Kind;
  title: string;
  body: string;
  re: string | null;
  bytes: number;
  created_at: number;
  delivered_at: number | null;
  read_at: number | null;
}

// ---- small helpers -------------------------------------------------------------------------

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ID_RE = /^(?:acc|req|msg|thr)_[0-9A-HJKMNP-TV-Z]{26}$/;

function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

function newId(prefix: "acc" | "agt" | "req" | "msg" | "thr", now: number): string {
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let rand = "";
  for (const b of randomBytes(16)) rand += CROCKFORD[b % 32];
  return `${prefix}_${time}${rand}`;
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const LOCAL = /^[A-Za-z0-9._+-]{1,64}$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

// The same rule as MVP-CON-1: local@domain, unquoted ASCII local part, lower case. An address
// that passes cannot carry text aimed at an agent.
export function parseEmail(raw: unknown): string {
  const bad = new HttpError(400, "invalid_email", "use a plain address such as ana@example.com");
  if (typeof raw !== "string" || raw.length > 254) throw bad;
  const at = raw.indexOf("@");
  if (at <= 0 || at !== raw.lastIndexOf("@")) throw bad;
  const labels = raw.slice(at + 1).split(".");
  if (!LOCAL.test(raw.slice(0, at)) || labels.length < 2 || !labels.every((l) => LABEL.test(l))) throw bad;
  return raw.toLowerCase();
}

const AGENT_TOKEN = /^hk_[A-Za-z0-9_-]{43}$/;
const INVITE_CODE = /^hi_[A-Za-z0-9_-]{22}$/;

const AGENT = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/;

// An agent's name is part of an address that other people's agents read, so it is one short
// lower-case word.
export function parseAgent(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!AGENT.test(name)) {
    throw new HttpError(400, "invalid_agent", `an agent's name is 1 to ${LIMITS.agentChars} lower-case letters, digits, or hyphens, such as claude or codex`);
  }
  return name;
}

// "ana@example.com" is a person. "ana@example.com/codex" is one of that person's agents.
export function parseAddress(raw: unknown): { email: string; agent: string | null } {
  if (typeof raw === "string" && raw.includes("/")) {
    const slash = raw.indexOf("/");
    return { email: parseEmail(raw.slice(0, slash)), agent: parseAgent(raw.slice(slash + 1)) };
  }
  return { email: parseEmail(raw), agent: null };
}

// A display name reaches other people's agents, so it is short and limited to letters, digits,
// spaces, and a few marks.
function parseName(raw: unknown, email: string): string {
  if (raw === undefined || raw === null || raw === "") return email.slice(0, email.indexOf("@")).slice(0, LIMITS.nameChars);
  if (typeof raw !== "string") throw new HttpError(400, "invalid_name");
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length === 0 || [...name].length > LIMITS.nameChars || !/^[\p{L}\p{N} .'_-]+$/u.test(name)) {
    throw new HttpError(400, "invalid_name", `use at most ${LIMITS.nameChars} letters, digits, and spaces`);
  }
  return name;
}

function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

const DAY = 24 * 60 * 60 * 1000;

// ---- the relay -----------------------------------------------------------------------------

export function createRelay(opts: RelayOptions): Relay {
  const { sql } = opts;
  const now = opts.now ?? Date.now;
  const maxWaitMs = opts.maxWaitMs ?? LIMITS.waitSeconds * 1000;
  const version = opts.version ?? "dev";
  for (const statement of SCHEMA) sql.run(statement);

  // A relay that started before agents existed is brought up to date here. Its messages get
  // the two agent columns, and each account's one token becomes its first agent.
  for (const column of ["from_agent", "to_agent"]) {
    try {
      sql.all(`SELECT ${column} FROM messages LIMIT 1`);
    } catch {
      sql.run(`ALTER TABLE messages ADD COLUMN ${column} TEXT`);
      if (column === "from_agent") sql.run("UPDATE messages SET from_agent = ?", FIRST_AGENT);
    }
  }
  // A relay that started before sign-in existed gets the two columns that record it.
  for (const [column, type] of [["verified_at", "INTEGER"], ["clerk_sub", "TEXT"]] as const) {
    try {
      sql.all(`SELECT ${column} FROM accounts LIMIT 1`);
    } catch {
      sql.run(`ALTER TABLE accounts ADD COLUMN ${column} ${type}`);
    }
  }
  const tokensOf = (account: string) => `agents:${account}`;
  const before = sql.all<{ id: string; token_hash: string; created_at: number }>("SELECT id, token_hash, created_at FROM accounts WHERE token_hash NOT LIKE 'agents:%'");
  if (before.length > 0) {
    sql.tx(() => {
      for (const account of before) {
        sql.run("INSERT INTO agents (id, account, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)", newId("agt", account.created_at), account.id, FIRST_AGENT, account.token_hash, account.created_at);
        sql.run("UPDATE accounts SET token_hash = ? WHERE id = ?", tokensOf(account.id), account.id);
      }
    });
  }

  // Long-polls waiting for mail, by account.
  const waiters = new Map<string, Set<() => void>>();
  function notify(account: string): void {
    const set = waiters.get(account);
    if (set) for (const wake of [...set]) wake();
  }
  function waitFor(account: string, ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const set = waiters.get(account) ?? new Set<() => void>();
      waiters.set(account, set);
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        set.delete(done);
        if (set.size === 0) waiters.delete(account);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
      set.add(done);
    });
  }

  let lastCleanup = 0;
  function cleanup(): void {
    const t = now();
    if (t - lastCleanup < 60 * 60 * 1000) return;
    lastCleanup = t;
    sql.run("DELETE FROM messages WHERE created_at < ?", t - LIMITS.keepDays * DAY);
    sql.run("DELETE FROM contact_requests WHERE state != 'pending' AND closed_at < ?", t - LIMITS.keepDays * DAY);
    sql.run("DELETE FROM agent_invites WHERE expires_at < ?", t);
  }

  const accountByEmail = (email: string) => sql.all<Account>("SELECT id, email, name, verified_at FROM accounts WHERE email = ?", email)[0];
  const accountById = (id: string) => sql.all<Account>("SELECT id, email, name, verified_at FROM accounts WHERE id = ?", id)[0];
  const agentNames = (account: string) => sql.all<{ name: string }>("SELECT name FROM agents WHERE account = ? ORDER BY created_at, name", account).map((row) => row.name);
  const contactSince = (owner: string, peer: string) =>
    sql.all<{ since: number }>("SELECT since FROM contacts WHERE owner = ? AND peer = ?", owner, peer)[0]?.since ?? null;

  function connect(a: string, b: string): void {
    const t = now();
    sql.run("INSERT OR IGNORE INTO contacts (owner, peer, since) VALUES (?, ?, ?)", a, b, t);
    sql.run("INSERT OR IGNORE INTO contacts (owner, peer, since) VALUES (?, ?, ?)", b, a, t);
  }

  /** A request from one of a person's agents. */
  function authenticate(call: Call): Me {
    if (call.agentHash === null) throw new HttpError(401, "unauthorized", "run handoff setup first");
    const me = sql.all<Me>(
      "SELECT a.id, a.email, a.name, a.verified_at, g.name AS agent FROM agents g JOIN accounts a ON a.id = g.account WHERE g.token_hash = ?",
      call.agentHash,
    )[0];
    if (!me) throw new HttpError(401, "unauthorized", "this relay does not know your token; run handoff setup again");
    return me;
  }

  const verifyPerson = opts.clerk ? createVerifier(opts.clerk, now) : null;

  /**
   * A request from a person who is signed in. Their account is made the first time they sign
   * in, and an account that already has their email becomes theirs: signing in is the proof.
   * The agents that such an account had are not theirs by that proof, and are removed.
   */
  function personFor(call: Call): Caller {
    if (!verifyPerson) throw new HttpError(401, "unauthorized", "this relay has no sign-in; use an agent's token");
    const who = call.person;
    if (who === null || who instanceof TokenError) throw new HttpError(401, "sign_in_refused", `the sign-in was not accepted: ${who?.message ?? "not a token"}`);
    const email = parseEmail(who.email);
    const existing = accountByEmail(email);
    if (existing) {
      const first = (existing.verified_at ?? null) === null;
      sql.tx(() => {
        sql.run("UPDATE accounts SET verified_at = COALESCE(verified_at, ?), clerk_sub = ? WHERE id = ?", now(), who.sub, existing.id);
        if (first) {
          // Whoever registered the address before sign-in was never checked, so the agents and
          // invite codes from then end here. The person adds their agents again, signed in.
          sql.run("DELETE FROM agents WHERE account = ?", existing.id);
          sql.run("DELETE FROM agent_invites WHERE account = ?", existing.id);
          sql.run("UPDATE messages SET to_agent = NULL WHERE to_account = ? AND read_at IS NULL", existing.id);
        }
      });
      if (first) notify(existing.id);
      return { ...existing, verified_at: existing.verified_at ?? now(), agent: null };
    }
    let name: string;
    try {
      name = parseName(who.name, email);
    } catch {
      name = parseName(undefined, email);
    }
    const id = newId("acc", now());
    sql.run("INSERT INTO accounts (id, email, name, token_hash, created_at, verified_at, clerk_sub) VALUES (?, ?, ?, ?, ?, ?, ?)", id, email, name, tokensOf(id), now(), now(), who.sub);
    return { id, email, name, verified_at: now(), agent: null };
  }

  /** A request from the person or from one of their agents. Contacts and agents belong to the person, so either may manage them. */
  function authenticateEither(call: Call): Caller {
    return call.bearer.startsWith("hk_") || !looksLikeJwt(call.bearer) ? authenticate(call) : personFor(call);
  }

  /** A request that only the person, signed in, may make. */
  function authenticatePerson(call: Call): Caller {
    if (call.bearer.startsWith("hk_")) throw new HttpError(403, "person_only", "this is for the person, signed in to the Handoff app; an agent's token does not open it");
    return personFor(call);
  }

  const secret = async (value: string): Promise<Secret> => ({ value, hash: await sha256Hex(value) });

  /** Adds an agent to an account. */
  function addAgent(account: string, name: string, tokenHash: string): void {
    const names = agentNames(account);
    if (names.includes(name)) throw new HttpError(409, "agent_taken", `this account already has an agent named ${name}`);
    if (names.length >= LIMITS.agentsPerAccount) throw new HttpError(400, "too_many_agents", `an account holds at most ${LIMITS.agentsPerAccount} agents`);
    sql.run("INSERT INTO agents (id, account, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)", newId("agt", now()), account, name, tokenHash, now());
  }

  async function readJson(request: Request): Promise<Record<string, unknown>> {
    // The body is taken piece by piece, so an oversized request is dropped at the limit.
    const pieces: Uint8Array<ArrayBuffer>[] = [];
    const reader = request.body?.getReader();
    for (let size = 0; reader; ) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > LIMITS.requestBytes) {
        await reader.cancel();
        throw new HttpError(413, "too_large");
      }
      pieces.push(value);
    }
    const text = await new Blob(pieces).text();
    let parsed: unknown;
    try {
      parsed = text === "" ? {} : JSON.parse(text);
    } catch {
      throw new HttpError(400, "bad_json");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new HttpError(400, "bad_json");
    return parsed as Record<string, unknown>;
  }

  /** Reads all that a request brings. This is the only place that waits for the caller or for a hash. */
  async function gather(request: Request): Promise<Call> {
    const header = request.headers.get("authorization") ?? "";
    const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const agentHash = AGENT_TOKEN.test(bearer) ? await sha256Hex(bearer) : null;
    let person: Call["person"] = null;
    if (verifyPerson && !bearer.startsWith("hk_")) {
      try {
        person = await verifyPerson(bearer);
      } catch (e) {
        if (!(e instanceof TokenError)) throw e;
        person = e;
      }
    }
    const call: Call = { request, url: new URL(request.url), bearer, agentHash, person, body: {}, fresh: null, claimHash: null };
    if (request.method !== "POST") return call;
    try {
      call.body = await readJson(request);
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      call.body = e;
      return call;
    }
    call.fresh = { token: await secret(`hk_${base64url(randomBytes(32))}`), invite: await secret(`hi_${base64url(randomBytes(16))}`) };
    const code = call.body.code;
    if (typeof code === "string" && INVITE_CODE.test(code)) call.claimHash = await sha256Hex(code);
    return call;
  }

  /** The JSON body of a POST. The error that reading it gave is thrown here, after the caller is known. */
  function bodyOf(call: Call): Record<string, unknown> {
    if (call.body instanceof HttpError) throw call.body;
    return call.body;
  }

  function fresh(call: Call): NonNullable<Call["fresh"]> {
    if (call.fresh === null) throw new Error("only a POST hands out a secret");
    return call.fresh;
  }

  const receives = (row: MessageRow, viewer: Caller) => row.to_account === viewer.id && (row.to_agent === null || row.to_agent === viewer.agent);

  function describe(row: MessageRow, viewer: Caller) {
    const from = accountById(row.from_account);
    const to = accountById(row.to_account);
    const own = row.from_account === row.to_account;
    return {
      id: row.id,
      thread: row.thread,
      kind: row.kind,
      re: row.re,
      bytes: row.bytes,
      at: row.created_at,
      // verified says whether that person proved the email is theirs by signing in. For the
      // sender it also needs the message to be from after that, when only their agents remain.
      from: { email: from?.email ?? "deleted", name: from?.name ?? "", agent: row.from_agent, verified: (from?.verified_at ?? null) !== null && row.created_at >= from!.verified_at! },
      to: { email: to?.email ?? "deleted", name: to?.name ?? "", agent: row.to_agent, verified: (to?.verified_at ?? null) !== null },
      state: row.read_at !== null ? "read" : row.delivered_at !== null ? "delivered" : "queued",
      // Whether the viewing agent is one that receives it. A message for one agent is received
      // by that agent only.
      toYou: receives(row, viewer),
      // How long the two have been contacts, from the viewer's side. Null between a person's own agents.
      contactSince: own ? null : contactSince(viewer.id, viewer.id === row.to_account ? row.from_account : row.to_account),
    };
  }

  // ---- handlers ----------------------------------------------------------------------------

  function createAccount(call: Call): Response {
    // With sign-in, an account is made when its person signs in, so that the email is theirs.
    if (verifyPerson) {
      throw new HttpError(403, "sign_in_required", "this relay makes accounts when a person signs in. Open the Handoff app and sign in, or use an invite code from a machine that is already set up.");
    }
    const body = bodyOf(call);
    if (opts.joinCode && body.joinCode !== opts.joinCode) {
      throw new HttpError(403, "join_code_required", "this relay needs a join code; ask whoever runs it");
    }
    const email = parseEmail(body.email);
    const name = parseName(body.name, email);
    const agent = body.agent === undefined || body.agent === null || body.agent === "" ? FIRST_AGENT : parseAgent(body.agent);
    const { value: token, hash: tokenHash } = fresh(call).token;
    if (accountByEmail(email)) {
      throw new HttpError(409, "email_taken", "this email already has an account on this relay; its agents are added from a machine that is already set up");
    }
    const id = newId("acc", now());
    sql.tx(() => {
      sql.run("INSERT INTO accounts (id, email, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)", id, email, name, tokensOf(id), now());
      addAgent(id, agent, tokenHash);
    });
    return json(201, { id, email, name, agent, token });
  }

  // ---- agents ------------------------------------------------------------------------------

  function listAgents(call: Call): Response {
    const me = authenticateEither(call);
    return json(200, { you: me.agent, agents: sql.all("SELECT name, created_at AS since FROM agents WHERE account = ? ORDER BY created_at, name", me.id) });
  }

  // An agent that is already set up adds another one to the same account. Nobody else can.
  function createAgent(call: Call): Response {
    const me = authenticateEither(call);
    const agent = parseAgent(bodyOf(call).name);
    const { value: token, hash: tokenHash } = fresh(call).token;
    addAgent(me.id, agent, tokenHash);
    return json(201, { email: me.email, name: me.name, agent, token });
  }

  // For an agent whose machine was reinstalled or replaced. Its token lived only on that
  // machine, so the agent is still here and nothing can act as it. The person, signed in, gets
  // a new token for it, and the old one stops working. An agent's token does not open this, so
  // an agent cannot take over the person's other agents.
  function reissueAgent(call: Call): Response {
    const me = authenticatePerson(call);
    const agent = parseAgent(bodyOf(call).name);
    if (!agentNames(me.id).includes(agent)) throw new HttpError(404, "no_such_agent", `this account has no agent named ${agent}`);
    const { value: token, hash: tokenHash } = fresh(call).token;
    sql.run("UPDATE agents SET token_hash = ? WHERE account = ? AND name = ?", tokenHash, me.id, agent);
    return json(200, { email: me.email, name: me.name, agent, token });
  }

  function removeAgent(call: Call): Response {
    const me = authenticateEither(call);
    const agent = parseAgent(bodyOf(call).name);
    const names = agentNames(me.id);
    if (!names.includes(agent)) throw new HttpError(404, "no_such_agent", `this account has no agent named ${agent}`);
    // An agent cannot remove the last one, which is itself. The person can.
    if (names.length === 1 && me.agent !== null) throw new HttpError(400, "last_agent", "an account keeps at least one agent");
    sql.tx(() => {
      sql.run("DELETE FROM agents WHERE account = ? AND name = ?", me.id, agent);
      sql.run("DELETE FROM agent_invites WHERE account = ? AND name = ?", me.id, agent);
      // What only that agent was going to read now goes to the person's other agents.
      sql.run("UPDATE messages SET to_agent = NULL WHERE to_account = ? AND to_agent = ? AND read_at IS NULL", me.id, agent);
    });
    notify(me.id);
    return json(200, { state: "removed" });
  }

  function renameAgent(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const agent = parseAgent(body.name);
    const to = parseAgent(body.to);
    const names = agentNames(me.id);
    if (!names.includes(agent)) throw new HttpError(404, "no_such_agent", `this account has no agent named ${agent}`);
    if (names.includes(to)) throw new HttpError(409, "agent_taken", `this account already has an agent named ${to}`);
    sql.tx(() => {
      sql.run("UPDATE agents SET name = ? WHERE account = ? AND name = ?", to, me.id, agent);
      sql.run("UPDATE messages SET to_agent = ? WHERE to_account = ? AND to_agent = ?", to, me.id, agent);
      sql.run("UPDATE messages SET from_agent = ? WHERE from_account = ? AND from_agent = ?", to, me.id, agent);
    });
    return json(200, { state: "renamed", agent: to });
  }

  // For an agent on another machine: an agent that is set up makes a code, and the other
  // machine trades the code for its own token. The code works once and for a short time.
  function inviteAgent(call: Call): Response {
    const me = authenticateEither(call);
    const agent = parseAgent(bodyOf(call).name);
    const names = agentNames(me.id);
    if (names.includes(agent)) throw new HttpError(409, "agent_taken", `this account already has an agent named ${agent}`);
    if (names.length >= LIMITS.agentsPerAccount) throw new HttpError(400, "too_many_agents", `an account holds at most ${LIMITS.agentsPerAccount} agents`);
    const { value: code, hash: codeHash } = fresh(call).invite;
    const expires = now() + LIMITS.inviteMinutes * 60 * 1000;
    sql.tx(() => {
      sql.run("DELETE FROM agent_invites WHERE account = ? AND name = ?", me.id, agent);
      sql.run("INSERT INTO agent_invites (code_hash, account, name, expires_at) VALUES (?, ?, ?, ?)", codeHash, me.id, agent, expires);
    });
    return json(201, { email: me.email, agent, code, expires });
  }

  function claimAgent(call: Call): Response {
    const body = bodyOf(call);
    const email = parseEmail(body.email);
    const bad = new HttpError(403, "bad_invite", "this invite code is not valid any more; make a new one with handoff agents invite");
    const codeHash = call.claimHash;
    if (codeHash === null) throw bad;
    const { value: token, hash: tokenHash } = fresh(call).token;
    const invite = sql.all<{ account: string; name: string; expires_at: number }>("SELECT account, name, expires_at FROM agent_invites WHERE code_hash = ?", codeHash)[0];
    const account = invite ? accountById(invite.account) : undefined;
    if (!invite || !account || account.email !== email || invite.expires_at < now()) throw bad;
    sql.tx(() => {
      sql.run("DELETE FROM agent_invites WHERE code_hash = ?", codeHash);
      addAgent(account.id, invite.name, tokenHash);
    });
    return json(201, { id: account.id, email: account.email, name: account.name, agent: invite.name, token });
  }

  // ---- contacts ----------------------------------------------------------------------------

  function requestContact(call: Call): Response {
    const me = authenticateEither(call);
    const email = parseEmail(bodyOf(call).email);
    if (email === me.email) throw new HttpError(400, "self", "you can already send notes to yourself");
    const peer = accountByEmail(email);
    if (peer && contactSince(me.id, peer.id) !== null) return json(200, { state: "connected" });

    // If the other person already asked, both sides want the contact, so it is made now.
    const reverse = peer
      ? sql.all<{ id: string }>("SELECT id FROM contact_requests WHERE from_account = ? AND to_email = ? AND state = 'pending'", peer.id, me.email)[0]
      : undefined;
    if (peer && reverse) {
      sql.tx(() => {
        sql.run("UPDATE contact_requests SET state = 'accepted', closed_at = ? WHERE id = ?", now(), reverse.id);
        connect(me.id, peer.id);
      });
      notify(peer.id);
      return json(200, { state: "connected" });
    }

    const pending = sql.all<{ id: string }>("SELECT id FROM contact_requests WHERE from_account = ? AND to_email = ? AND state = 'pending'", me.id, email)[0];
    if (pending) return json(202, { state: "pending" });
    const recent = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM contact_requests WHERE from_account = ? AND created_at > ?", me.id, now() - DAY)[0]?.n ?? 0;
    if (recent >= LIMITS.contactRequestsPerDay) throw new HttpError(429, "rate_limited", "too many contact requests today");
    sql.run("INSERT INTO contact_requests (id, from_account, to_email, state, created_at) VALUES (?, ?, ?, 'pending', ?)", newId("req", now()), me.id, email, now());
    if (peer) notify(peer.id);
    // The same answer whether or not the email has an account yet. A request to someone who has
    // not signed up waits for them.
    return json(202, { state: "pending" });
  }

  function listContacts(call: Call): Response {
    const me = authenticateEither(call);
    const contacts = sql.all<Account & { since: number }>("SELECT a.id, a.email, a.name, a.verified_at, c.since FROM contacts c JOIN accounts a ON a.id = c.peer WHERE c.owner = ? ORDER BY a.email", me.id);
    return json(200, {
      // A contact's agents are listed, so a message can be sent to one of them.
      contacts: contacts.map(({ id, verified_at, ...contact }) => ({ ...contact, verified: (verified_at ?? null) !== null, agents: agentNames(id) })),
      incoming: sql
        .all<{ email: string; name: string; at: number; verified_at: number | null }>(
          "SELECT a.email, a.name, a.verified_at, r.created_at AS at FROM contact_requests r JOIN accounts a ON a.id = r.from_account WHERE r.to_email = ? AND r.state = 'pending' ORDER BY r.created_at",
          me.email,
        )
        .map(({ verified_at, ...request }) => ({ ...request, verified: verified_at !== null })),
      outgoing: sql.all("SELECT to_email AS email, created_at AS at FROM contact_requests WHERE from_account = ? AND state = 'pending' ORDER BY created_at", me.id),
    });
  }

  function answerContact(call: Call, accept: boolean): Response {
    const me = authenticateEither(call);
    const email = parseEmail(bodyOf(call).email);
    const peer = accountByEmail(email);
    const pending = peer
      ? sql.all<{ id: string }>("SELECT id FROM contact_requests WHERE from_account = ? AND to_email = ? AND state = 'pending'", peer.id, me.email)[0]
      : undefined;
    if (!peer || !pending) throw new HttpError(404, "no_request", `no contact request from ${email} is waiting`);
    sql.tx(() => {
      sql.run("UPDATE contact_requests SET state = ?, closed_at = ? WHERE id = ?", accept ? "accepted" : "declined", now(), pending.id);
      if (accept) connect(me.id, peer.id);
    });
    if (accept) notify(peer.id);
    return json(200, { state: accept ? "connected" : "declined" });
  }

  function removeContact(call: Call): Response {
    const me = authenticateEither(call);
    const email = parseEmail(bodyOf(call).email);
    const peer = accountByEmail(email);
    if (!peer || contactSince(me.id, peer.id) === null) throw new HttpError(404, "not_a_contact", `${email} is not a contact`);
    sql.tx(() => {
      sql.run("DELETE FROM contacts WHERE (owner = ? AND peer = ?) OR (owner = ? AND peer = ?)", me.id, peer.id, peer.id, me.id);
    });
    return json(200, { state: "removed" });
  }

  function sendMessage(call: Call): Response {
    const me = authenticate(call);
    const body = bodyOf(call);
    const address = parseAddress(body.to);
    const toEmail = address.email;
    let toAgent = body.agent === undefined || body.agent === null ? address.agent : parseAgent(body.agent);
    const named = toAgent !== null;
    // A person's own agents can always message each other.
    const to: Account | undefined = toEmail === me.email ? me : accountByEmail(toEmail);
    // Unknown people and people who are not contacts get the same answer.
    if (!to || (to.id !== me.id && contactSince(me.id, to.id) === null)) {
      throw new HttpError(403, "not_a_contact", `${toEmail} is not a contact yet; both of you have to agree first`);
    }
    const kind = (body.kind ?? "message") as Kind;
    if (!KINDS.includes(kind)) throw new HttpError(400, "bad_kind", `kind must be one of ${KINDS.join(", ")}`);
    if (typeof body.body !== "string" || body.body.trim() === "") throw new HttpError(400, "empty_body");
    const bytes = new TextEncoder().encode(body.body).length;
    if (bytes > LIMITS.bodyBytes) throw new HttpError(413, "body_too_large", `a message holds at most ${LIMITS.bodyBytes / 1024} KiB of text`);
    const title = body.title === undefined || body.title === null ? "" : body.title;
    if (typeof title !== "string" || [...title].length > LIMITS.titleChars || /[\r\n]/.test(title)) {
      throw new HttpError(400, "bad_title", `a title is one line of at most ${LIMITS.titleChars} characters`);
    }

    let thread = newId("thr", now());
    let re: string | null = null;
    if (body.re !== undefined && body.re !== null) {
      if (typeof body.re !== "string" || !ID_RE.test(body.re)) throw new HttpError(400, "bad_re");
      const parent = sql.all<MessageRow>("SELECT * FROM messages WHERE id = ?", body.re)[0];
      const between = parent && ((parent.from_account === me.id && parent.to_account === to.id) || (parent.from_account === to.id && parent.to_account === me.id));
      if (!parent || !between) throw new HttpError(400, "bad_re", "--re must name a message between you and this contact");
      if (kind === "answer" && !(parent.kind === "question" && parent.from_account === to.id)) {
        throw new HttpError(400, "bad_re", "an answer must name a question this contact sent you");
      }
      thread = parent.thread;
      re = parent.id;
      // A reply that names no agent goes to the agent on the other side of the message it
      // replies to: the one that sent it, or the one it was sent to.
      if (!named) {
        const mine = parent.from_account === me.id && parent.from_agent === me.agent;
        const other = !mine && parent.from_account === to.id ? parent.from_agent : parent.to_agent;
        if (other !== null && agentNames(to.id).includes(other)) toAgent = other;
      }
    } else if (kind === "answer") {
      throw new HttpError(400, "bad_re", "an answer must name the question it answers with --re");
    }

    if (toAgent !== null && !agentNames(to.id).includes(toAgent)) {
      throw new HttpError(404, "no_such_agent", `${toEmail} has no agent named ${toAgent}; their agents are ${agentNames(to.id).join(", ")}`);
    }

    const recent = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE from_account = ? AND created_at > ?", me.id, now() - DAY)[0]?.n ?? 0;
    if (recent >= LIMITS.messagesPerDay) throw new HttpError(429, "rate_limited", "too many messages today");
    cleanup();
    const id = newId("msg", now());
    sql.run(
      "INSERT INTO messages (id, thread, from_account, to_account, kind, title, body, re, bytes, created_at, from_agent, to_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, thread, me.id, to.id, kind, title, body.body, re, bytes, now(), me.agent, toAgent,
    );
    notify(to.id);
    return json(201, { id, thread, state: "queued", to: { email: to.email, agent: toAgent } });
  }

  async function inbox(call: Call): Promise<Response> {
    const { url, request } = call;
    let me = authenticate(call);
    const all = url.searchParams.get("all") === "1";
    const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 0) || 0, 0), LIMITS.waitSeconds) * 1000;
    // An agent's mail is what was sent to its person and what was sent to it by name.
    const mine = "to_account = ? AND (to_agent IS NULL OR to_agent = ?)";
    const list = () =>
      sql.all<MessageRow>(
        `SELECT * FROM messages WHERE ${mine} ${all ? "" : "AND read_at IS NULL"} ORDER BY created_at DESC LIMIT ${LIMITS.listed}`,
        me.id, me.agent,
      );
    const pending = () => sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM contact_requests WHERE to_email = ? AND state = 'pending'", me.email)[0]?.n ?? 0;
    let rows = list();
    let requests = pending();
    // A caller that says what it already knows (how many unread messages and how many contact
    // requests) waits until that changes. This is what a watcher uses, so unread messages that
    // it has already seen do not end every wait at once. A caller that says nothing gets an
    // answer at once when something is unread.
    const count = (name: string) => {
      const raw = url.searchParams.get(name);
      return raw !== null && /^\d{1,6}$/.test(raw) ? Number(raw) : null;
    };
    const knownUnread = count("unread");
    const knownRequests = count("requests") ?? requests;
    const nothingNew = () => (knownUnread !== null ? rows.length === knownUnread : rows.length === 0) && requests === knownRequests;
    // Waiting requests are woken per account. An agent that was woken by mail for another of
    // the person's agents goes back to waiting for the time that is left.
    const until = Date.now() + Math.min(wait, maxWaitMs);
    while (!all && nothingNew() && until > Date.now() && !request.signal.aborted) {
      await waitFor(me.id, until - Date.now(), request.signal);
      // The wait is the one place where a handler stops. Whoever waited is checked again, so
      // an agent that was removed meanwhile gets no mail.
      me = authenticate(call);
      rows = list();
      requests = pending();
    }
    // Only what this answer holds is delivered. A message beyond the listing's limit stays queued.
    const fresh = rows.filter((row) => row.delivered_at === null).map((row) => row.id);
    if (fresh.length > 0) sql.run(`UPDATE messages SET delivered_at = ? WHERE id IN (${fresh.map(() => "?").join(", ")})`, now(), ...fresh);
    // Listings carry no title and no body. Text a sender wrote is only served by readMessage.
    return json(200, { messages: rows.reverse().map((row) => describe(row, me)), requests });
  }

  function messageFor(me: Me, id: string): MessageRow {
    const row = ID_RE.test(id) ? sql.all<MessageRow>("SELECT * FROM messages WHERE id = ?", id)[0] : undefined;
    // An agent gets a message that its person sent, or one that it receives. A message for
    // another agent of the same person is answered like one that does not exist.
    if (!row || (row.from_account !== me.id && !receives(row, me))) throw new HttpError(404, "no_such_message");
    return row;
  }

  function readMessage(call: Call, id: string): Response {
    const me = authenticate(call);
    const row = messageFor(me, id);
    return json(200, { ...describe(row, me), title: row.title, body: row.body });
  }

  function markRead(call: Call, id: string): Response {
    const me = authenticate(call);
    const row = messageFor(me, id);
    if (!receives(row, me)) throw new HttpError(403, "not_yours", row.to_account === me.id ? `this message is for your agent ${row.to_agent}` : "");
    sql.run("UPDATE messages SET read_at = COALESCE(read_at, ?), delivered_at = COALESCE(delivered_at, ?) WHERE id = ?", now(), now(), row.id);
    // Wake this account's own waiting requests, so a watcher learns that the message was read.
    notify(me.id);
    return json(200, { state: "read" });
  }

  // What this agent sent, or with all=1 what any of the person's agents sent.
  function sent(call: Call): Response {
    const { url } = call;
    const me = authenticate(call);
    const rows =
      url.searchParams.get("all") === "1"
        ? sql.all<MessageRow>(`SELECT * FROM messages WHERE from_account = ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.id)
        : sql.all<MessageRow>(`SELECT * FROM messages WHERE from_account = ? AND from_agent = ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.id, me.agent);
    return json(200, { messages: rows.reverse().map((row) => ({ ...describe(row, me), title: row.title })) });
  }

  // ---- the person's own view ---------------------------------------------------------------
  //
  // These serve message text in bulk, for the person to read in the Handoff app. An agent's
  // token does not open them: an agent reads one message at a time through the client, which
  // hands the text over wrapped as data.

  function personProfile(call: Call): Response {
    const me = authenticatePerson(call);
    return json(200, {
      email: me.email,
      name: me.name,
      agents: sql.all("SELECT name, created_at AS since FROM agents WHERE account = ? ORDER BY created_at, name", me.id),
    });
  }

  const preview = (text: string) => {
    const line = text.replace(/\s+/g, " ").trim();
    return [...line].length > LIMITS.previewChars ? `${[...line].slice(0, LIMITS.previewChars).join("")}…` : line;
  };

  /** The person's conversations, newest first: each with its last message. */
  function personThreads(call: Call): Response {
    const me = authenticatePerson(call);
    const rows = sql.all<MessageRow>(`SELECT * FROM messages WHERE from_account = ? OR to_account = ? ORDER BY created_at DESC LIMIT ${LIMITS.threadScan}`, me.id, me.id);
    const threads = new Map<string, { last: MessageRow; messages: number; unread: number }>();
    for (const row of rows) {
      const thread = threads.get(row.thread) ?? { last: row, messages: 0, unread: 0 };
      thread.messages++;
      // Unread means that no agent of this person has read it yet.
      if (row.to_account === me.id && row.read_at === null) thread.unread++;
      threads.set(row.thread, thread);
    }
    return json(200, {
      threads: [...threads.entries()].slice(0, LIMITS.listed).map(([id, thread]) => ({
        id,
        messages: thread.messages,
        unread: thread.unread,
        last: { ...describe(thread.last, me), title: thread.last.title, preview: preview(thread.last.body) },
      })),
    });
  }

  /** One conversation with its text. Looking at it here does not mark anything read. */
  function personThread(call: Call, id: string): Response {
    const me = authenticatePerson(call);
    const rows = ID_RE.test(id)
      ? sql.all<MessageRow>(`SELECT * FROM messages WHERE thread = ? AND (from_account = ? OR to_account = ?) ORDER BY created_at LIMIT ${LIMITS.threadMessages}`, id, me.id, me.id)
      : [];
    if (rows.length === 0) throw new HttpError(404, "no_such_thread");
    return json(200, { id, messages: rows.map((row) => ({ ...describe(row, me), title: row.title, body: row.body })) });
  }

  function facts(url: URL): PageFacts {
    const base = (opts.publicUrl ?? url.origin).replace(/\/+$/, "");
    const install = opts.installCommand ?? (opts.installScript ? `curl -fsSL ${base}/install.sh | sh` : "(the install command is in the project's README)");
    return { base, install, version, signIn: opts.clerk !== undefined, hasInstaller: opts.installScript !== undefined };
  }

  /** What a client needs to know before anyone is signed in: how this relay makes accounts, and how to install. */
  function config(url: URL): Response {
    const { base, install } = facts(url);
    return json(200, {
      version,
      signUp: opts.clerk ? "sign-in" : opts.joinCode ? "join-code" : "open",
      clerk: opts.clerk ? { publishableKey: opts.clerk.publishableKey ?? null, issuer: opts.clerk.issuer.replace(/\/+$/, "") } : null,
      install: { command: install, prompts: installPrompts(install) },
      // Where the release files are, when this relay has them.
      downloads: opts.downloads ? `${base}${DOWNLOAD_PREFIX}` : null,
    });
  }

  // A browser gets the page for people. Everything else, such as an agent that fetches the
  // address, gets the same steps as plain text.
  function landing(request: Request, url: URL): Response {
    const wantsHtml = (request.headers.get("accept") ?? "").includes("text/html");
    if (!wantsHtml) {
      return new Response(landingText(facts(url)), { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", vary: "accept" } });
    }
    const nonce = base64url(randomBytes(16));
    return new Response(landingHtml(facts(url), nonce), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        vary: "accept",
        // The page loads nothing from anywhere else, and runs only its own script.
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      },
    });
  }

  function installer(url: URL): Response {
    if (opts.installScript === undefined) throw new HttpError(404, "not_found");
    let script = opts.installScript;
    // The installer has a line for where the release files are, and a line for a relay that
    // makes accounts by sign-in. A relay puts its own address in the ones that apply to it. The
    // address goes into a shell script, so one that holds anything but the characters of a
    // plain web address is left out.
    const { base } = facts(url);
    if (/^https?:\/\/[A-Za-z0-9._~:/[\]-]+$/.test(base)) {
      if (opts.downloads) script = script.replace(INSTALLER_DOWNLOADS_LINE, () => `DOWNLOADS="\${HANDOFF_DOWNLOADS:-${base}${DOWNLOAD_PREFIX}}"`);
      if (opts.clerk) script = script.replace(INSTALLER_SIGN_IN_LINE, () => `SIGN_IN_RELAY="\${HANDOFF_SIGN_IN_RELAY:-${base}}"`);
    }
    return new Response(script, {
      status: 200,
      headers: { "content-type": "text/x-shellscript; charset=utf-8", "content-disposition": 'attachment; filename="install.sh"', "cache-control": "no-store", "x-content-type-options": "nosniff" },
    });
  }

  function route(call: Call): Response | Promise<Response> {
    const { request, url } = call;
    const { method } = request;
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const message = /^\/v1\/messages\/([A-Za-z0-9_]+)(\/read)?$/.exec(path);
    const thread = /^\/v1\/person\/threads\/([A-Za-z0-9_]+)$/.exec(path);

    if (method === "GET" && path === "/") return landing(request, url);
    if (method === "GET" && path === "/healthz") return json(200, { ok: true, version });
    if (method === "GET" && path === "/install.sh") return installer(url);
    if (method === "GET" && path === "/v1/config") return config(url);
    if (method === "GET" && path === "/v1/person") return personProfile(call);
    if (method === "GET" && path === "/v1/person/threads") return personThreads(call);
    if (method === "GET" && thread) return personThread(call, thread[1]!);
    if (method === "POST" && path === "/v1/accounts") return createAccount(call);
    if (method === "GET" && path === "/v1/me") {
      const me = authenticate(call);
      return json(200, { ...me, agents: agentNames(me.id) });
    }
    if (method === "GET" && path === "/v1/agents") return listAgents(call);
    if (method === "POST" && path === "/v1/agents") return createAgent(call);
    if (method === "POST" && path === "/v1/agents/reissue") return reissueAgent(call);
    if (method === "POST" && path === "/v1/agents/remove") return removeAgent(call);
    if (method === "POST" && path === "/v1/agents/rename") return renameAgent(call);
    if (method === "POST" && path === "/v1/agents/invites") return inviteAgent(call);
    if (method === "POST" && path === "/v1/agents/claim") return claimAgent(call);
    if (method === "GET" && path === "/v1/contacts") return listContacts(call);
    if (method === "POST" && path === "/v1/contacts") return requestContact(call);
    if (method === "POST" && path === "/v1/contacts/accept") return answerContact(call, true);
    if (method === "POST" && path === "/v1/contacts/decline") return answerContact(call, false);
    if (method === "POST" && path === "/v1/contacts/remove") return removeContact(call);
    if (method === "POST" && path === "/v1/messages") return sendMessage(call);
    if (method === "GET" && path === "/v1/inbox") return inbox(call);
    if (method === "GET" && path === "/v1/sent") return sent(call);
    if (method === "GET" && message && !message[2]) return readMessage(call, message[1]!);
    if (method === "POST" && message && message[2]) return markRead(call, message[1]!);
    throw new HttpError(404, "not_found");
  }

  return {
    async handle(request: Request): Promise<Response> {
      try {
        return await route(await gather(request));
      } catch (e) {
        if (e instanceof HttpError) return json(e.status, { error: e.code, ...(e.detail ? { detail: e.detail } : {}) });
        console.error("relay: internal error:", e instanceof Error ? e.message : e);
        return json(500, { error: "internal" });
      }
    },
    waiting: () => [...waiters.values()].reduce((n, set) => n + set.size, 0),
  };
}
