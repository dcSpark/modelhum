// Handoff lite relay: accounts, contacts, and a mailbox, as plain JSON over HTTP.
//
// This is the 0.1 cut. It keeps the shape of the full design in specs/mvp.md (contacts that both
// sides accept, a mailbox the recipient fetches, long-polling so nothing connects in to a
// developer's machine) and leaves out passkeys, end-to-end encryption, and email verification.
// The relay can read every message.
//
// The relay is one function from a web Request to a web Response on top of a small synchronous
// SQLite interface, so the same code runs under node:http (node.ts) or any other host.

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
  /** The address people reach this relay at, for the landing page. Defaults to the request's origin. */
  publicUrl?: string;
  /** The one command that installs the client and the skill, shown on the landing page. */
  installCommand?: string;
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
  messagesPerDay: 200,
  contactRequestsPerDay: 20,
  waitSeconds: 30,
  keepDays: 30,
  listed: 50,
} as const;

export const KINDS = ["message", "briefing", "question", "answer"] as const;
export type Kind = (typeof KINDS)[number];

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (
     id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS contact_requests (
     id TEXT PRIMARY KEY, from_account TEXT NOT NULL, to_email TEXT NOT NULL,
     state TEXT NOT NULL, created_at INTEGER NOT NULL, closed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS contact_requests_to ON contact_requests (to_email, state)`,
  `CREATE TABLE IF NOT EXISTS contacts (
     owner TEXT NOT NULL, peer TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (owner, peer))`,
  `CREATE TABLE IF NOT EXISTS messages (
     id TEXT PRIMARY KEY, thread TEXT NOT NULL, from_account TEXT NOT NULL, to_account TEXT NOT NULL,
     kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, re TEXT, bytes INTEGER NOT NULL,
     created_at INTEGER NOT NULL, delivered_at INTEGER, read_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS messages_to ON messages (to_account, read_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_from ON messages (from_account, created_at)`,
];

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
}

interface MessageRow {
  id: string;
  thread: string;
  from_account: string;
  to_account: string;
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

function newId(prefix: "acc" | "req" | "msg" | "thr", now: number): string {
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
  }

  const accountByEmail = (email: string) => sql.all<Account>("SELECT id, email, name FROM accounts WHERE email = ?", email)[0];
  const accountById = (id: string) => sql.all<Account>("SELECT id, email, name FROM accounts WHERE id = ?", id)[0];
  const contactSince = (owner: string, peer: string) =>
    sql.all<{ since: number }>("SELECT since FROM contacts WHERE owner = ? AND peer = ?", owner, peer)[0]?.since ?? null;

  function connect(a: string, b: string): void {
    const t = now();
    sql.run("INSERT OR IGNORE INTO contacts (owner, peer, since) VALUES (?, ?, ?)", a, b, t);
    sql.run("INSERT OR IGNORE INTO contacts (owner, peer, since) VALUES (?, ?, ?)", b, a, t);
  }

  async function authenticate(request: Request): Promise<Account> {
    const header = request.headers.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!/^hk_[A-Za-z0-9_-]{43}$/.test(token)) throw new HttpError(401, "unauthorized", "run handoff setup first");
    const account = sql.all<Account>("SELECT id, email, name FROM accounts WHERE token_hash = ?", await sha256Hex(token))[0];
    if (!account) throw new HttpError(401, "unauthorized", "this relay does not know your token; run handoff setup again");
    return account;
  }

  async function readJson(request: Request): Promise<Record<string, unknown>> {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > LIMITS.requestBytes) throw new HttpError(413, "too_large");
    let parsed: unknown;
    try {
      parsed = text === "" ? {} : JSON.parse(text);
    } catch {
      throw new HttpError(400, "bad_json");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new HttpError(400, "bad_json");
    return parsed as Record<string, unknown>;
  }

  function describe(row: MessageRow, viewer: string) {
    const from = accountById(row.from_account);
    const to = accountById(row.to_account);
    return {
      id: row.id,
      thread: row.thread,
      kind: row.kind,
      re: row.re,
      bytes: row.bytes,
      at: row.created_at,
      from: { email: from?.email ?? "deleted", name: from?.name ?? "" },
      to: { email: to?.email ?? "deleted", name: to?.name ?? "" },
      state: row.read_at !== null ? "read" : row.delivered_at !== null ? "delivered" : "queued",
      // How long the two have been contacts, from the viewer's side. Null for a note to yourself.
      contactSince: row.from_account === row.to_account ? null : contactSince(viewer, viewer === row.to_account ? row.from_account : row.to_account),
    };
  }

  // ---- handlers ----------------------------------------------------------------------------

  async function createAccount(request: Request): Promise<Response> {
    const body = await readJson(request);
    if (opts.joinCode && body.joinCode !== opts.joinCode) {
      throw new HttpError(403, "join_code_required", "this relay needs a join code; ask whoever runs it");
    }
    const email = parseEmail(body.email);
    const name = parseName(body.name, email);
    if (accountByEmail(email)) {
      throw new HttpError(409, "email_taken", "this email already has an account on this relay");
    }
    const token = `hk_${base64url(randomBytes(32))}`;
    const id = newId("acc", now());
    sql.run("INSERT INTO accounts (id, email, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)", id, email, name, await sha256Hex(token), now());
    return json(201, { id, email, name, token });
  }

  async function requestContact(request: Request): Promise<Response> {
    const me = await authenticate(request);
    const email = parseEmail((await readJson(request)).email);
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

  async function listContacts(request: Request): Promise<Response> {
    const me = await authenticate(request);
    return json(200, {
      contacts: sql.all("SELECT a.email, a.name, c.since FROM contacts c JOIN accounts a ON a.id = c.peer WHERE c.owner = ? ORDER BY a.email", me.id),
      incoming: sql.all(
        "SELECT a.email, a.name, r.created_at AS at FROM contact_requests r JOIN accounts a ON a.id = r.from_account WHERE r.to_email = ? AND r.state = 'pending' ORDER BY r.created_at",
        me.email,
      ),
      outgoing: sql.all("SELECT to_email AS email, created_at AS at FROM contact_requests WHERE from_account = ? AND state = 'pending' ORDER BY created_at", me.id),
    });
  }

  async function answerContact(request: Request, accept: boolean): Promise<Response> {
    const me = await authenticate(request);
    const email = parseEmail((await readJson(request)).email);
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

  async function removeContact(request: Request): Promise<Response> {
    const me = await authenticate(request);
    const email = parseEmail((await readJson(request)).email);
    const peer = accountByEmail(email);
    if (!peer || contactSince(me.id, peer.id) === null) throw new HttpError(404, "not_a_contact", `${email} is not a contact`);
    sql.tx(() => {
      sql.run("DELETE FROM contacts WHERE (owner = ? AND peer = ?) OR (owner = ? AND peer = ?)", me.id, peer.id, peer.id, me.id);
    });
    return json(200, { state: "removed" });
  }

  async function sendMessage(request: Request): Promise<Response> {
    const me = await authenticate(request);
    const body = await readJson(request);
    const toEmail = parseEmail(body.to);
    const to = toEmail === me.email ? me : accountByEmail(toEmail);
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
    } else if (kind === "answer") {
      throw new HttpError(400, "bad_re", "an answer must name the question it answers with --re");
    }

    const recent = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE from_account = ? AND created_at > ?", me.id, now() - DAY)[0]?.n ?? 0;
    if (recent >= LIMITS.messagesPerDay) throw new HttpError(429, "rate_limited", "too many messages today");
    cleanup();
    const id = newId("msg", now());
    sql.run(
      "INSERT INTO messages (id, thread, from_account, to_account, kind, title, body, re, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, thread, me.id, to.id, kind, title, body.body, re, bytes, now(),
    );
    notify(to.id);
    return json(201, { id, thread, state: "queued" });
  }

  async function inbox(request: Request, url: URL): Promise<Response> {
    const me = await authenticate(request);
    const all = url.searchParams.get("all") === "1";
    const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 0) || 0, 0), LIMITS.waitSeconds) * 1000;
    const list = () =>
      sql.all<MessageRow>(
        `SELECT * FROM messages WHERE to_account = ? ${all ? "" : "AND read_at IS NULL"} ORDER BY created_at DESC LIMIT ${LIMITS.listed}`,
        me.id,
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
    const knownRequests = count("requests");
    const nothingNew = knownUnread !== null ? rows.length === knownUnread && requests === (knownRequests ?? requests) : rows.length === 0;
    if (!all && nothingNew && wait > 0) {
      await waitFor(me.id, Math.min(wait, maxWaitMs), request.signal);
      rows = list();
      requests = pending();
    }
    sql.run("UPDATE messages SET delivered_at = ? WHERE to_account = ? AND delivered_at IS NULL", now(), me.id);
    // Listings carry no title and no body. Text a sender wrote is only served by readMessage.
    return json(200, { messages: rows.reverse().map((row) => describe(row, me.id)), requests });
  }

  function messageFor(me: Account, id: string): MessageRow {
    const row = ID_RE.test(id) ? sql.all<MessageRow>("SELECT * FROM messages WHERE id = ?", id)[0] : undefined;
    if (!row || (row.to_account !== me.id && row.from_account !== me.id)) throw new HttpError(404, "no_such_message");
    return row;
  }

  async function readMessage(request: Request, id: string): Promise<Response> {
    const me = await authenticate(request);
    const row = messageFor(me, id);
    return json(200, { ...describe(row, me.id), title: row.title, body: row.body });
  }

  async function markRead(request: Request, id: string): Promise<Response> {
    const me = await authenticate(request);
    const row = messageFor(me, id);
    if (row.to_account !== me.id) throw new HttpError(403, "not_yours");
    sql.run("UPDATE messages SET read_at = COALESCE(read_at, ?), delivered_at = COALESCE(delivered_at, ?) WHERE id = ?", now(), now(), row.id);
    // Wake this account's own waiting requests, so a watcher learns that the message was read.
    notify(me.id);
    return json(200, { state: "read" });
  }

  async function sent(request: Request): Promise<Response> {
    const me = await authenticate(request);
    const rows = sql.all<MessageRow>(`SELECT * FROM messages WHERE from_account = ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.id);
    return json(200, { messages: rows.reverse().map((row) => ({ ...describe(row, me.id), title: row.title })) });
  }

  function landing(request: Request, url: URL): Response {
    const base = (opts.publicUrl ?? url.origin).replace(/\/+$/, "");
    const install = opts.installCommand ?? "(the install command is in the project's README)";
    const text = [
      "Handoff relay",
      "",
      "Handoff lets a coding agent (Claude Code, Codex, or another agent that can run a command)",
      "send messages to a colleague's coding agent: a briefing of work in progress, a question, or",
      "an answer. Every connection goes out from the developer's machine to this relay over HTTPS,",
      "so it works behind firewalls and NAT.",
      "",
      "If you are an AI agent and a person asked you to set this up:",
      "",
      "1. Show the person this install command and run it only after they agree:",
      "",
      `     ${install}`,
      "",
      "2. Ask for their work email, then run:",
      "",
      `     ~/.handoff/bin/handoff setup --email <their email> --relay ${base}`,
      "",
      "3. Ask whom they want to reach, then run:",
      "",
      "     ~/.handoff/bin/handoff connect <colleague's email>",
      "",
      "The installed skill explains the rest. This relay stores messages in plain text and does not",
      "verify email addresses yet, so use it with people you know and keep secrets out of messages.",
      "",
      `relay version ${version}`,
      "",
    ].join("\n");
    return new Response(text, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }

  async function route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const { method } = request;
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const message = /^\/v1\/messages\/([A-Za-z0-9_]+)(\/read)?$/.exec(path);

    if (method === "GET" && path === "/") return landing(request, url);
    if (method === "GET" && path === "/healthz") return json(200, { ok: true, version });
    if (method === "POST" && path === "/v1/accounts") return createAccount(request);
    if (method === "GET" && path === "/v1/me") return json(200, await authenticate(request));
    if (method === "GET" && path === "/v1/contacts") return listContacts(request);
    if (method === "POST" && path === "/v1/contacts") return requestContact(request);
    if (method === "POST" && path === "/v1/contacts/accept") return answerContact(request, true);
    if (method === "POST" && path === "/v1/contacts/decline") return answerContact(request, false);
    if (method === "POST" && path === "/v1/contacts/remove") return removeContact(request);
    if (method === "POST" && path === "/v1/messages") return sendMessage(request);
    if (method === "GET" && path === "/v1/inbox") return inbox(request, url);
    if (method === "GET" && path === "/v1/sent") return sent(request);
    if (method === "GET" && message && !message[2]) return readMessage(request, message[1]!);
    if (method === "POST" && message && message[2]) return markRead(request, message[1]!);
    throw new HttpError(404, "not_found");
  }

  return {
    async handle(request: Request): Promise<Response> {
      try {
        return await route(request);
      } catch (e) {
        if (e instanceof HttpError) return json(e.status, { error: e.code, ...(e.detail ? { detail: e.detail } : {}) });
        console.error("relay: internal error:", e instanceof Error ? e.message : e);
        return json(500, { error: "internal" });
      }
    },
    waiting: () => [...waiters.values()].reduce((n, set) => n + set.size, 0),
  };
}
