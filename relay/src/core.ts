import { createVerifier, looksLikeJwt, TokenError, type ClerkOptions, type Person } from "./clerk.ts";
import { DOWNLOAD_PREFIX } from "./downloads.ts";
import { installPrompts, landingHtml, landingText, linkHtml, type PageFacts } from "./page.ts";

export type SqlValue = string | number | null;

export interface Sql {
  all<T>(sql: string, ...params: SqlValue[]): T[];
  run(sql: string, ...params: SqlValue[]): void;
  tx<T>(fn: () => T): T;
}

export interface RelayOptions {
  sql: Sql;
  joinCode?: string;
  clerk?: ClerkOptions;
  publicUrl?: string;
  installCommand?: string;
  installScript?: string;
  downloads?: boolean;
  version?: string;
  now?: () => number;
  maxWaitMs?: number;
  agentsPerAccount?: number;
}

export interface Relay {
  handle(request: Request, from?: string): Promise<Response>;
  waiting(): number;
}

const TEXT_BYTES = 64 * 1024;
const SEALED_TEXT_BYTES = 120 * 4 + 1 + TEXT_BYTES + 16;

export const LIMITS = {
  requestBytes: Math.ceil((SEALED_TEXT_BYTES * 4) / 3) + 4 * 1024,
  bodyBytes: TEXT_BYTES,
  sealedBytes: SEALED_TEXT_BYTES,
  nameChars: 40,
  agentChars: 24,
  agentsPerAccount: 10,
  inviteMinutes: 15,
  inviteLongestMinutes: 365 * 24 * 60,
  linkMinutes: 10,
  linkMisses: 10,
  linkMissMinutes: 15,
  waitingLinks: 1000,
  waitingLinksPerCaller: 5,
  agentsPerLink: 6,
  messagesPerDay: 200,
  contactRequestsPerDay: 20,
  waitSeconds: 30,
  keepDays: 30,
  listed: 50,
} as const;


export const FIRST_AGENT = "main";

const AGENT_TABLES = [
  `CREATE TABLE IF NOT EXISTS agents (
     id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, old INTEGER NOT NULL DEFAULT 0,
     identity_default INTEGER NOT NULL DEFAULT 0, device_default INTEGER NOT NULL DEFAULT 0,
     sign_key TEXT, box_key TEXT, machine TEXT,
     UNIQUE (account, device, name))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agents_identity_default ON agents (account) WHERE identity_default = 1`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agents_device_default ON agents (account, device) WHERE device_default = 1`,
];

const INVITES_TABLE = `CREATE TABLE IF NOT EXISTS agent_invites (
     code_hash TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT, expires_at INTEGER, made_at INTEGER NOT NULL)`;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (
     id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
     verified_at INTEGER, clerk_sub TEXT)`,
  ...AGENT_TABLES,
  `CREATE TABLE IF NOT EXISTS former_agents (
     id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, name TEXT NOT NULL, removed_at INTEGER NOT NULL)`,
  INVITES_TABLE,
  `CREATE TABLE IF NOT EXISTS link_requests (
     code_hash TEXT PRIMARY KEY, poll_hash TEXT NOT NULL UNIQUE,
     agents TEXT NOT NULL, device TEXT NOT NULL, chosen INTEGER NOT NULL, machine TEXT NOT NULL,
     expires_at INTEGER NOT NULL, answer TEXT, account TEXT, placed TEXT, collected TEXT, caller TEXT)`,
  `CREATE TABLE IF NOT EXISTS link_misses (account TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS contact_requests (
     id TEXT PRIMARY KEY, from_account TEXT NOT NULL, to_email TEXT NOT NULL,
     state TEXT NOT NULL, created_at INTEGER NOT NULL, closed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS contact_requests_to ON contact_requests (to_email, state)`,
  `CREATE TABLE IF NOT EXISTS contacts (
     owner TEXT NOT NULL, peer TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (owner, peer))`,
  `CREATE TABLE IF NOT EXISTS messages (
     id TEXT PRIMARY KEY, thread TEXT NOT NULL, from_account TEXT NOT NULL, to_account TEXT NOT NULL,
     title TEXT NOT NULL, body TEXT NOT NULL, re TEXT, bytes INTEGER NOT NULL,
     created_at INTEGER NOT NULL, delivered_at INTEGER, read_at INTEGER,
     from_agent TEXT, to_agent TEXT, sealed TEXT, envelope TEXT)`,
  `CREATE INDEX IF NOT EXISTS messages_to ON messages (to_account, read_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_from ON messages (from_account, created_at)`,
];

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
  verified_at?: number | null;
}

interface Agent {
  id: string;
  account: string;
  device: string;
  name: string;
  created_at: number;
  old: number;
  identity_default: number;
  device_default: number;
  sign_key: string | null;
  box_key: string | null;
  machine: string | null;
}

const AGENT_COLUMNS = "id, account, device, name, created_at, old, identity_default, device_default, sign_key, box_key, machine";

/** The public halves of an agent's keys, each 32 bytes in base64url: one that it signs with, and one that messages are encrypted for (rule P-1). */
export interface PublicKeys {
  sign: string;
  box: string;
}

/**
 * A message as its sender's client encrypted and signed it, which is Sealed in
 * client/src/seal.ts. Each field but v is base64url. The relay cannot open it.
 */
export interface Sealed {
  v: 3;
  nonce: string;
  /** The title and text, encrypted. */
  text: string;
  /** The key to the text, encrypted for the agent the message is for and for the agent that sent it. */
  keyTo: string;
  keyFrom: string;
  signature: string;
}

/**
 * What the sender's signature covers besides the encrypted text (rule P-5), which is Envelope in
 * client/src/seal.ts: the id and thread that the sender made, both full addresses as they were
 * when the message was sent, the box key it was encrypted for, the message it replies to,
 * and the sender's time.
 */
export interface Envelope {
  id: string;
  thread: string;
  from: string;
  to: string;
  toBox: string;
  re: string | null;
  at: string;
}

/** An agent's signed word that its keys are at its full address, made on its machine (Statement in client/src/seal.ts). The relay cannot check or make one. */
export interface Statement {
  at: string;
  signature: string;
}

interface Caller extends Account {
  agent: Agent | null;
}

interface Secret {
  value: string;
  hash: string;
}

interface Call {
  request: Request;
  from: string | null;
  url: URL;
  bearer: string;
  agentHash: string | null;
  person: Person | TokenError | null;
  body: Record<string, unknown> | HttpError;
  fresh: { token: Secret; tokens: Secret[]; invite: Secret; link: { code: Secret; poll: Secret } } | null;
  claimHash: string | null;
  linkHash: string | null;
  pollHash: string | null;
}

interface Me extends Account {
  agent: Agent;
}

interface MessageRow {
  id: string;
  thread: string;
  from_account: string;
  to_account: string;
  from_agent: string | null;
  to_agent: string | null;
  title: string;
  body: string;
  sealed: string | null;
  envelope: string | null;
  re: string | null;
  bytes: number;
  created_at: number;
  delivered_at: number | null;
  read_at: number | null;
}

interface LinkRow {
  code_hash: string;
  poll_hash: string;
  agents: string;
  device: string;
  chosen: number;
  machine: string;
  expires_at: number;
  answer: "approved" | "declined" | "collected" | null;
  account: string | null;
  placed: string | null;
  collected: string | null;
}

interface AskedAgent {
  agent: string;
  program: string | null;
}

const askedIn = (link: LinkRow): AskedAgent[] => JSON.parse(link.agents) as AskedAgent[];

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
const LINK_POLL = /^hl_[A-Za-z0-9_-]{43}$/;

const LINK_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";
const LINK_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;
const typedCode = (raw: unknown) => (typeof raw === "string" ? raw.toUpperCase().replace(/[\s-]/g, "") : "");

function newLinkCode(): string {
  let code = "";
  while (code.length < 8) {
    for (const b of randomBytes(8)) if (b < 256 - (256 % LINK_LETTERS.length) && code.length < 8) code += LINK_LETTERS[b % LINK_LETTERS.length];
  }
  return code;
}

const AGENT = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/;

function parseWord(raw: unknown, code: string, what: string, examples: string): string {
  const name = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!AGENT.test(name)) {
    throw new HttpError(400, code, `${what} is 1 to ${LIMITS.agentChars} lower-case letters, digits, or hyphens, such as ${examples}`);
  }
  return name;
}

export const parseAgent = (raw: unknown): string => parseWord(raw, "invalid_agent", "an agent's name", "claude or codex");
export const parseDevice = (raw: unknown): string => parseWord(raw, "invalid_device", "a device's name", "studio or laptop");

export function networkOf(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1]!;
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const groups = head === "" ? [] : head.split(":");
  const filled = tail === undefined ? groups : [...groups, ...Array<string>(Math.max(0, 8 - groups.length - (tail === "" ? 0 : tail.split(":").length))).fill("0")];
  return `${[0, 1, 2, 3].map((i) => (filled[i] ?? "0").replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

const numbered = (name: string, n: number) => (n === 1 ? name : `${name.slice(0, LIMITS.agentChars - `-${n}`.length).replace(/-+$/, "")}-${n}`);

const updateRequired = (change: string) => new HttpError(426, "update_required", `${change}, and this copy of handoff is from before that. Run: handoff update`);

/**
 * The version of the requests and answers between an agent's client and the relay. The client
 * sends it with every request, and the relay with every answer, each in a header of this name.
 */
const PROTOCOL = { header: "handoff-protocol", version: "3" } as const;

function parseMachine(raw: unknown): string {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new HttpError(400, "bad_machine", "machine is the id that handoff made for this machine, of letters, digits, - and _");
  }
  return raw;
}

const beforeDevices = () => updateRequired("this relay puts every agent on a device");

function deviceIn(body: Record<string, unknown>): string {
  if (body.device === undefined || body.device === null) throw beforeDevices();
  return parseDevice(body.device);
}

function base64urlBytes(text: unknown): number {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return -1;
  return Math.floor((text.length * 3) / 4);
}

function parseKeys(raw: unknown): PublicKeys {
  const keys = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (base64urlBytes(keys.sign) !== 32 || base64urlBytes(keys.box) !== 32) {
    throw new HttpError(400, "bad_keys", "keys are { sign, box }, each a public key of 32 bytes in base64url");
  }
  return { sign: keys.sign as string, box: keys.box as string };
}

const SEALED_BYTES = { nonce: 12, key: 80, signature: 64, tag: 16 } as const;

function sealedIn(body: Record<string, unknown>): Sealed {
  const raw = body.sealed;
  if (raw === undefined || raw === null) {
    if (body.body !== undefined || body.title !== undefined) throw updateRequired("this relay takes a message only encrypted");
    throw new HttpError(400, "bad_sealed", "a message is sent as sealed: { v: 3, nonce, text, keyTo, keyFrom, signature }");
  }
  const sealed = (typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const fits =
    sealed.v === 3 &&
    base64urlBytes(sealed.nonce) === SEALED_BYTES.nonce &&
    base64urlBytes(sealed.text) >= SEALED_BYTES.tag &&
    base64urlBytes(sealed.keyTo) === SEALED_BYTES.key &&
    base64urlBytes(sealed.keyFrom) === SEALED_BYTES.key &&
    base64urlBytes(sealed.signature) === SEALED_BYTES.signature;
  if (!fits) throw new HttpError(400, "bad_sealed", "sealed is { v: 3, nonce, text, keyTo, keyFrom, signature }, each part base64url and of the size the client makes it");
  if (base64urlBytes(sealed.text) > LIMITS.sealedBytes) {
    throw new HttpError(413, "body_too_large", `a message holds at most ${LIMITS.bodyBytes / 1024} KiB of text and a title of 120 characters`);
  }
  return { v: 3, nonce: sealed.nonce as string, text: sealed.text as string, keyTo: sealed.keyTo as string, keyFrom: sealed.keyFrom as string, signature: sealed.signature as string };
}

const MESSAGE_ID = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/;
const THREAD_ID = /^thr_[0-9A-HJKMNP-TV-Z]{26}$/;
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function envelopeIn(raw: unknown): Envelope {
  const e = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const fits =
    typeof e.id === "string" && MESSAGE_ID.test(e.id) &&
    typeof e.thread === "string" && THREAD_ID.test(e.thread) &&
    typeof e.from === "string" && typeof e.to === "string" &&
    base64urlBytes(e.toBox) === 32 &&
    (e.re === null || (typeof e.re === "string" && MESSAGE_ID.test(e.re))) &&
    typeof e.at === "string" && AT.test(e.at);
  if (!fits) throw new HttpError(400, "bad_envelope", "envelope is { id: msg_<ULID>, thread: thr_<ULID>, from, to, toBox, re, at }, as the client signed it");
  return { id: e.id as string, thread: e.thread as string, from: e.from as string, to: e.to as string, toBox: e.toBox as string, re: e.re as string | null, at: e.at as string };
}

function statementIn(raw: unknown): Statement {
  const s = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (typeof s.at !== "string" || !AT.test(s.at) || base64urlBytes(s.signature) !== 64) {
    throw new HttpError(400, "bad_statement", "statement is { at, signature }: the time it was signed, and an Ed25519 signature of 64 bytes in base64url");
  }
  return { at: s.at, signature: s.signature as string };
}

export type Address = { email: string } & ({ form: "identity" } | { form: "device"; device: string } | { form: "agent"; device: string; agent: string });

export function parseAddress(raw: unknown): Address {
  const [email, device, agent, ...more] = typeof raw === "string" ? raw.split("/") : [raw];
  if (more.length > 0) throw new HttpError(400, "invalid_address", "an address is an email, then at most a device and an agent: ana@example.com/studio/codex");
  if (device === undefined) return { email: parseEmail(email), form: "identity" };
  if (agent === undefined) return { email: parseEmail(email), form: "device", device: parseDevice(device) };
  return { email: parseEmail(email), form: "agent", device: parseDevice(device), agent: parseAgent(agent) };
}

function addressText(address: Address): string {
  if (address.form === "identity") return address.email;
  return address.form === "device" ? `${address.email}/${address.device}` : `${address.email}/${address.device}/${address.agent}`;
}

const fullAddress = (email: string, agent: { device: string; name: string }) => `${email}/${agent.device}/${agent.name}`;

function fullAddressIn(raw: unknown): Address {
  if (raw === undefined || raw === null) throw new HttpError(400, "no_address", "say who the message is for");
  const address = parseAddress(raw);
  if (address.form !== "agent" || addressText(address) !== raw) {
    throw new HttpError(400, "full_address_required", "a message names one agent in full, as GET /v1/keys answers it: ana@example.com/studio/codex");
  }
  return address;
}

const keysOf = (agent: Agent): PublicKeys | null => (agent.sign_key !== null && agent.box_key !== null ? { sign: agent.sign_key, box: agent.box_key } : null);

function resolve(agents: Agent[], address: Address): Agent | undefined {
  switch (address.form) {
    case "identity":
      return agents.find((a) => a.identity_default === 1);
    case "device":
      return agents.find((a) => a.device === address.device && a.device_default === 1);
    case "agent":
      return agents.find((a) => a.device === address.device && a.name === address.agent);
  }
}

function promotions(agents: Agent[]): { identity: Agent | undefined; devices: Agent[] } {
  const lacking = [...new Set(agents.map((a) => a.device))].filter((device) => !agents.some((a) => a.device === device && a.device_default === 1));
  return {
    identity: agents.some((a) => a.identity_default === 1) ? undefined : agents[0],
    devices: lacking.map((device) => agents.find((a) => a.device === device)!),
  };
}

function agentView(email: string, agent: Agent) {
  return {
    device: agent.device,
    agent: agent.name,
    address: fullAddress(email, agent),
    since: agent.created_at,
    old: agent.old === 1,
    default: agent.identity_default === 1,
    deviceDefault: agent.device_default === 1,
  };
}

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
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", [PROTOCOL.header]: PROTOCOL.version },
  });
}

const DAY = 24 * 60 * 60 * 1000;

const signsIn = (call: { bearer: string }) => !call.bearer.startsWith("hk_") && looksLikeJwt(call.bearer);

export function createRelay(opts: RelayOptions): Relay {
  const { sql } = opts;
  const now = opts.now ?? Date.now;
  const maxWaitMs = opts.maxWaitMs ?? LIMITS.waitSeconds * 1000;
  const agentLimit = opts.agentsPerAccount ?? LIMITS.agentsPerAccount;
  const version = opts.version ?? "dev";
  const has = (query: string): boolean => {
    try {
      sql.all(query);
      return true;
    } catch {
      return false;
    }
  };

  if (has("SELECT name FROM agents LIMIT 1") && !has("SELECT device FROM agents LIMIT 1")) {
    sql.tx(() => {
      sql.run("ALTER TABLE agents RENAME TO agents_before_devices");
      for (const statement of AGENT_TABLES) sql.run(statement);
      sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, old) SELECT id, account, name, name, token_hash, created_at, 1 FROM agents_before_devices ORDER BY created_at, rowid");
      sql.run("DROP TABLE agents_before_devices");
      for (const { account } of sql.all<{ account: string }>("SELECT DISTINCT account FROM agents")) settleDefaults(account);
      sql.run("UPDATE messages SET from_agent = (SELECT id FROM agents WHERE account = messages.from_account AND name = messages.from_agent)");
      sql.run("UPDATE messages SET to_agent = (SELECT id FROM agents WHERE account = messages.to_account AND name = messages.to_agent)");
      sql.run("DROP TABLE IF EXISTS agent_invites");
    });
  }
  if (has("SELECT agent FROM link_requests LIMIT 1") && !has("SELECT agents FROM link_requests LIMIT 1")) sql.run("DROP TABLE link_requests");
  if (has("SELECT device FROM agent_invites LIMIT 1") && !has("SELECT made_at FROM agent_invites LIMIT 1")) {
    sql.tx(() => {
      sql.run("ALTER TABLE agent_invites RENAME TO agent_invites_before");
      sql.run(INVITES_TABLE);
      sql.run(`INSERT INTO agent_invites (code_hash, account, device, expires_at, made_at) SELECT code_hash, account, device, expires_at, expires_at - ${LIMITS.inviteMinutes * 60 * 1000} FROM agent_invites_before`);
      sql.run("DROP TABLE agent_invites_before");
    });
  }
  for (const statement of SCHEMA) sql.run(statement);

  for (const column of ["from_agent", "to_agent", "sealed", "envelope"]) {
    if (!has(`SELECT ${column} FROM messages LIMIT 1`)) sql.run(`ALTER TABLE messages ADD COLUMN ${column} TEXT`);
  }
  if (!has("SELECT statement FROM agents LIMIT 1")) sql.run("ALTER TABLE agents ADD COLUMN statement TEXT");
  for (const column of ["sign_key", "box_key", "machine"]) {
    if (!has(`SELECT ${column} FROM agents LIMIT 1`)) sql.run(`ALTER TABLE agents ADD COLUMN ${column} TEXT`);
  }
  for (const [column, type] of [["verified_at", "INTEGER"], ["clerk_sub", "TEXT"]] as const) {
    if (!has(`SELECT ${column} FROM accounts LIMIT 1`)) sql.run(`ALTER TABLE accounts ADD COLUMN ${column} ${type}`);
  }
  if (has("SELECT kind FROM messages LIMIT 1")) {
    sql.tx(() => {
      sql.run("DELETE FROM messages WHERE sealed IS NOT NULL");
      sql.run("ALTER TABLE messages DROP COLUMN kind");
    });
  }
  const tokensOf = (account: string) => `agents:${account}`;
  const before = sql.all<{ id: string; token_hash: string; created_at: number }>("SELECT id, token_hash, created_at FROM accounts WHERE token_hash NOT LIKE 'agents:%'");
  if (before.length > 0) {
    sql.tx(() => {
      for (const account of before) {
        const agent = newId("agt", account.created_at);
        sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, old) VALUES (?, ?, ?, ?, ?, ?, 1)", agent, account.id, FIRST_AGENT, FIRST_AGENT, account.token_hash, account.created_at);
        settleDefaults(account.id);
        sql.run("UPDATE accounts SET token_hash = ? WHERE id = ?", tokensOf(account.id), account.id);
        sql.run("UPDATE messages SET from_agent = ? WHERE from_account = ?", agent, account.id);
      }
    });
  }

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
    sql.run("DELETE FROM agent_invites WHERE expires_at IS NOT NULL AND expires_at < ?", t);
    sql.run("DELETE FROM link_requests WHERE expires_at < ?", t);
    sql.run("DELETE FROM link_misses WHERE at < ?", t - LIMITS.linkMissMinutes * 60 * 1000);
    sql.run("DELETE FROM former_agents WHERE removed_at < ?", t - LIMITS.keepDays * DAY);
  }

  const accountByEmail = (email: string) => sql.all<Account>("SELECT id, email, name, verified_at FROM accounts WHERE email = ?", email)[0];
  const accountById = (id: string) => sql.all<Account>("SELECT id, email, name, verified_at FROM accounts WHERE id = ?", id)[0];

  function agentsOf(account: string): Agent[] {
    return sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE account = ? ORDER BY created_at, rowid`, account);
  }

  function settleDefaults(account: string): void {
    const { identity, devices } = promotions(agentsOf(account));
    if (identity) sql.run("UPDATE agents SET identity_default = 1 WHERE id = ?", identity.id);
    for (const agent of devices) sql.run("UPDATE agents SET device_default = 1 WHERE id = ?", agent.id);
  }

  const tooManyAgents = () => new HttpError(400, "too_many_agents", `an identity holds at most ${agentLimit} agents, on all of its devices together`);

  const deviceTaken = (device: string) => new HttpError(409, "device_taken", `this identity's device ${device} is another machine. A device is one machine, so this one needs a name of its own`);

  const keepsOff = (agent: Agent, machine: string | null) => agent.old === 1 || (machine !== null && agent.machine !== null && agent.machine !== machine);

  function machineOn(account: string, device: string, machine: string | null, self: Agent | null, link: string | null = null): string | null {
    const there = agentsOf(account).filter((a) => a.device === device && a.id !== self?.id);
    if (there.some((a) => keepsOff(a, machine))) throw deviceTaken(device);
    if (machine !== null && heldFor(account, link).some((h) => h.placed === device && h.machine !== machine)) throw deviceTaken(device);
    return machine ?? there.find((a) => a.machine !== null)?.machine ?? null;
  }

  const heldFor = (account: string, link: string | null = null) =>
    sql.all<LinkRow>("SELECT * FROM link_requests WHERE account = ? AND answer = 'approved' AND expires_at >= ? AND code_hash IS NOT ?", account, now(), link);

  const agentTaken = (device: string, name: string) => new HttpError(409, "agent_taken", `the device ${device} already has an agent named ${name}`);

  const full = (account: string, link: string | null = null, adding = 1) =>
    agentsOf(account).length + heldFor(account, link).reduce((n, h) => n + askedIn(h).length, 0) + adding > agentLimit;

  const deviceExists = (account: string, device: string) => agentsOf(account).some((a) => a.device === device) || heldFor(account).some((h) => h.placed === device);

  function nameFree(account: string, device: string, name: string, self: Agent | null, link: string | null = null): void {
    const taken = agentsOf(account).some((a) => a.id !== self?.id && a.device === device && a.name === name) || heldFor(account, link).some((h) => h.placed === device && askedIn(h).some((a) => a.agent === name));
    if (taken) throw agentTaken(device, name);
  }

  function admit(account: Account, device: string, names: string[], machine: string | null, link: string | null = null): string | null {
    const on = machineOn(account.id, device, machine, null, link);
    for (const name of names) nameFree(account.id, device, name, null, link);
    if (full(account.id, link, names.length)) throw tooManyAgents();
    return on;
  }

  function addAgent(account: Account, device: string, name: string, tokenHash: string, machine: string | null, link: string | null = null): ReturnType<typeof agentView> {
    const on = admit(account, device, [name], machine, link);
    const id = newId("agt", now());
    sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, machine) VALUES (?, ?, ?, ?, ?, ?, ?)", id, account.id, device, name, tokenHash, now(), on);
    settleDefaults(account.id);
    return agentView(account.email, agentsOf(account.id).find((a) => a.id === id)!);
  }

  function retire(agent: Agent): void {
    sql.run("INSERT INTO former_agents (id, account, device, name, removed_at) VALUES (?, ?, ?, ?, ?)", agent.id, agent.account, agent.device, agent.name, now());
    sql.run("DELETE FROM agents WHERE id = ?", agent.id);
  }

  function namedAgent(me: Account, body: Record<string, unknown>): Agent {
    const device = deviceIn(body);
    const name = parseAgent(body.agent);
    const agent = agentsOf(me.id).find((a) => a.device === device && a.name === name);
    if (!agent) throw new HttpError(404, "no_such_agent", `this account has no agent ${device}/${name}`);
    return agent;
  }
  const contactSince = (owner: string, peer: string) =>
    sql.all<{ since: number }>("SELECT since FROM contacts WHERE owner = ? AND peer = ?", owner, peer)[0]?.since ?? null;

  function connect(a: string, b: string): void {
    const t = now();
    sql.run("INSERT OR IGNORE INTO contacts (owner, peer, since) VALUES (?, ?, ?)", a, b, t);
    sql.run("INSERT OR IGNORE INTO contacts (owner, peer, since) VALUES (?, ?, ?)", b, a, t);
  }

  function authenticate(call: Call): Me {
    if (call.agentHash === null) throw new HttpError(401, "unauthorized", "run handoff setup first");
    const agent = sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE token_hash = ?`, call.agentHash)[0];
    const account = agent ? accountById(agent.account) : undefined;
    if (!agent || !account) throw new HttpError(401, "unauthorized", "this relay does not know your token; run handoff setup again");
    return { ...account, agent };
  }

  const verifyPerson = opts.clerk ? createVerifier(opts.clerk, now) : null;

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
          for (const agent of agentsOf(existing.id)) retire(agent);
          sql.run("DELETE FROM agent_invites WHERE account = ?", existing.id);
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

  function authenticateEither(call: Call): Caller {
    return signsIn(call) ? personFor(call) : authenticate(call);
  }

  function authenticatePerson(call: Call): Caller {
    if (call.bearer.startsWith("hk_")) throw new HttpError(403, "person_only", "this is for the person, signed in to the Handoff app; an agent's token does not open it");
    return personFor(call);
  }

  const secret = async (value: string): Promise<Secret> => ({ value, hash: await sha256Hex(value) });

  async function readJson(request: Request): Promise<Record<string, unknown>> {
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

  async function gather(request: Request, from: string | null): Promise<Call> {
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
    const call: Call = { request, from, url: new URL(request.url), bearer, agentHash, person, body: {}, fresh: null, claimHash: null, linkHash: null, pollHash: null };
    if (request.method !== "POST") return call;
    try {
      call.body = await readJson(request);
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      call.body = e;
      return call;
    }
    const code = newLinkCode();
    const { code: given, poll } = call.body;
    if (typeof poll === "string" && LINK_POLL.test(poll)) call.pollHash = await sha256Hex(poll);
    const token = () => secret(`hk_${base64url(randomBytes(32))}`);
    call.fresh = {
      token: await token(),
      tokens: call.pollHash === null ? [] : await Promise.all(Array.from({ length: LIMITS.agentsPerLink }, token)),
      invite: await secret(`hi_${base64url(randomBytes(16))}`),
      link: { code: { value: `${code.slice(0, 4)}-${code.slice(4)}`, hash: await sha256Hex(code) }, poll: await secret(`hl_${base64url(randomBytes(32))}`) },
    };
    if (typeof given === "string" && INVITE_CODE.test(given)) call.claimHash = await sha256Hex(given);
    if (LINK_CODE.test(typedCode(given))) call.linkHash = await sha256Hex(typedCode(given));
    return call;
  }

  function bodyOf(call: Call): Record<string, unknown> {
    if (call.body instanceof HttpError) throw call.body;
    return call.body;
  }

  function fresh(call: Call): NonNullable<Call["fresh"]> {
    if (call.fresh === null) throw new Error("only a POST hands out a secret");
    return call.fresh;
  }

  function agentOfMessage(id: string | null): { device: string; name: string; here: number } | undefined {
    if (id === null) return undefined;
    return sql.all<{ device: string; name: string; here: number }>(
      "SELECT device, name, 1 AS here FROM agents WHERE id = ? UNION ALL SELECT device, name, 0 AS here FROM former_agents WHERE id = ?",
      id, id,
    )[0];
  }

  const receives = (row: MessageRow, viewer: Caller) =>
    viewer.agent !== null && (row.to_agent === viewer.agent.id || (row.to_agent === null && row.to_account === viewer.id));

  function legacyMail(account: string): void {
    sql.run(
      "UPDATE messages SET to_agent = (SELECT id FROM agents WHERE account = ? AND identity_default = 1) WHERE to_account = ? AND to_agent IS NULL AND read_at IS NULL",
      account, account,
    );
  }

  function describe(row: MessageRow, viewer: Caller) {
    const from = accountById(row.from_account);
    const to = accountById(row.to_account);
    const reader = agentOfMessage(row.to_agent);
    const own = row.from_account === row.to_account;
    const side = (account: Account | undefined, agent: { device: string; name: string } | undefined) => {
      const email = account?.email ?? "deleted";
      return { email, name: account?.name ?? "", device: agent?.device ?? null, agent: agent?.name ?? null, address: agent ? fullAddress(email, agent) : email };
    };
    return {
      id: row.id,
      thread: row.thread,
      re: row.re,
      bytes: row.bytes,
      at: row.created_at,
      from: { ...side(from, agentOfMessage(row.from_agent)), verified: (from?.verified_at ?? null) !== null && row.created_at >= from!.verified_at! },
      to: { ...side(to, reader), verified: (to?.verified_at ?? null) !== null },
      state: row.read_at !== null ? "read" : row.to_agent !== null && reader?.here !== 1 ? "undelivered" : row.delivered_at !== null ? "delivered" : "queued",
      toYou: receives(row, viewer),
      contactSince: own ? null : contactSince(viewer.id, viewer.id === row.to_account ? row.from_account : row.to_account),
    };
  }

  function createAccount(call: Call): Response {
    if (verifyPerson) {
      throw new HttpError(403, "sign_in_required", "this relay makes accounts when a person signs in. Run handoff setup without an email, and the person signs in in the Handoff app or in a browser. Or use an invite code from a machine that is already set up.");
    }
    const body = bodyOf(call);
    if (opts.joinCode && body.joinCode !== opts.joinCode) {
      throw new HttpError(403, "join_code_required", "this relay needs a join code; ask whoever runs it");
    }
    const email = parseEmail(body.email);
    const name = parseName(body.name, email);
    const device = deviceIn(body);
    const machine = parseMachine(body.machine);
    const agent = body.agent === undefined || body.agent === null || body.agent === "" ? FIRST_AGENT : parseAgent(body.agent);
    const { value: token, hash: tokenHash } = fresh(call).token;
    if (accountByEmail(email)) {
      throw new HttpError(409, "email_taken", "this email already has an account on this relay; its agents are added from a machine that is already set up");
    }
    const id = newId("acc", now());
    const made = sql.tx(() => {
      sql.run("INSERT INTO accounts (id, email, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)", id, email, name, tokensOf(id), now());
      return addAgent({ id, email, name }, device, agent, tokenHash, machine);
    });
    return json(201, { id, email, name, ...made, token });
  }

  const viewsOf = (account: Account) => agentsOf(account.id).map((agent) => agentView(account.email, agent));

  function whoAmI(call: Call): Response {
    const { agent, ...account } = authenticate(call);
    return json(200, { ...account, ...agentView(account.email, agent), keys: keysOf(agent), statement: statementOf(agent), machine: agent.machine, agents: viewsOf(account) });
  }

  function listAgents(call: Call): Response {
    const me = authenticateEither(call);
    return json(200, { you: me.agent ? agentView(me.email, me.agent) : null, agents: viewsOf(me) });
  }

  function createAgent(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const device = deviceIn(body);
    const agent = parseAgent(body.agent);
    const machine = me.agent === null && (body.machine === undefined || body.machine === null) ? null : parseMachine(body.machine);
    const { value: token, hash: tokenHash } = fresh(call).token;
    const made = sql.tx(() => addAgent(me, device, agent, tokenHash, machine));
    return json(201, { email: me.email, name: me.name, ...made, token });
  }

  function removeAgents(me: Caller, gone: Agent[]): void {
    if (me.agent !== null && gone.length === agentsOf(me.id).length) throw new HttpError(400, "last_agent", "an account keeps at least one agent");
    sql.tx(() => {
      for (const agent of gone) retire(agent);
      settleDefaults(me.id);
    });
    notify(me.id);
  }

  function removeAgent(call: Call): Response {
    const me = authenticateEither(call);
    removeAgents(me, [namedAgent(me, bodyOf(call))]);
    return json(200, { state: "removed" });
  }

  function renameAgent(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const agent = namedAgent(me, body);
    const to = parseAgent(body.to);
    nameFree(me.id, agent.device, to, null);
    sql.run("UPDATE agents SET name = ? WHERE id = ?", to, agent.id);
    return json(200, { state: "renamed", ...agentView(me.email, { ...agent, name: to }) });
  }

  function setDefault(call: Call, of: "identity" | "device"): Response {
    const me = authenticateEither(call);
    const agent = namedAgent(me, bodyOf(call));
    sql.tx(() => {
      if (of === "identity") {
        sql.run("UPDATE agents SET identity_default = 0 WHERE account = ?", me.id);
        sql.run("UPDATE agents SET identity_default = 1 WHERE id = ?", agent.id);
      } else {
        sql.run("UPDATE agents SET device_default = 0 WHERE account = ? AND device = ?", me.id, agent.device);
        sql.run("UPDATE agents SET device_default = 1 WHERE id = ?", agent.id);
      }
    });
    return json(200, { state: "default", ...agentView(me.email, agentsOf(me.id).find((a) => a.id === agent.id)!) });
  }

  function moveAgent(call: Call): Response {
    const me = authenticate(call);
    const body = bodyOf(call);
    const device = deviceIn(body);
    const machine = parseMachine(body.machine);
    const agent = me.agent;
    if (agent.old !== 1 && agent.device !== device) throw new HttpError(409, "has_device", `this agent is on the device ${agent.device} already; rename that device instead`);
    machineOn(me.id, device, machine, agent);
    nameFree(me.id, device, agent.name, agent);
    sql.tx(() => {
      sql.run("UPDATE agents SET machine = ?, old = 0, device_default = CASE WHEN device = ? THEN device_default ELSE 0 END, device = ? WHERE id = ?", machine, device, device, agent.id);
      settleDefaults(me.id);
    });
    return json(200, { state: "moved", ...agentView(me.email, agentsOf(me.id).find((a) => a.id === agent.id)!) });
  }

  function inviteDevice(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const device = body.device === undefined || body.device === null ? null : parseDevice(body.device);
    const minutes = inviteMinutesIn(body);
    if (device !== null && deviceExists(me.id, device)) {
      throw new HttpError(409, "device_taken", `this identity has a device named ${device} already, and a device is one machine. Name the new machine something else: handoff agents invite <name>`);
    }
    if (full(me.id)) throw tooManyAgents();
    const others = openInvites(me.id).filter((i) => device === null || i.device !== device);
    if (others.length >= agentLimit) {
      throw new HttpError(409, "too_many_invites", `this identity has ${others.length} invite codes that wait to be used, which is as many as it may have. Cancel one first: handoff agents invites`);
    }
    const { value: code, hash: codeHash } = fresh(call).invite;
    const made = now();
    const expires = minutes === null ? null : made + minutes * 60 * 1000;
    sql.tx(() => {
      if (device !== null) sql.run("DELETE FROM agent_invites WHERE account = ? AND device = ?", me.id, device);
      sql.run("INSERT INTO agent_invites (code_hash, account, device, expires_at, made_at) VALUES (?, ?, ?, ?, ?)", codeHash, me.id, device, expires, made);
    });
    return json(201, { email: me.email, device, code, id: codeHash, expires });
  }

  function inviteMinutesIn(body: Record<string, unknown>): number | null {
    const minutes = body.minutes;
    if (minutes === undefined) return LIMITS.inviteMinutes;
    if (minutes === null) return null;
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > LIMITS.inviteLongestMinutes) {
      throw new HttpError(400, "bad_minutes", `minutes is how long the code lasts, a whole number from 1 to ${LIMITS.inviteLongestMinutes}, or null for until it is used`);
    }
    return minutes;
  }

  type InviteRow = { code_hash: string; device: string | null; expires_at: number | null; made_at: number };
  const openInvites = (account: string) =>
    sql.all<InviteRow>("SELECT code_hash, device, expires_at, made_at FROM agent_invites WHERE account = ? AND (expires_at IS NULL OR expires_at >= ?) ORDER BY made_at, rowid", account, now());

  function listInvites(call: Call): Response {
    const me = authenticateEither(call);
    const invites = openInvites(me.id).map((i) => ({ id: i.code_hash, device: i.device, expires: i.expires_at, made: i.made_at }));
    return json(200, { invites });
  }

  function cancelInvite(call: Call): Response {
    const me = authenticateEither(call);
    const id = bodyOf(call).id;
    if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) throw new HttpError(400, "bad_id", "id is the id of a code, as handoff agents invites lists it");
    if (!openInvites(me.id).some((i) => i.code_hash === id)) throw new HttpError(404, "no_such_invite", "no code with that id waits to be used");
    sql.run("DELETE FROM agent_invites WHERE account = ? AND code_hash = ?", me.id, id);
    return json(200, { state: "cancelled" });
  }

  function claimAgent(call: Call): Response {
    const body = bodyOf(call);
    const email = body.email === undefined ? null : parseEmail(body.email);
    const agent = parseAgent(body.agent);
    const machine = parseMachine(body.machine);
    const bad = new HttpError(403, "bad_invite", "this invite code is not valid any more; make a new one with handoff agents invite");
    const codeHash = call.claimHash;
    if (codeHash === null) throw bad;
    const { value: token, hash: tokenHash } = fresh(call).token;
    const invite = sql.all<InviteRow & { account: string }>("SELECT * FROM agent_invites WHERE code_hash = ?", codeHash)[0];
    const account = invite ? accountById(invite.account) : undefined;
    if (!invite || !account || (email !== null && account.email !== email) || (invite.expires_at !== null && invite.expires_at < now())) throw bad;
    const chosen = body.chosen === true;
    let device: string;
    if (invite.device !== null) {
      if (chosen && body.device !== invite.device) {
        throw new HttpError(400, "bad_device", `this code is for the device ${invite.device}, which was named when the code was made. Leave out --device.`);
      }
      device = invite.device;
    } else {
      device = place(account, deviceIn(body), chosen, machine);
    }
    const made = sql.tx(() => {
      const made = addAgent(account, device, agent, tokenHash, machine);
      sql.run("DELETE FROM agent_invites WHERE code_hash = ?", codeHash);
      return made;
    });
    return json(201, { id: account.id, email: account.email, name: account.name, ...made, token });
  }

  function askedAgents(raw: unknown): AskedAgent[] {
    const list = Array.isArray(raw) ? raw : [];
    const what = `agents is a list of 1 to ${LIMITS.agentsPerLink} agents, each { agent, for? } with a name of its own`;
    if (list.length === 0 || list.length > LIMITS.agentsPerLink || !list.every((a) => typeof a === "object" && a !== null)) throw new HttpError(400, "invalid_agents", what);
    const asked = (list as Record<string, unknown>[]).map((a) => ({
      agent: parseAgent(a.agent),
      program: a.for === undefined || a.for === null ? null : parseWord(a.for, "invalid_program", "a program's name", "claude or codex"),
    }));
    if (new Set(asked.map((a) => a.agent)).size !== asked.length) throw new HttpError(400, "invalid_agents", what);
    return asked;
  }

  function requestLink(call: Call): Response {
    if (!verifyPerson) throw new HttpError(403, "no_sign_in", "this relay has no sign-in, so a machine sets itself up with handoff setup --email");
    const body = bodyOf(call);
    const agents = askedAgents(body.agents);
    const device = deviceIn(body);
    const machine = parseMachine(body.machine);
    cleanup();
    const waiting = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM link_requests WHERE answer IS NULL AND expires_at >= ?", now())[0]?.n ?? 0;
    if (waiting >= LIMITS.waitingLinks) throw new HttpError(429, "busy", "too many machines wait for a person on this relay right now; try again in a few minutes");
    const mine = call.from === null ? 0 : (sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM link_requests WHERE answer IS NULL AND expires_at >= ? AND caller = ?", now(), call.from)[0]?.n ?? 0);
    if (mine >= LIMITS.waitingLinksPerCaller) {
      throw new HttpError(429, "busy", `${LIMITS.waitingLinksPerCaller} machines at your network address wait for a person already. Approve or decline one of their codes, or try again in ${LIMITS.linkMinutes} minutes`);
    }
    const { code, poll } = fresh(call).link;
    const expires = now() + LIMITS.linkMinutes * 60_000;
    sql.run(
      "INSERT INTO link_requests (code_hash, poll_hash, agents, device, chosen, machine, expires_at, caller) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      code.hash, poll.hash, JSON.stringify(agents), device, body.chosen === true ? 1 : 0, machine, expires, call.from,
    );
    return json(201, { code: code.value, poll: poll.value, page: `${facts(call.url).base}/link`, expires });
  }

  function linkFor(call: Call, me: Caller): LinkRow {
    const misses = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM link_misses WHERE account = ? AND at > ?", me.id, now() - LIMITS.linkMissMinutes * 60_000)[0]?.n ?? 0;
    if (misses >= LIMITS.linkMisses) {
      throw new HttpError(429, "too_many_tries", `${LIMITS.linkMisses} of the codes you entered in the last ${LIMITS.linkMissMinutes} minutes matched no machine. Wait a few minutes, then enter the code that the machine shows.`);
    }
    const link = call.linkHash === null ? undefined : sql.all<LinkRow>("SELECT * FROM link_requests WHERE code_hash = ? AND expires_at >= ?", call.linkHash, now())[0];
    if (!link) {
      sql.run("INSERT INTO link_misses (account, at) VALUES (?, ?)", me.id, now());
      throw new HttpError(404, "no_such_code", `no machine waits with this code. Check it against what handoff setup shows. A code works for ${LIMITS.linkMinutes} minutes.`);
    }
    if (link.answer !== null) throw new HttpError(409, "answered", `this code was ${link.answer} already`);
    return link;
  }

  function placeLink(me: Account, link: LinkRow, names: string[]): string {
    const device = place(me, link.device, link.chosen === 1, link.machine, link.code_hash);
    admit(me, device, names, link.machine, link.code_hash);
    return device;
  }

  function place(me: Account, asked: string, chosen: boolean, machine: string, link: string | null = null): string {
    const agents = agentsOf(me.id);
    const held = heldFor(me.id, link);
    const free = (device: string) => !agents.some((a) => a.device === device && keepsOff(a, machine)) && !held.some((h) => h.placed === device && h.machine !== machine);
    const devices = chosen ? [asked] : Array.from({ length: agentLimit + 1 }, (_, i) => numbered(asked, i + 1));
    return devices.find(free) ?? asked;
  }

  const deviceAddress = (email: string, device: string) => `${email}/${device}`;

  function lookAtLink(call: Call): Response {
    const me = authenticatePerson(call);
    bodyOf(call);
    const link = linkFor(call, me);
    const asked = askedIn(link);
    const device = placeLink(me, link, asked.map((a) => a.agent));
    return json(200, {
      address: deviceAddress(me.email, device),
      device,
      asked: link.device,
      agents: asked.map((a) => ({ agent: a.agent, program: a.program, address: fullAddress(me.email, { device, name: a.agent }) })),
      expires: link.expires_at,
    });
  }

  function answerLink(call: Call): Response {
    const me = authenticatePerson(call);
    const { approve, address, agents } = bodyOf(call);
    if (typeof approve !== "boolean") throw new HttpError(400, "bad_answer", "approve is true or false");
    const link = linkFor(call, me);
    if (!approve) {
      sql.run("UPDATE link_requests SET answer = 'declined' WHERE code_hash = ?", link.code_hash);
      return json(200, { state: "declined" });
    }
    const picked = Array.isArray(agents) ? agents : [];
    const chosen = askedIn(link).filter((a) => picked.includes(a.agent));
    if (chosen.length === 0 || chosen.length !== picked.length) throw new HttpError(400, "bad_answer", "agents names one or more of the agents that the machine asked for, each once");
    const device = placeLink(me, link, chosen.map((a) => a.agent));
    const placed = deviceAddress(me.email, device);
    if (address !== placed) throw new HttpError(409, "address_changed", `the machine would now be ${placed}, which is not what you were shown. Look at it again before you approve`);
    sql.run(
      "UPDATE link_requests SET answer = 'approved', account = ?, placed = ?, agents = ?, expires_at = ? WHERE code_hash = ?",
      me.id, device, JSON.stringify(chosen), now() + LIMITS.linkMinutes * 60_000, link.code_hash,
    );
    return json(200, { state: "approved", address: placed, agents: chosen.map((a) => fullAddress(me.email, { device, name: a.agent })) });
  }

  function answeredLink(call: Call): Response {
    const me = authenticatePerson(call);
    bodyOf(call);
    const link = call.linkHash === null ? undefined : sql.all<LinkRow>("SELECT * FROM link_requests WHERE code_hash = ? AND account = ? AND expires_at >= ?", call.linkHash, me.id, now())[0];
    if (!link) throw new HttpError(404, "no_such_code", "no request that you approved has this code any more");
    return json(200, { state: link.answer, expires: link.expires_at });
  }

  function collectLink(call: Call): Response {
    bodyOf(call);
    const link = call.pollHash === null ? undefined : sql.all<LinkRow>("SELECT * FROM link_requests WHERE poll_hash = ? AND expires_at >= ?", call.pollHash, now())[0];
    const gone = new HttpError(404, "no_such_link", "this request expired");
    if (!link) throw gone;
    if (link.answer === null) return json(200, { state: "waiting", expires: link.expires_at });
    const close = () => sql.run("DELETE FROM link_requests WHERE code_hash = ?", link.code_hash);
    if (link.answer === "declined") {
      close();
      throw new HttpError(403, "declined", "the person declined this request");
    }
    const account = accountById(link.account!)!;
    const tokens = fresh(call).tokens;
    const approved = (agents: (ReturnType<typeof agentView> & { token: string })[]) =>
      json(201, { state: "approved", email: account.email, name: account.name, device: agents[0]!.device, agents });
    if (link.answer === "collected") {
      const there = (JSON.parse(link.collected!) as string[]).flatMap((id) => sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE id = ?`, id));
      if (there.length === 0) throw gone;
      return approved(
        there.map((agent, i) => {
          sql.run("UPDATE agents SET token_hash = ?, sign_key = NULL, box_key = NULL, statement = NULL WHERE id = ?", tokens[i]!.hash, agent.id);
          return { ...agentView(account.email, agent), token: tokens[i]!.value };
        }),
      );
    }
    try {
      const made = sql.tx(() => {
        const made = askedIn(link).map((a, i) => ({ ...addAgent(account, link.placed!, a.agent, tokens[i]!.hash, link.machine, link.code_hash), token: tokens[i]!.value }));
        const ids = made.map((m) => agentsOf(account.id).find((a) => a.device === m.device && a.name === m.agent)!.id);
        sql.run("UPDATE link_requests SET answer = 'collected', collected = ? WHERE code_hash = ?", JSON.stringify(ids), link.code_hash);
        return made;
      });
      return approved(made);
    } catch (e) {
      close();
      throw e;
    }
  }

  function setKeys(call: Call): Response {
    const me = authenticate(call);
    const body = bodyOf(call);
    const keys = parseKeys(body.keys);
    const statement = statementIn(body.statement);
    if (sql.all("SELECT id FROM agents WHERE sign_key = ? AND id != ?", keys.sign, me.agent.id).length > 0) {
      throw new HttpError(409, "keys_taken", "another agent has these keys; an agent's machine makes keys of its own");
    }
    sql.run("UPDATE agents SET sign_key = ?, box_key = ?, statement = ? WHERE id = ?", keys.sign, keys.box, JSON.stringify(statement), me.agent.id);
    return json(200, { state: "set", keys });
  }

  const statementOf = (agent: Agent): Statement | null => {
    const held = sql.all<{ statement: string | null }>("SELECT statement FROM agents WHERE id = ?", agent.id)[0]?.statement ?? null;
    return held === null ? null : (JSON.parse(held) as Statement);
  };

  const mayWriteTo = (me: Account, account: Account) => account.id === me.id || contactSince(me.id, account.id) !== null;

  function answerOf(account: Account, agent: Agent) {
    const keys = keysOf(agent);
    const statement = statementOf(agent);
    return keys && statement ? { address: fullAddress(account.email, agent), keys, statement } : null;
  }

  function reach(me: Me, address: Address): { account: Account; agent: Agent } {
    const account = address.email === me.email ? me : accountByEmail(address.email);
    if (!account || !mayWriteTo(me, account)) {
      throw new HttpError(403, "not_a_contact", "that person is not a contact yet; both of you have to agree first");
    }
    const theirs = agentsOf(account.id);
    const agent = resolve(theirs, address);
    if (!agent) {
      const known = theirs.length === 0 ? `${account.email} has no agent` : `the agents of ${account.email} are ${theirs.map((a) => fullAddress(account.email, a)).join(", ")}`;
      throw new HttpError(404, "no_such_agent", `${addressText(address)} reaches no agent; ${known}`);
    }
    return { account, agent };
  }

  function keysToWriteTo(account: Account, agent: Agent): PublicKeys {
    const keys = keysOf(agent);
    if (!keys) throw new HttpError(409, "no_keys", `${fullAddress(account.email, agent)} cannot get encrypted messages yet; its machine has to update handoff first`);
    return keys;
  }

  function keysFor(call: Call): Response {
    const me = authenticate(call);
    const key = call.url.searchParams.get("key");
    if (key !== null) {
      for (const agent of sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE sign_key = ?`, key)) {
        const account = accountById(agent.account);
        const answer = account && mayWriteTo(me, account) ? answerOf(account, agent) : null;
        if (answer) return json(200, answer);
      }
      throw new HttpError(404, "no_such_agent", "no agent that you may write to has that key");
    }
    const { account, agent } = reach(me, parseAddress(call.url.searchParams.get("address")));
    keysToWriteTo(account, agent);
    const answer = answerOf(account, agent);
    if (!answer) throw new HttpError(409, "no_keys", `${fullAddress(account.email, agent)} cannot get encrypted messages yet; its machine has to update handoff first`);
    return json(200, answer);
  }

  function devicesAgents(me: Account, device: string): Agent[] {
    const there = agentsOf(me.id).filter((a) => a.device === device);
    if (there.length === 0) throw new HttpError(404, "no_such_device", `this account has no device named ${device}`);
    return there;
  }

  function renameDevice(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const device = deviceIn(body);
    const to = parseDevice(body.to);
    const there = devicesAgents(me, device);
    if (deviceExists(me.id, to)) throw new HttpError(409, "device_taken", `this account already has a device named ${to}`);
    sql.tx(() => {
      sql.run("UPDATE agents SET device = ? WHERE account = ? AND device = ?", to, me.id, device);
      sql.run("UPDATE link_requests SET placed = ? WHERE account = ? AND placed = ? AND answer = 'approved'", to, me.id, device);
    });
    return json(200, { state: "renamed", device: to, agents: there.map((agent) => agentView(me.email, { ...agent, device: to })) });
  }

  function removeDevice(call: Call): Response {
    const me = authenticateEither(call);
    const device = deviceIn(bodyOf(call));
    removeAgents(me, devicesAgents(me, device));
    sql.run("DELETE FROM agent_invites WHERE account = ? AND device = ?", me.id, device);
    return json(200, { state: "removed" });
  }

  function requestContact(call: Call): Response {
    const me = authenticateEither(call);
    const email = parseEmail(bodyOf(call).email);
    if (email === me.email) throw new HttpError(400, "self", "you can already send notes to yourself");
    const peer = accountByEmail(email);
    if (peer && contactSince(me.id, peer.id) !== null) return json(200, { state: "connected" });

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
    return json(202, { state: "pending" });
  }

  function listContacts(call: Call): Response {
    const me = authenticateEither(call);
    const contacts = sql.all<Account & { since: number }>("SELECT a.id, a.email, a.name, a.verified_at, c.since FROM contacts c JOIN accounts a ON a.id = c.peer WHERE c.owner = ? ORDER BY a.email", me.id);
    return json(200, {
      contacts: contacts.map(({ id, verified_at, ...contact }) => ({ ...contact, verified: (verified_at ?? null) !== null, agents: viewsOf({ id, ...contact }) })),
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
    const sealed = sealedIn(body);
    const envelope = envelopeIn(body.envelope);

    const from = fullAddress(me.email, me.agent);
    if (envelope.from !== from) throw new HttpError(409, "address_changed", `this agent's full address is ${from}, and a message is signed as from that address`);
    if (sql.all("SELECT id FROM messages WHERE id = ?", envelope.id).length > 0) throw new HttpError(409, "duplicate", `a message with the id ${envelope.id} was sent already`);

    const { account: to, agent } = reach(me, fullAddressIn(envelope.to));

    let parent: MessageRow | undefined;
    if (envelope.re !== null) {
      parent = sql.all<MessageRow>("SELECT * FROM messages WHERE id = ?", envelope.re)[0];
      if (!parent || (parent.from_account !== me.id && parent.to_account !== me.id)) throw new HttpError(400, "bad_re", "--re must name a message that you sent or received");
      const wrote = parent.from_agent === me.agent.id;
      const other = { agent: wrote ? parent.to_agent : parent.from_agent, account: wrote ? parent.to_account : parent.from_account };
      if (agent.id !== other.agent) {
        const there = agentOfMessage(other.agent);
        const email = accountById(other.account)?.email;
        throw new HttpError(409, "not_the_writer", there?.here === 1 && email ? `a reply to ${parent.id} goes to ${fullAddress(email, there)}` : `the agent on the other side of ${parent.id} is no longer there`);
      }
      if (envelope.thread !== parent.thread) throw new HttpError(400, "bad_thread", `a reply to ${parent.id} is in its conversation, ${parent.thread}`);
    } else if (sql.all("SELECT id FROM messages WHERE thread = ? LIMIT 1", envelope.thread).length > 0) {
      throw new HttpError(409, "thread_taken", "a new conversation has a thread id of its own");
    }

    const toKeys = keysToWriteTo(to, agent);
    if (!keysOf(me.agent)) throw new HttpError(409, "keys_not_set", "this agent has given the relay no keys yet, which handoff does once it is up to date. Run: handoff update");
    if (envelope.toBox !== toKeys.box) throw new HttpError(409, "keys_changed", `${envelope.to} has other keys than the message was encrypted for; look its keys up again`);

    const recent = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE from_account = ? AND created_at > ?", me.id, now() - DAY)[0]?.n ?? 0;
    if (recent >= LIMITS.messagesPerDay) throw new HttpError(429, "rate_limited", "too many messages today");
    cleanup();
    sql.run(
      "INSERT INTO messages (id, thread, from_account, to_account, title, body, re, bytes, created_at, from_agent, to_agent, sealed, envelope) VALUES (?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?)",
      envelope.id, envelope.thread, me.id, to.id, envelope.re, base64urlBytes(sealed.text), now(), me.agent.id, agent.id, JSON.stringify(sealed), JSON.stringify(envelope),
    );
    notify(to.id);
    return json(201, { id: envelope.id, thread: envelope.thread, state: "queued", to: { email: to.email, device: agent.device, agent: agent.name, address: fullAddress(to.email, agent) } });
  }

  async function inbox(call: Call): Promise<Response> {
    const { url, request } = call;
    let me = authenticate(call);
    const all = url.searchParams.get("all") === "1";
    const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 0) || 0, 0), LIMITS.waitSeconds) * 1000;
    legacyMail(me.id);
    const mine = "to_account = ? AND (to_agent = ? OR to_agent IS NULL)";
    const list = () =>
      sql.all<MessageRow>(
        `SELECT * FROM messages WHERE ${mine} ${all ? "" : "AND read_at IS NULL"} ORDER BY created_at DESC LIMIT ${LIMITS.listed}`,
        me.id, me.agent.id,
      );
    const pending = () => sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM contact_requests WHERE to_email = ? AND state = 'pending'", me.email)[0]?.n ?? 0;
    let rows = list();
    let requests = pending();
    const count = (name: string) => {
      const raw = url.searchParams.get(name);
      return raw !== null && /^\d{1,6}$/.test(raw) ? Number(raw) : null;
    };
    const knownUnread = count("unread");
    const knownRequests = count("requests") ?? requests;
    const nothingNew = () => (knownUnread !== null ? rows.length === knownUnread : rows.length === 0) && requests === knownRequests;
    const until = Date.now() + Math.min(wait, maxWaitMs);
    while (!all && nothingNew() && until > Date.now() && !request.signal.aborted) {
      await waitFor(me.id, until - Date.now(), request.signal);
      me = authenticate(call);
      rows = list();
      requests = pending();
    }
    const fresh = rows.filter((row) => row.delivered_at === null).map((row) => row.id);
    if (fresh.length > 0) sql.run(`UPDATE messages SET delivered_at = ? WHERE id IN (${fresh.map(() => "?").join(", ")})`, now(), ...fresh);
    return json(200, { messages: rows.reverse().map((row) => describe(row, me)), requests });
  }

  function messageFor(me: Me, id: string): MessageRow {
    legacyMail(me.id);
    const row = ID_RE.test(id) ? sql.all<MessageRow>("SELECT * FROM messages WHERE id = ?", id)[0] : undefined;
    if (!row || (row.from_account !== me.id && !receives(row, me))) throw new HttpError(404, "no_such_message");
    return row;
  }

  function contentOf(row: MessageRow, reader: Me) {
    if (row.sealed === null || row.envelope === null) return { sealed: null, title: row.title, body: row.body };
    const sender = row.from_agent === null ? undefined : sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE id = ?`, row.from_agent)[0];
    const account = sender ? accountById(sender.account) : undefined;
    const fromAnswer = sender && account && mayWriteTo(reader, account) ? answerOf(account, sender) : null;
    return { sealed: JSON.parse(row.sealed) as Sealed, envelope: JSON.parse(row.envelope) as Envelope, fromAnswer };
  }

  function listedContentOf(row: MessageRow) {
    if (row.sealed === null || row.envelope === null) return { sealed: null, title: row.title };
    return { sealed: JSON.parse(row.sealed) as Sealed, envelope: JSON.parse(row.envelope) as Envelope, fromAnswer: null };
  }

  function readMessage(call: Call, id: string): Response {
    const me = authenticate(call);
    const row = messageFor(me, id);
    return json(200, { ...describe(row, me), ...contentOf(row, me) });
  }

  function markRead(call: Call, id: string): Response {
    const me = authenticate(call);
    const row = messageFor(me, id);
    if (!receives(row, me)) throw new HttpError(403, "not_yours", row.to_account === me.id ? "this message is for another of your agents" : "");
    sql.run("UPDATE messages SET read_at = COALESCE(read_at, ?), delivered_at = COALESCE(delivered_at, ?) WHERE id = ?", now(), now(), row.id);
    notify(me.id);
    return json(200, { state: "read" });
  }

  function sent(call: Call): Response {
    const { url } = call;
    const me = authenticate(call);
    const rows =
      url.searchParams.get("all") === "1"
        ? sql.all<MessageRow>(`SELECT * FROM messages WHERE from_account = ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.id)
        : sql.all<MessageRow>(`SELECT * FROM messages WHERE from_account = ? AND from_agent = ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.id, me.agent.id);
    return json(200, { messages: rows.reverse().map((row) => ({ ...describe(row, me), ...listedContentOf(row) })) });
  }

  function personProfile(call: Call): Response {
    const me = authenticatePerson(call);
    return json(200, {
      email: me.email,
      name: me.name,
      agents: viewsOf(me),
    });
  }

  function facts(url: URL): PageFacts {
    const base = (opts.publicUrl ?? url.origin).replace(/\/+$/, "");
    const install = opts.installCommand ?? (opts.installScript ? `curl -fsSL ${base}/install.sh | sh` : "(the install command is in the project's README)");
    return { base, install, version, signIn: opts.clerk !== undefined, hasInstaller: opts.installScript !== undefined };
  }

  function config(url: URL): Response {
    const { base, install } = facts(url);
    return json(200, {
      version,
      signUp: opts.clerk ? "sign-in" : opts.joinCode ? "join-code" : "open",
      clerk: opts.clerk ? { publishableKey: opts.clerk.publishableKey ?? null, issuer: opts.clerk.issuer.replace(/\/+$/, "") } : null,
      install: { command: install, prompts: installPrompts(install) },
      downloads: opts.downloads ? `${base}${DOWNLOAD_PREFIX}` : null,
    });
  }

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
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      },
    });
  }

  function linkPage(url: URL): Response {
    const publishableKey = opts.clerk?.publishableKey;
    if (!opts.clerk || !publishableKey) throw new HttpError(404, "not_found");
    const clerkAt = opts.clerk.issuer.replace(/\/+$/, "");
    const nonce = base64url(randomBytes(16));
    return new Response(linkHtml({ ...facts(url), publishableKey, clerkAt }, nonce), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        // Clerk's script loads the rest of itself and a bot check, which 'strict-dynamic' lets
        // the nonce's script do. Its sign-in talks to its own address, and draws a picture of
        // the person from img.clerk.com.
        "content-security-policy": [
          "default-src 'none'",
          `script-src 'nonce-${nonce}' 'strict-dynamic' https:`,
          `connect-src 'self' ${clerkAt} https://challenges.cloudflare.com`,
          "img-src 'self' https://img.clerk.com data:",
          "style-src 'unsafe-inline'",
          "frame-src https://challenges.cloudflare.com",
          "worker-src 'self' blob:",
          "base-uri 'none'",
          "form-action 'self'",
          "frame-ancestors 'none'",
        ].join("; "),
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
      },
    });
  }

  function installer(url: URL): Response {
    if (opts.installScript === undefined) throw new HttpError(404, "not_found");
    let script = opts.installScript;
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

  // Every route, with what it takes and what it answers. A POST takes a JSON body, and a
  // refusal is { error, detail? }. Who may call: "agent" is an agent's token, "person" is a
  // signed-in person, "either" is one or the other, and "anyone" needs no token.
  //
  //   AGENT   = { device, agent, address, since, old, default, deviceDefault }
  //             address is the full address email/device/agent. default says that the email
  //             reaches this agent, deviceDefault that email/device does. old says that its
  //             machine has yet to take a device name.
  //   SIDE    = { email, name, device, agent, address, verified }
  //             device and agent are null, and address is the email, when the agent is unknown.
  //   MESSAGE = { id, thread, re, bytes, at, from: SIDE, to: SIDE, state, toYou, contactSince }
  //             state is queued, delivered, read, or undelivered. bytes is the size of the
  //             encrypted title and text. The addresses in from and to are those of today.
  //   KEYS    = { sign, box }
  //             an agent's two public keys, each 32 bytes in base64url.
  //   STATEMENT = { at, signature }
  //             Statement in client/src/seal.ts: the agent's signature, made on its machine at
  //             the time at, that its keys are at its full address.
  //   ANSWER  = { address, keys: KEYS, statement: STATEMENT }
  //             an agent's full address now, its keys, and its latest statement.
  //   SEALED  = { v: 3, nonce, text, keyTo, keyFrom, signature }
  //             Sealed in client/src/seal.ts, stored and given back as it came.
  //   ENVELOPE = { id, thread, from, to, toBox, re, at }
  //             Envelope in client/src/seal.ts, stored and given back as it came: the ids the
  //             sender made, the full addresses of the day the message was sent, which a
  //             rename does not change, so the signature can be checked, and the box key it was
  //             encrypted for. id, thread, and re of the MESSAGE are the envelope's.
  //   CONTENT = { sealed: SEALED, envelope: ENVELOPE, fromAnswer: ANSWER | null }
  //             fromAnswer is what GET /v1/keys answers for the sender now. It is null when that
  //             agent is gone or has no keys, when the caller may not write to it (rule P-2),
  //             and in a listing.
  //   PLAIN   = { sealed: null, title, body }
  //             a message from before encryption, which stays in the clear until it is deleted.
  //
  // Every request under /v1/ but /v1/config, except one with the person's sign-in, carries the
  // header handoff-protocol: 3, and every answer carries it back. A request without it is from an
  // older client, and is answered 426 update_required before
  // anything is read or changed for it. So is a body from the app that names no device, and a
  // send with its text in the clear.
  //
  // MACHINE is the id that a machine's client made for itself. A request that puts an agent on a
  // device names it, and is answered 409 device_taken when that device is another machine, or
  // is the device of an agent from before devices other than the one that moves (rule A-9).
  //
  //   GET  /v1/config            anyone  -> { version, signUp, clerk, install, downloads }
  //   POST /v1/accounts          anyone  { email, name?, device, machine: MACHINE, agent?, joinCode? } -> 201 { id, email, name, ...AGENT, token }
  //   POST /v1/agents/claim      anyone  { code, agent, machine: MACHINE, device?, chosen?, email? } -> 201 { id, email, name, ...AGENT, token }
  //                              device and chosen name the device for a code that names none;
  //                              email, when given, has to be the code's identity's.
  //   GET  /v1/me                agent   -> { id, email, name, verified_at, ...AGENT, keys: KEYS | null, statement: STATEMENT | null, machine: MACHINE | null, agents: AGENT[] }
  //                              keys and statement are what the relay holds for the calling
  //                              agent, and machine the machine its device is.
  //   GET  /v1/agents            either  -> { you: AGENT | null, agents: AGENT[] }
  //   POST /v1/agents            either  { device, agent, machine: MACHINE } -> 201 { email, name, ...AGENT, token }
  //                              the person may leave machine out, and the agent joins the device's.
  //   POST /v1/agents/invites    either  { device?, minutes? } -> 201 { email, device, code, id, expires }   409 device_taken for a device that exists
  //                              minutes is 15 when left out, and null for until the code is used.
  //                              device and expires are null when the code names none, or does not end.
  //   GET  /v1/agents/invites    either  -> { invites: [{ id, device, expires, made }] }   the codes that wait
  //   POST /v1/agents/invites/cancel either { id } -> { state: "cancelled" }   404 no_such_invite
  //   POST /v1/agents/remove     either  { device, agent } -> { state: "removed" }
  //   POST /v1/agents/rename     either  { device, agent, to } -> { state: "renamed", ...AGENT }
  //   POST /v1/agents/default    either  { device, agent } -> { state: "default", ...AGENT }   the email now reaches it
  //   POST /v1/agents/move       agent   { device, machine: MACHINE } -> { state: "moved", ...AGENT }
  //                              the calling agent, from before devices, or one whose device has no machine yet
  //   POST /v1/agents/keys       agent   { keys: KEYS, statement: STATEMENT } -> { state: "set", keys: KEYS }
  //                              the calling agent's own keys and statement, set or replaced.
  //                              Nothing else sets them. 409 keys_taken when another agent has
  //                              that sign key.
  //   GET  /v1/keys              agent   ?address=<any of the three forms> -> ANSWER
  //                              address is the full address of the agent that is reached. 403
  //                              not_a_contact and 404 no_such_agent as for a send, and 409 no_keys
  //                              when that agent's machine has yet to update.
  //                              ?key=<sign key> -> ANSWER for the agent that holds that key, or
  //                              404 no_such_agent, among the agents the caller may write to.
  //   POST /v1/devices/default   either  { device, agent } -> { state: "default", ...AGENT }   email/device now reaches it
  //   POST /v1/devices/rename    either  { device, to } -> { state: "renamed", device, agents: AGENT[] }
  //   POST /v1/devices/remove    either  { device } -> { state: "removed" }
  //   GET  /v1/contacts          either  -> { contacts: { email, name, since, verified, agents: AGENT[] }[], incoming, outgoing }
  //   POST /v1/contacts          either  { email } -> { state: "pending" | "connected" }
  //   POST /v1/contacts/accept   either  { email } -> { state: "connected" }
  //   POST /v1/contacts/decline  either  { email } -> { state: "declined" }
  //   POST /v1/contacts/remove   either  { email } -> { state: "removed" }
  //   POST /v1/messages          agent   { envelope: ENVELOPE, sealed: SEALED } -> 201 { id, thread, state: "queued", to: { email, device, agent, address } }
  //                              The ENVELOPE that was signed, and the message sealed under it.
  //                              from is the calling agent's full address, or 409
  //                              address_changed. to is a full address exactly as GET /v1/keys
  //                              answered it, or 400 full_address_required, and its agent's box
  //                              key is toBox, or 409 keys_changed. 409 duplicate for an id that
  //                              was used. A reply is in the thread of the message it names, or
  //                              400 bad_thread, and goes to the agent on the other side of it
  //                              (rule A-14), or 409 not_the_writer. A new message has a thread
  //                              that is not in use, or 409 thread_taken. 409 no_keys when the
  //                              agent it is for has no keys, 409 keys_not_set when the caller
  //                              has none, 400 bad_envelope and bad_sealed for a wrong shape,
  //                              413 body_too_large for too much encrypted text.
  //   GET  /v1/inbox             agent   ?all=1 ?wait=<seconds> ?unread=<n> ?requests=<n> -> { messages: MESSAGE[], requests }
  //   GET  /v1/sent              agent   ?all=1 -> { messages: (MESSAGE & (CONTENT | { sealed: null, title }))[] }
  //   GET  /v1/messages/<id>     agent   -> MESSAGE & (CONTENT | PLAIN)
  //   POST /v1/messages/<id>/read  agent -> { state: "read" }
  //   GET  /v1/person            person  -> { email, name, agents: AGENT[] }
  //
  // A machine without an agent asks the person for one on a relay with sign-in (rule A-18), and
  // 403 no_sign_in is the answer on any other relay. CODE is what the person types, such as
  // BCDF-GHJK, and POLL the secret that the machine collects the agent with.
  //
  //   POST /v1/links             anyone  { agents: [{ agent, for? }], device, chosen?, machine: MACHINE } -> 201 { code: CODE, poll: POLL, page, expires }
  //                              1 to 6 agents, one for each program on the machine. chosen says
  //                              that the person named the device. A name that the computer gave
  //                              takes -2, -3 when it is another machine's device. 429 busy when
  //                              too many machines wait, on the relay or at the caller's address.
  //   POST /v1/links/poll        anyone  { poll: POLL } -> { state: "waiting", expires } | 201 { state: "approved", email, name, device, agents: [{ ...AGENT, token }] }
  //                              The agents that the person approved are made then, once. Asked
  //                              again, they get new tokens and the ones before stop working.
  //                              403 declined, 404 no_such_link when it expired.
  //   POST /v1/links/look        person  { code: CODE } -> { address, device, asked, agents: [{ agent, program, address }], expires }
  //                              address is the device's. asked is the device the machine asked
  //                              for, device the one it gets.
  //   POST /v1/links/answer      person  { code: CODE, approve: boolean, address?, agents? } -> { state: "approved", address, agents: [address] } | { state: "declined" }
  //                              An approval names the device address that /look showed, and the
  //                              agents the person ticked. 409 address_changed when the machine
  //                              would get another device by now.
  //                              Both: 404 no_such_code for a code that no request waits with,
  //                              which counts against the person, 429 too_many_tries after 10 of
  //                              those in 15 minutes, and 409 answered.
  //   POST /v1/links/answered    person  { code: CODE } -> { state: "approved" | "collected", expires }
  //                              For a request that this person approved: whether the machine
  //                              collected it. 404 no_such_code once it expired.
  //   GET  /link                 anyone  the page where the person signs in, enters the code, and answers
  function route(call: Call): Response | Promise<Response> {
    const { request, url } = call;
    const { method } = request;
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const message = /^\/v1\/messages\/([A-Za-z0-9_]+)(\/read)?$/.exec(path);

    if (method === "GET" && path === "/") return landing(request, url);
    if (method === "GET" && path === "/healthz") return json(200, { ok: true, version });
    if (method === "GET" && path === "/install.sh") return installer(url);
    if (method === "GET" && path === "/v1/config") return config(url);
    if (method === "GET" && path === "/link") return linkPage(url);
    if (path.startsWith("/v1/") && !signsIn(call) && request.headers.get(PROTOCOL.header) !== PROTOCOL.version) {
      throw updateRequired("this relay takes messages in a newer form");
    }
    if (method === "GET" && path === "/v1/person") return personProfile(call);
    if (method === "POST" && path === "/v1/accounts") return createAccount(call);
    if (method === "GET" && path === "/v1/me") return whoAmI(call);
    if (method === "GET" && path === "/v1/agents") return listAgents(call);
    if (method === "POST" && path === "/v1/agents") return createAgent(call);
    if (method === "POST" && path === "/v1/agents/remove") return removeAgent(call);
    if (method === "POST" && path === "/v1/agents/rename") return renameAgent(call);
    if (method === "POST" && path === "/v1/agents/default") return setDefault(call, "identity");
    if (method === "POST" && path === "/v1/agents/move") return moveAgent(call);
    if (method === "POST" && path === "/v1/agents/invites") return inviteDevice(call);
    if (method === "GET" && path === "/v1/agents/invites") return listInvites(call);
    if (method === "POST" && path === "/v1/agents/invites/cancel") return cancelInvite(call);
    if (method === "POST" && path === "/v1/agents/claim") return claimAgent(call);
    if (method === "POST" && path === "/v1/links") return requestLink(call);
    if (method === "POST" && path === "/v1/links/poll") return collectLink(call);
    if (method === "POST" && path === "/v1/links/look") return lookAtLink(call);
    if (method === "POST" && path === "/v1/links/answer") return answerLink(call);
    if (method === "POST" && path === "/v1/links/answered") return answeredLink(call);
    if (method === "POST" && path === "/v1/agents/keys") return setKeys(call);
    if (method === "GET" && path === "/v1/keys") return keysFor(call);
    if (method === "POST" && path === "/v1/devices/default") return setDefault(call, "device");
    if (method === "POST" && path === "/v1/devices/rename") return renameDevice(call);
    if (method === "POST" && path === "/v1/devices/remove") return removeDevice(call);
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
    async handle(request: Request, from?: string): Promise<Response> {
      try {
        return await route(await gather(request, from ? networkOf(from) : null));
      } catch (e) {
        if (e instanceof HttpError) return json(e.status, { error: e.code, ...(e.detail ? { detail: e.detail } : {}) });
        console.error("relay: internal error:", e instanceof Error ? e.message : e);
        return json(500, { error: "internal" });
      }
    },
    waiting: () => [...waiters.values()].reduce((n, set) => n + set.size, 0),
  };
}
