import { createVerifier, looksLikeJwt, TokenError, type ClerkOptions, type Person } from "./clerk.ts";
import { DOWNLOAD_PREFIX } from "./downloads.ts";
import { installPrompts, landingHtml, landingText, linkHtml, PROCESSOR_HINTS, visitorOf, type PageFacts } from "./page.ts";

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
  /** The installer for Windows, in PowerShell. When set, the relay serves it at /install.ps1, and says how to run it next to the install command. */
  windowsInstallScript?: string;
  downloads?: boolean;
  version?: string;
  now?: () => number;
  maxWaitMs?: number;
  agentsPerAccount?: number;
  /** How a call from one part of the relay reaches a mailbox. A test gives a way that fails, to see the call kept and tried again (rule S-6). */
  between?: (mailboxes: Mailboxes) => Mailboxes;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

export interface Outgoing {
  sealed: Sealed;
  envelope: Envelope;
  channel: "join" | "resume" | null;
  bytes: number;
}

export type AccountId = string & { readonly brand: "AccountId" };

/** A message that the sender's mailbox stored and gives the reader's mailbox to store. The agents are those that the sender's mailbox found. */
export interface Delivery {
  from: { account: AccountId; agent: string };
  to: { account: AccountId; agent: string };
  sealed: Sealed;
  envelope: Envelope;
  channel: Outgoing["channel"];
  bytes: number;
  /** When the sender's mailbox took the message. Both records keep it, so they expire together. */
  at: number;
}

/** A reader's mailbox's word to the sender's that a message was delivered, and read when read is set. */
export interface Receipt {
  id: string;
  reader: AccountId;
  delivered: number;
  read: number | null;
}

/** One end of a channel tells the other end's mailbox when the channel closes (rule A-21). */
export interface Closing {
  thread: string;
  by: AccountId;
  at: number;
}

/** A refusal that the reader's mailbox gives a delivery. It is the send's answer. */
export type Refusal = Reply;

/** An account as the directory has it, and as its copies show it. */
export interface AccountFacts {
  id: AccountId;
  email: string;
  name: string;
  verified_at: number | null;
}

/** An agent as the mailboxes of its account's contacts know it. */
export interface PublicAgent {
  id: string;
  device: string;
  name: string;
  created_at: number;
  old: number;
  identity_default: number;
  device_default: number;
  sign_key: string | null;
  box_key: string | null;
  statement: Statement | null;
}

/** An agent as its own account's mailbox knows it: also the hash of its token, and its machine. */
export interface OwnAgent extends PublicAgent {
  token_hash: string;
  machine: string | null;
}

/** An agent that was removed, which messages still name. The directory keeps it for keepDays. */
export interface FormerAgent {
  id: string;
  device: string;
  name: string;
}

export interface Contact {
  account: AccountFacts;
  since: number;
  agents: PublicAgent[];
  former: FormerAgent[];
}

/** A mailbox's copy of what the directory knows of its account (rule S-3). Only the directory makes one, and version grows with each change. */
export interface Identity {
  version: number;
  account: AccountFacts;
  agents: OwnAgent[];
  former: FormerAgent[];
  contacts: Contact[];
  /** The requests for contact that wait: from others to this account, and from it to others. */
  incoming: { email: string; name: string; at: number; verified: boolean }[];
  outgoing: { email: string; at: number }[];
}

/** One account's messages. Each call is plain data, and can be repeated with no other effect (rule S-6). */
export interface Mailbox {
  /** From the directory. A copy with a lower version than the one held changes nothing. */
  identity(copy: Identity): Promise<void>;
  /** From the sender's mailbox. null when the message is stored, also when it was stored before. */
  deliver(delivery: Delivery): Promise<Refusal | null>;
  receipts(batch: Receipt[]): Promise<void>;
  closes(closing: Closing): Promise<void>;
  /** An agent's own request, which forMailbox picks, by the hash of its token. */
  handle(request: Request, tokenHash: string): Promise<Response>;
  send(tokenHash: string, outgoing: Outgoing): Promise<Reply>;
  /** Removes the messages that are kept no longer, and tries again the calls that its outbox holds. */
  cleanup(): Promise<void>;
}

export interface Mailboxes {
  of(account: AccountId): Mailbox;
}

export interface Core {
  handle(request: Request, from?: string): Promise<Response>;
  confirm(agentHash: string | null): Promise<Reply | null>;
  send(agentHash: string | null, outgoing: Outgoing): Promise<Reply>;
  cleanup(): Promise<void>;
}

export interface Relay extends Core {
  waiting(): number;
}

const TEXT_BYTES = 64 * 1024;
const SEALED_TEXT_BYTES = 40 + 1 + 120 * 4 + 1 + TEXT_BYTES + 16;

export const LIMITS = {
  requestBytes: Math.ceil((SEALED_TEXT_BYTES * 4) / 3) + 4 * 1024,
  bodyBytes: TEXT_BYTES,
  sealedBytes: SEALED_TEXT_BYTES,
  nameChars: 40,
  agentChars: 24,
  agentsPerAccount: 10,
  inviteMinutes: 15,
  inviteLongestMinutes: 365 * 24 * 60,
  /** The longest a computer's request to join waits for the person, and then for the computer to collect its agent (rule A-13): its invite's time, at most a day. */
  joinLongestMinutes: 24 * 60,
  /** How long the text of an approval may be. It names the account's agents, ten at most. */
  approvalChars: 8 * 1024,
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
     code_hash TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT, expires_at INTEGER, made_at INTEGER NOT NULL, maker TEXT NOT NULL)`;

// A computer's request to join an account with an invite (rule A-13), which the invite's maker
// approves or declines. sign and box are the public keys that the computer made for its agent,
// and proof the HMAC of the request under the invite's secret, which only the maker's machine
// can check. state is waiting, approved, or declined. An approved one holds what the computer
// collects once: the statement and signature of the approval, the signer's address and keys
// as JSON, the new agent's id, and its token, which is kept only until then.
const JOINS_TABLE = `CREATE TABLE IF NOT EXISTS join_requests (
     id TEXT PRIMARY KEY, invite TEXT NOT NULL, account TEXT NOT NULL, machine TEXT NOT NULL,
     device TEXT NOT NULL, agent TEXT NOT NULL, program TEXT, sign TEXT NOT NULL, box TEXT NOT NULL,
     proof TEXT NOT NULL, asked_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL,
     statement TEXT, signature TEXT, signer TEXT, token TEXT, made TEXT)`;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (
     id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
     verified_at INTEGER, clerk_sub TEXT)`,
  ...AGENT_TABLES,
  `CREATE TABLE IF NOT EXISTS former_agents (
     id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, name TEXT NOT NULL, removed_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS former_agents_of ON former_agents (account)`,
  // The version of the last copy that the directory made of each account for its mailbox (rule S-3).
  `CREATE TABLE IF NOT EXISTS identity_versions (account TEXT PRIMARY KEY, version INTEGER NOT NULL)`,
  INVITES_TABLE,
  JOINS_TABLE,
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
];

// A message between two accounts has two records, the sender's and the reader's, and one
// between two agents of one account has one. owner is the account whose record it is. The
// reader's record holds when the message was delivered and read, and the sender's learns it
// from receipts. refused is the error with which the reader's mailbox refused a delivery that
// was tried again. A row without an owner is from before records had one, and is given its
// owners when the relay starts.
const MESSAGES_TABLE = `CREATE TABLE IF NOT EXISTS messages (
     owner TEXT, id TEXT NOT NULL, thread TEXT NOT NULL, from_account TEXT NOT NULL, to_account TEXT NOT NULL,
     title TEXT NOT NULL, body TEXT NOT NULL, re TEXT, bytes INTEGER NOT NULL,
     created_at INTEGER NOT NULL, delivered_at INTEGER, read_at INTEGER,
     from_agent TEXT, to_agent TEXT, sealed TEXT, envelope TEXT, refused TEXT,
     PRIMARY KEY (owner, id))`;

const MESSAGE_COLUMNS = "id, thread, from_account, to_account, title, body, re, bytes, created_at, delivered_at, read_at, from_agent, to_agent, sealed, envelope";

// The two agents of a channel, by its thread, kept after its messages expire and until one of
// them is removed. Each of the two accounts keeps its own, and peer is the other account, or
// null when both agents are the owner's.
const ROUTES_TABLE = `CREATE TABLE IF NOT EXISTS channel_routes (
     owner TEXT NOT NULL, thread TEXT NOT NULL, first_agent TEXT NOT NULL, second_agent TEXT NOT NULL, closes_at INTEGER, peer TEXT,
     PRIMARY KEY (owner, thread))`;

// The calls from one part to another that must not be lost (rule S-6). owner is the part that
// makes the call, DIRECTORY or a mailbox's account, and target the account whose mailbox it calls.
const OUTBOX_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, target TEXT NOT NULL, call TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS outbox_of ON outbox (owner, target)`,
];

const DIRECTORY = "directory";

const MAILBOX_SCHEMA = [
  `CREATE INDEX IF NOT EXISTS messages_inbox ON messages (owner, to_account, read_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_sent ON messages (owner, from_account, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_threads ON messages (owner, thread)`,
  `CREATE TABLE IF NOT EXISTS identities (owner TEXT PRIMARY KEY, version INTEGER NOT NULL, copy TEXT NOT NULL)`,
  ...OUTBOX_SCHEMA,
];

export const INSTALLER_DOWNLOADS_LINE = 'DOWNLOADS="${HANDOFF_DOWNLOADS:-}"';
export const INSTALLER_RELAY_LINE = 'RELAY="${HANDOFF_RELAY:-}"';
export const INSTALLER_SIGN_IN_LINE = 'SIGN_IN_RELAY="${HANDOFF_SIGN_IN_RELAY:-}"';
/** The same two lines of install.ps1, the installer for Windows. */
export const WINDOWS_INSTALLER_DOWNLOADS_LINE = '$Downloads = if ($env:HANDOFF_DOWNLOADS) { $env:HANDOFF_DOWNLOADS } else { "" }';
export const WINDOWS_INSTALLER_RELAY_LINE = '$Relay = if ($env:HANDOFF_RELAY) { $env:HANDOFF_RELAY } else { "" }';
export const WINDOWS_INSTALLER_SIGN_IN_LINE = '$SignInRelay = if ($env:HANDOFF_SIGN_IN_RELAY) { $env:HANDOFF_SIGN_IN_RELAY } else { "" }';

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
  v: 4;
  nonce: string;
  /** The version of Handoff that sealed it, the title, and the text, encrypted. */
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
  fresh: { token: Secret; tokens: Secret[]; link: { code: Secret; poll: Secret } } | null;
  signedBy: string | null;
  linkHash: string | null;
  pollHash: string | null;
}

interface Me extends Account {
  agent: Agent;
}

interface MessageRow {
  owner: string;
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
  refused: string | null;
}

interface RouteRow {
  first_agent: string;
  second_agent: string;
  closes_at: number | null;
  peer: string | null;
}

/** A call that waits in the outbox. identity names the version from which the directory sends the account's copy. */
type OutboxCall = { identity: number } | { deliver: Delivery } | { receipts: Receipt[] } | { closes: Closing };

interface OutboxEntry {
  seq: number;
  target: AccountId;
  call: OutboxCall;
}

/** The outbox: a part writes a call in the transaction of its change, makes it, and forgets it once it returns (rule S-6). */
function outboxOn(sql: Sql) {
  return {
    post(owner: string, target: AccountId, call: OutboxCall): OutboxEntry {
      const [row] = sql.all<{ seq: number }>("INSERT INTO outbox (owner, target, call) VALUES (?, ?, ?) RETURNING seq", owner, target, JSON.stringify(call));
      return { seq: row!.seq, target, call };
    },
    forget: (owner: string, entry: OutboxEntry) => sql.run("DELETE FROM outbox WHERE owner = ? AND seq = ?", owner, entry.seq),
    held: (owner: string): OutboxEntry[] =>
      sql.all<{ seq: number; target: AccountId; call: string }>("SELECT seq, target, call FROM outbox WHERE owner = ? ORDER BY seq", owner)
        .map((row) => ({ ...row, call: JSON.parse(row.call) as OutboxCall })),
  };
}

/** Makes a call to a mailbox. null when it could not be reached: the call stays in the outbox, and cleanup tries it again. */
async function attempt<T>(target: AccountId, call: () => Promise<T>): Promise<{ answer: T } | null> {
  try {
    return { answer: await call() };
  } catch (e) {
    console.error(`relay: a call to the mailbox of ${target} failed and waits for cleanup:`, e instanceof Error ? e.message : e);
    return null;
  }
}

type Participants = Pick<MessageRow, "from_account" | "from_agent" | "to_account" | "to_agent">;

// A message read before devices may still belong to its recipient account as a whole.
const addressedTo = (row: Participants, account: string, agent: string) =>
  row.to_account === account && (row.to_agent === agent || row.to_agent === null);

function replyTarget(parent: Participants, account: string, agent: string): { account: string; agent: string | null } | null {
  if (parent.from_account === account && parent.from_agent === agent) return { account: parent.to_account, agent: parent.to_agent };
  if (addressedTo(parent, account, agent)) return { account: parent.from_account, agent: parent.from_agent };
  return null;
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

function newId(prefix: "acc" | "agt" | "req" | "msg" | "thr" | "join", now: number): string {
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

function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  const plain = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(plain.length);
  for (let i = 0; i < plain.length; i++) bytes[i] = plain.charCodeAt(i);
  return bytes;
}

/** Whether `signature` is the Ed25519 signature of the text by the holder of the sign key `key`, each in base64url. */
async function ed25519Holds(key: string, text: string, signature: string): Promise<boolean> {
  try {
    const verifier = await crypto.subtle.importKey("raw", fromBase64url(key), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, verifier, fromBase64url(signature), new TextEncoder().encode(text));
  } catch {
    return false;
  }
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
/** An invite's id: the SHA-256 of the secret that its maker's client made, in lower-case hex (rule A-13). */
const INVITE_ID = /^[0-9a-f]{64}$/;
/** A computer's request to join an account. */
const JOIN_ID = /^join_[0-9A-HJKMNP-TV-Z]{26}$/;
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
const PROTOCOL = { header: "handoff-protocol", version: "4" } as const;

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

export function base64urlBytes(text: unknown): number {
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

export const SEALED_BYTES = { nonce: 12, key: 80, signature: 64, tag: 16 } as const;

function sealedIn(body: Record<string, unknown>): Sealed {
  const raw = body.sealed;
  if (raw === undefined || raw === null) {
    if (body.body !== undefined || body.title !== undefined) throw updateRequired("this relay takes a message only encrypted");
    throw new HttpError(400, "bad_sealed", "a message is sent as sealed: { v: 4, nonce, text, keyTo, keyFrom, signature }");
  }
  const sealed = (typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const fits =
    sealed.v === 4 &&
    base64urlBytes(sealed.nonce) === SEALED_BYTES.nonce &&
    base64urlBytes(sealed.text) >= SEALED_BYTES.tag &&
    base64urlBytes(sealed.keyTo) === SEALED_BYTES.key &&
    base64urlBytes(sealed.keyFrom) === SEALED_BYTES.key &&
    base64urlBytes(sealed.signature) === SEALED_BYTES.signature;
  if (!fits) throw new HttpError(400, "bad_sealed", "sealed is { v: 4, nonce, text, keyTo, keyFrom, signature }, each part base64url and of the size the client makes it");
  if (base64urlBytes(sealed.text) > LIMITS.sealedBytes) {
    throw new HttpError(413, "body_too_large", `a message holds at most ${LIMITS.bodyBytes / 1024} KiB of text and a title of 120 characters`);
  }
  return { v: 4, nonce: sealed.nonce as string, text: sealed.text as string, keyTo: sealed.keyTo as string, keyFrom: sealed.keyFrom as string, signature: sealed.signature as string };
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

export function sendIn(body: Record<string, unknown>): Omit<Outgoing, "bytes"> {
  const sealed = sealedIn(body);
  const envelope = envelopeIn(body.envelope);
  let channel: Outgoing["channel"] = null;
  if (body.channel === "join" || body.channel === "resume") channel = body.channel;
  else if (body.channel !== undefined) throw new HttpError(400, "bad_channel");
  if (channel === "join" && envelope.re !== null) throw new HttpError(400, "bad_channel", "a channel starts with a new conversation");
  return { sealed, envelope, channel };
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

const keysOf = (agent: Pick<Agent, "sign_key" | "box_key">): PublicKeys | null => (agent.sign_key !== null && agent.box_key !== null ? { sign: agent.sign_key, box: agent.box_key } : null);

function resolve<A extends Pick<Agent, "device" | "name" | "identity_default" | "device_default">>(agents: A[], address: Address): A | undefined {
  switch (address.form) {
    case "identity":
      return agents.find((a) => a.identity_default === 1);
    case "device":
      return agents.find((a) => a.device === address.device && a.device_default === 1);
    case "agent":
      return agents.find((a) => a.device === address.device && a.name === address.agent);
  }
}

const notAContact = () => new HttpError(403, "not_a_contact", "that person is not a contact yet; both of you have to agree first");

function reached<A extends Pick<Agent, "device" | "name" | "identity_default" | "device_default">>(account: { email: string }, theirs: A[], address: Address): A {
  const agent = resolve(theirs, address);
  if (agent) return agent;
  const known = theirs.length === 0 ? `${account.email} has no agent` : `the agents of ${account.email} are ${theirs.map((a) => fullAddress(account.email, a)).join(", ")}`;
  throw new HttpError(404, "no_such_agent", `${addressText(address)} reaches no agent; ${known}`);
}

function promotions(agents: Agent[]): { identity: Agent | undefined; devices: Agent[] } {
  const lacking = [...new Set(agents.map((a) => a.device))].filter((device) => !agents.some((a) => a.device === device && a.device_default === 1));
  return {
    identity: agents.some((a) => a.identity_default === 1) ? undefined : agents[0],
    devices: lacking.map((device) => agents.find((a) => a.device === device)!),
  };
}

function agentView(email: string, agent: Pick<Agent, "device" | "name" | "created_at" | "old" | "identity_default" | "device_default">) {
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

// The answers about who exists are views of an identity copy: the mailbox gives them to an
// agent, and the directory to the person.

const agentViews = (copy: Identity) => copy.agents.map((agent) => agentView(copy.account.email, agent));

const agentsView = (copy: Identity, you: Pick<Agent, "device" | "name" | "created_at" | "old" | "identity_default" | "device_default"> | null) => ({
  you: you ? agentView(copy.account.email, you) : null,
  agents: agentViews(copy),
});

const personView = (copy: Identity) => ({ email: copy.account.email, name: copy.account.name, agents: agentViews(copy) });

const contactsView = (copy: Identity) => ({
  contacts: copy.contacts.map(({ account, since, agents }) => ({
    email: account.email, name: account.name, since, verified: account.verified_at !== null, agents: agents.map((agent) => agentView(account.email, agent)),
  })),
  incoming: copy.incoming,
  outgoing: copy.outgoing,
});

function meView(copy: Identity, agent: OwnAgent) {
  const { id, email, name, verified_at } = copy.account;
  return { id, email, name, verified_at, ...agentView(email, agent), keys: keysOf(agent), statement: agent.statement, machine: agent.machine, agents: agentViews(copy) };
}

export const noToken = () => new HttpError(401, "unauthorized", "run handoff setup first");
export const unknownToken = () => new HttpError(401, "unauthorized", "this relay does not know your token; run handoff setup again");

function parseName(raw: unknown, email: string): string {
  if (raw === undefined || raw === null || raw === "") return email.slice(0, email.indexOf("@")).slice(0, LIMITS.nameChars);
  if (typeof raw !== "string") throw new HttpError(400, "invalid_name");
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length === 0 || [...name].length > LIMITS.nameChars || !/^[\p{L}\p{N} .'_-]+$/u.test(name)) {
    throw new HttpError(400, "invalid_name", `use at most ${LIMITS.nameChars} letters, digits, and spaces`);
  }
  return name;
}

export function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", [PROTOCOL.header]: PROTOCOL.version },
  });
}

export function replyOf(e: unknown): Reply {
  if (e instanceof HttpError) return { status: e.status, body: { error: e.code, ...(e.detail ? { detail: e.detail } : {}) } };
  console.error("relay: internal error:", e instanceof Error ? e.message : e);
  return { status: 500, body: { error: "internal" } };
}

const DAY = 24 * 60 * 60 * 1000;
export const CLEANUP_INTERVAL_MS = DAY / 24;

const signsIn = (call: { bearer: string }) => !call.bearer.startsWith("hk_") && looksLikeJwt(call.bearer);

export const pathOf = (url: URL) => url.pathname.replace(/\/+$/, "") || "/";

export function bearerOf(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

export const agentHashOf = async (bearer: string): Promise<string | null> => (AGENT_TOKEN.test(bearer) ? sha256Hex(bearer) : null);

export function checkProtocol(request: Request, bearer: string): void {
  if (!signsIn({ bearer }) && request.headers.get(PROTOCOL.header) !== PROTOCOL.version) throw updateRequired("this relay takes messages in a newer form");
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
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

/** A copy indexed for the questions that a mailbox asks it. */
interface Known {
  copy: Identity;
  byToken: Map<string, OwnAgent>;
  contacts: Map<string, Contact>;
  byEmail: Map<string, Contact>;
  /** Every agent that the copy names, of the account and of its contacts, and whether it is still there. */
  agents: Map<string, { account: AccountFacts } & ({ here: true; agent: PublicAgent } | { here: false; agent: FormerAgent })>;
}

function knowing(copy: Identity): Known {
  const agents: Known["agents"] = new Map();
  const add = (account: AccountFacts, here: PublicAgent[], gone: FormerAgent[]) => {
    for (const agent of gone) agents.set(agent.id, { account, here: false, agent });
    for (const agent of here) agents.set(agent.id, { account, here: true, agent });
  };
  add(copy.account, copy.agents, copy.former);
  for (const contact of copy.contacts) add(contact.account, contact.agents, contact.former);
  return {
    copy,
    byToken: new Map(copy.agents.map((agent) => [agent.token_hash, agent])),
    contacts: new Map(copy.contacts.map((contact) => [contact.account.id, contact])),
    byEmail: new Map(copy.contacts.map((contact) => [contact.account.email, contact])),
    agents,
  };
}

/** How many parsed copies the mailboxes keep in memory. */
const KNOWN_COPIES = 1000;

interface Self {
  known: Known;
  account: AccountFacts;
  agent: OwnAgent;
}

const MAILBOX_ROUTES = /^(?:GET \/v1\/(?:me|agents|contacts|keys|inbox|sent|channels|messages\/[A-Za-z0-9_]+)|POST \/v1\/(?:channels\/close|messages\/[A-Za-z0-9_]+\/read))$/;

/** Whether an agent's request goes to its own mailbox, which answers it from its records and its copy. GET /v1/agents and GET /v1/contacts are the person's too, at the directory. */
export const forMailbox = (method: string, path: string): "agent" | "either" | null =>
  !MAILBOX_ROUTES.test(`${method} ${path}`) ? null : method === "GET" && (path === "/v1/agents" || path === "/v1/contacts") ? "either" : "agent";

interface MailboxOptions {
  sql: Sql;
  now: () => number;
  maxWaitMs: number;
  /** How a mailbox reaches another: the mailboxes themselves, or a way that a test makes fail (rule S-6). */
  peers: () => Mailboxes;
}

/** Every account's mailbox on one database, as stage 2 runs them (rule S-9). */
export interface MailboxStore {
  mailboxes: Mailboxes;
  waiting(): number;
  /** The accounts that have a mailbox here. */
  owners(): AccountId[];
}

export function createMailboxes({ sql, now, maxWaitMs, peers }: MailboxOptions): MailboxStore {
  const has = (query: string): boolean => {
    try {
      sql.all(query);
      return true;
    } catch {
      return false;
    }
  };
  giveRecordsOwners();
  for (const statement of MAILBOX_SCHEMA) sql.run(statement);

  /** Moves what the relay stored before records had owners: each message gets the reader's record and, between two accounts, the sender's, and each channel a route for each of its accounts. Its agents are looked up once, here. */
  function giveRecordsOwners(): void {
    const old = {
      messages: has("SELECT id FROM messages LIMIT 1") && !has("SELECT owner FROM messages LIMIT 1"),
      routes: has("SELECT thread FROM channel_routes LIMIT 1") && !has("SELECT owner FROM channel_routes LIMIT 1"),
    };
    sql.tx(() => {
      if (old.messages) sql.run("ALTER TABLE messages RENAME TO messages_before_owners");
      sql.run(MESSAGES_TABLE);
      if (old.messages) {
        sql.run(`INSERT INTO messages (owner, ${MESSAGE_COLUMNS}) SELECT NULL, ${MESSAGE_COLUMNS} FROM messages_before_owners`);
        sql.run("DROP TABLE messages_before_owners");
      }
      sql.run(`INSERT OR IGNORE INTO messages (owner, ${MESSAGE_COLUMNS}) SELECT from_account, ${MESSAGE_COLUMNS} FROM messages WHERE owner IS NULL AND from_account != to_account`);
      sql.run("UPDATE OR IGNORE messages SET owner = to_account WHERE owner IS NULL");
      sql.run("DELETE FROM messages WHERE owner IS NULL");
      if (old.routes) sql.run("ALTER TABLE channel_routes RENAME TO channel_routes_before_owners");
      sql.run(ROUTES_TABLE);
      if (old.routes) {
        for (const [owner, peer] of [["a", "b"], ["b", "a"]]) {
          sql.run(
            `INSERT OR IGNORE INTO channel_routes (owner, thread, first_agent, second_agent, closes_at, peer)
             SELECT ${owner}.account, r.thread, r.first_agent, r.second_agent, r.closes_at, NULLIF(${peer}.account, ${owner}.account)
             FROM channel_routes_before_owners r JOIN agents a ON a.id = r.first_agent JOIN agents b ON b.id = r.second_agent`,
          );
        }
        sql.run("DROP TABLE channel_routes_before_owners");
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

  const oldestKept = () => now() - LIMITS.keepDays * DAY;
  const outbox = outboxOn(sql);

  const parsed = new Map<string, Known>();
  /** The owner's copy, parsed once for each version it holds. null before the directory sent one. */
  function knownOf(owner: AccountId): Known | null {
    const cached = parsed.get(owner);
    const row = sql.all<{ version: number; copy: string | null }>(
      "SELECT version, CASE WHEN version = ? THEN NULL ELSE copy END AS copy FROM identities WHERE owner = ?",
      cached?.copy.version ?? -1, owner,
    )[0];
    if (!row) return null;
    if (row.copy === null && cached) return cached;
    const known = knowing(JSON.parse(row.copy!) as Identity);
    parsed.delete(owner);
    if (parsed.size >= KNOWN_COPIES) parsed.delete(parsed.keys().next().value!);
    parsed.set(owner, known);
    return known;
  }

  /** The agent that holds a token, by the owner's copy. The edge asks the directory again when this refuses it (rule S-5). */
  function authenticate(owner: AccountId, tokenHash: string): Self {
    const known = knownOf(owner);
    const agent = known?.byToken.get(tokenHash);
    if (!known || !agent) throw unknownToken();
    return { known, account: known.copy.account, agent };
  }

  const receives = (row: MessageRow, me: Self) => addressedTo(row, me.account.id, me.agent.id);

  function legacyMail(me: Self): void {
    const main = me.known.copy.agents.find((a) => a.identity_default === 1);
    if (main) sql.run("UPDATE messages SET to_agent = ? WHERE owner = ? AND to_account = ? AND to_agent IS NULL AND read_at IS NULL", main.id, me.account.id, me.account.id);
  }

  const accountIn = (known: Known, id: string): AccountFacts | undefined => (id === known.copy.account.id ? known.copy.account : known.contacts.get(id)?.account);

  function describe(row: MessageRow, me: Self) {
    const { known } = me;
    const envelope = row.envelope === null ? null : (JSON.parse(row.envelope) as Envelope);
    // Who is no longer a contact is shown by the address that the message was sent with.
    const side = (accountId: string, agentId: string | null, sentAs: string | undefined) => {
      const account = accountIn(known, accountId);
      if (!account) {
        const sent = sentAs === undefined ? null : parseAddress(sentAs);
        return sent?.form === "agent"
          ? { email: sent.email, name: "", device: sent.device, agent: sent.agent, address: sentAs!, verified: false }
          : { email: "unknown", name: "", device: null, agent: null, address: "unknown", verified: false };
      }
      const agent = agentId === null ? undefined : known.agents.get(agentId)?.agent;
      return { email: account.email, name: account.name, device: agent?.device ?? null, agent: agent?.name ?? null, address: agent ? fullAddress(account.email, agent) : account.email, verified: account.verified_at !== null };
    };
    const from = side(row.from_account, row.from_agent, envelope?.from);
    const fromAccount = accountIn(known, row.from_account);
    const reader = row.to_agent === null ? undefined : known.agents.get(row.to_agent);
    const gone = row.to_agent !== null && (reader ? !reader.here : accountIn(known, row.to_account) !== undefined);
    const own = row.from_account === row.to_account;
    return {
      id: row.id,
      thread: row.thread,
      re: row.re,
      bytes: row.bytes,
      at: row.created_at,
      from: { ...from, verified: from.verified && row.created_at >= fromAccount!.verified_at! },
      to: side(row.to_account, row.to_agent, envelope?.to),
      state: row.read_at !== null ? "read" : row.refused !== null || gone ? "undelivered" : row.delivered_at !== null ? "delivered" : "queued",
      toYou: receives(row, me),
      contactSince: own ? null : (known.contacts.get(row.from_account === me.account.id ? row.to_account : row.from_account)?.since ?? null),
      channel: routeOf(me.account.id, row.thread) !== undefined,
    };
  }

  /** What GET /v1/keys answers for an agent: its full address, its keys, and its statement. */
  function answerOf(account: AccountFacts, agent: PublicAgent) {
    const keys = keysOf(agent);
    return keys && agent.statement ? { address: fullAddress(account.email, agent), keys, statement: agent.statement } : null;
  }

  function reach(me: Self, address: Address): { account: AccountFacts; agent: PublicAgent } {
    const there = address.email === me.account.email ? { account: me.account, agents: me.known.copy.agents } : me.known.byEmail.get(address.email);
    if (!there) throw notAContact();
    return { account: there.account, agent: reached(there.account, there.agents, address) };
  }

  function keysToWriteTo(account: AccountFacts, agent: PublicAgent): PublicKeys {
    const keys = keysOf(agent);
    if (!keys) throw new HttpError(409, "no_keys", `${fullAddress(account.email, agent)} cannot get encrypted messages yet; its machine has to update handoff first`);
    return keys;
  }

  function keysFor(me: Self, url: URL): Response {
    const key = url.searchParams.get("key");
    if (key !== null) {
      const writable = [{ account: me.account, agents: me.known.copy.agents }, ...me.known.copy.contacts];
      for (const { account, agents } of writable) {
        const agent = agents.find((a) => a.sign_key === key);
        const answer = agent && answerOf(account, agent);
        if (answer) return json(200, answer);
      }
      throw new HttpError(404, "no_such_agent", "no agent that you may write to has that key");
    }
    const { account, agent } = reach(me, parseAddress(url.searchParams.get("address")));
    keysToWriteTo(account, agent);
    const answer = answerOf(account, agent);
    if (!answer) throw new HttpError(409, "no_keys", `${fullAddress(account.email, agent)} cannot get encrypted messages yet; its machine has to update handoff first`);
    return json(200, answer);
  }

  const duplicate = (id: string) => new HttpError(409, "duplicate", `a message with the id ${id} was sent already`);
  const keysChanged = (to: string) => new HttpError(409, "keys_changed", `${to} has other keys than the message was encrypted for; look its keys up again`);
  const channelExpired = () => new HttpError(409, "channel_expired", "the relay has no record of these channel endpoints. Open a new channel with handoff create-channel-here and connect its other session.");
  const threadTaken = () => new HttpError(409, "thread_taken", "a new conversation has a thread id of its own");

  const routeOf = (owner: AccountId, thread: string): RouteRow | undefined =>
    sql.all<RouteRow>("SELECT first_agent, second_agent, closes_at, peer FROM channel_routes WHERE owner = ? AND thread = ?", owner, thread)[0];
  const threadUsed = (owner: AccountId, thread: string) => sql.all("SELECT id FROM messages WHERE owner = ? AND thread = ? LIMIT 1", owner, thread).length > 0;

  /** A message on a channel, or a reply in one, goes between the channel's two agents, and only before it closes (rule A-21). */
  function checkRoute(route: RouteRow | undefined, envelope: Envelope, channel: Outgoing["channel"], from: string, to: string): void {
    if (!route || (envelope.re === null && channel !== "resume")) return;
    const [a, b] = [route.first_agent, route.second_agent];
    if (!((a === from && b === to) || (b === from && a === to))) throw new HttpError(409, "not_channel_peer", "a channel stays between the two agents that connected it");
    if (route.closes_at !== null && route.closes_at <= now()) {
      throw new HttpError(409, "channel_closed", `this channel was closed at ${new Date(route.closes_at).toISOString()}. Open a new one with handoff create-channel-here.`);
    }
  }

  /** Stores an account's record of a message, and the account's route of the channel that the message starts. */
  function store(owner: AccountId, d: Delivery): void {
    const { envelope } = d;
    if (d.channel === "join" && !routeOf(owner, envelope.thread)) {
      const peer = d.from.account === owner ? d.to.account : d.from.account;
      sql.run(
        "INSERT INTO channel_routes (owner, thread, first_agent, second_agent, peer) VALUES (?, ?, ?, ?, ?)",
        owner, envelope.thread, d.from.agent, d.to.agent, peer === owner ? null : peer,
      );
    }
    sql.run(
      "INSERT INTO messages (owner, id, thread, from_account, to_account, title, body, re, bytes, created_at, from_agent, to_agent, sealed, envelope) VALUES (?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?)",
      owner, envelope.id, envelope.thread, d.from.account, d.to.account, envelope.re, d.bytes, d.at, d.from.agent, d.to.agent, JSON.stringify(d.sealed), JSON.stringify(envelope),
    );
  }

  /** Takes back the sender's record of a delivery that the reader's mailbox refused while the send waited, with the route that it made. */
  function withdraw(owner: AccountId, d: Delivery): void {
    sql.run("DELETE FROM messages WHERE owner = ? AND id = ?", owner, d.envelope.id);
    unroute(owner, d);
  }

  /** Marks the sender's record of a delivery that the reader's mailbox refused when it was tried again: the send was answered already (rule S-8). */
  function refuse(owner: AccountId, d: Delivery, refusal: Refusal): void {
    sql.run("UPDATE messages SET refused = ? WHERE owner = ? AND id = ?", String(refusal.body.error ?? refusal.status), owner, d.envelope.id);
    unroute(owner, d);
  }

  function unroute(owner: AccountId, d: Delivery): void {
    if (d.channel !== "join") return;
    sql.run("DELETE FROM channel_routes WHERE owner = ? AND thread = ? AND first_agent = ? AND second_agent = ?", owner, d.envelope.thread, d.from.agent, d.to.agent);
  }

  /** Checks a send in the sender's mailbox and stores the sender's record. A message to another account waits in the outbox for the reader's mailbox. */
  function take(me: Self, { sealed, envelope, channel, bytes }: Outgoing): { reply: Reply; delivery: OutboxEntry | null } {
    const owner = me.account.id;
    const from = fullAddress(me.account.email, me.agent);
    if (envelope.from !== from) throw new HttpError(409, "address_changed", `this agent's full address is ${from}, and a message is signed as from that address`);
    if (sql.all("SELECT id FROM messages WHERE owner = ? AND id = ?", owner, envelope.id).length > 0) throw duplicate(envelope.id);

    const { account: to, agent } = reach(me, fullAddressIn(envelope.to));
    const route = routeOf(owner, envelope.thread);
    checkRoute(route, envelope, channel, me.agent.id, agent.id);
    if (envelope.re !== null) {
      legacyMail(me);
      const parent = sql.all<MessageRow>("SELECT * FROM messages WHERE owner = ? AND id = ? AND created_at > ?", owner, envelope.re, oldestKept())[0];
      const other = parent && replyTarget(parent, owner, me.agent.id);
      if (!parent || !other) throw new HttpError(400, "bad_re", "--re must name a message that this agent sent or received");
      if (agent.id !== other.agent) {
        const there = other.agent === null ? undefined : me.known.agents.get(other.agent);
        throw new HttpError(409, "not_the_writer", there?.here ? `a reply to ${parent.id} goes to ${fullAddress(there.account.email, there.agent)}` : `the agent on the other side of ${parent.id} is no longer there`);
      }
      if (envelope.thread !== parent.thread) throw new HttpError(400, "bad_thread", `a reply to ${parent.id} is in its conversation, ${parent.thread}`);
    } else if (channel === "resume") {
      // A channel with another account is known to its mailbox too, which answers for it.
      if (!route && to.id === owner) throw channelExpired();
    } else if (route || threadUsed(owner, envelope.thread)) {
      throw threadTaken();
    }

    const toKeys = keysToWriteTo(to, agent);
    if (!keysOf(me.agent)) throw new HttpError(409, "keys_not_set", "this agent has given the relay no keys yet, which handoff does once it is up to date. Run: handoff update");
    if (envelope.toBox !== toKeys.box) throw keysChanged(envelope.to);

    const recent = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE owner = ? AND from_account = ? AND created_at > ?", owner, owner, now() - DAY)[0]?.n ?? 0;
    if (recent >= LIMITS.messagesPerDay) throw new HttpError(429, "rate_limited", "too many messages today");
    const delivery: Delivery = { from: { account: owner, agent: me.agent.id }, to: { account: to.id, agent: agent.id }, sealed, envelope, channel, bytes, at: now() };
    store(owner, delivery);
    const reply = { status: 201, body: { id: envelope.id, thread: envelope.thread, state: "queued", to: { email: to.email, device: agent.device, agent: agent.name, address: fullAddress(to.email, agent) } } };
    if (to.id === owner) {
      notify(owner);
      return { reply, delivery: null };
    }
    return { reply, delivery: outbox.post(owner, to.id, { deliver: delivery }) };
  }

  /** The reader's mailbox takes a delivery: from a contact, for one of its agents with the keys that it was encrypted for, on a thread that it may use. */
  function accept(owner: AccountId, d: Delivery): void {
    const held = sql.all<{ from_account: string }>("SELECT from_account FROM messages WHERE owner = ? AND id = ?", owner, d.envelope.id)[0];
    if (held) {
      if (held.from_account === d.from.account) return;
      throw duplicate(d.envelope.id);
    }
    const known = knownOf(owner);
    if (!known) throw new Error(`the mailbox of ${owner} has no copy of the directory yet`);
    if (!known.contacts.has(d.from.account)) throw notAContact();
    const me = known.copy.account;
    const address = fullAddressIn(d.envelope.to);
    const agent = reached(me, address.email === me.email ? known.copy.agents : [], address);
    if (agent.id !== d.to.agent || d.envelope.toBox !== keysToWriteTo(me, agent).box) throw keysChanged(d.envelope.to);
    const route = routeOf(owner, d.envelope.thread);
    checkRoute(route, d.envelope, d.channel, d.from.agent, d.to.agent);
    if (d.envelope.re === null) {
      if (d.channel === "resume") {
        if (!route) throw channelExpired();
      } else if (route || threadUsed(owner, d.envelope.thread)) {
        throw threadTaken();
      }
    }
    store(owner, d);
  }

  /** Makes a call that the outbox holds. undefined when the mailbox could not be reached: the call stays, and cleanup tries it again (rule S-6). */
  async function carry(entry: OutboxEntry): Promise<Refusal | null | undefined> {
    const { call } = entry;
    const made = await attempt(entry.target, async () => {
      const mailbox = peers().of(entry.target);
      if ("deliver" in call) return mailbox.deliver(call.deliver);
      if ("receipts" in call) await mailbox.receipts(call.receipts);
      else if ("closes" in call) await mailbox.closes(call.closes);
      return null;
    });
    return made === null ? undefined : made.answer;
  }

  async function carryAll(owner: AccountId, entries: OutboxEntry[]): Promise<void> {
    for (const entry of entries) if ((await carry(entry)) !== undefined) outbox.forget(owner, entry);
  }

  /** The receipts that a reader's mailbox owes the senders of messages it delivered or read, one call for each sender. */
  function owe(owner: AccountId, owed: { sender: string; receipt: Receipt }[]): OutboxEntry[] {
    const bySender = Map.groupBy(owed.filter((o) => o.sender !== owner), (o) => o.sender as AccountId);
    return [...bySender].map(([sender, batch]) => outbox.post(owner, sender, { receipts: batch.map((o) => o.receipt) }));
  }

  async function send(owner: AccountId, tokenHash: string, outgoing: Outgoing): Promise<Reply> {
    let taken: ReturnType<typeof take>;
    try {
      taken = sql.tx(() => take(authenticate(owner, tokenHash), outgoing));
    } catch (e) {
      return replyOf(e);
    }
    const { reply, delivery } = taken;
    if (delivery === null) return reply;
    const answer = await carry(delivery);
    if (answer === undefined) return reply;
    sql.tx(() => {
      if (answer !== null && "deliver" in delivery.call) withdraw(owner, delivery.call.deliver);
      outbox.forget(owner, delivery);
    });
    return answer ?? reply;
  }

  async function inbox(owner: AccountId, tokenHash: string, url: URL, signal: AbortSignal): Promise<Response> {
    let me = authenticate(owner, tokenHash);
    const all = url.searchParams.get("all") === "1";
    const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 0) || 0, 0), LIMITS.waitSeconds) * 1000;
    legacyMail(me);
    const mine = "owner = ? AND to_account = ? AND (to_agent = ? OR to_agent IS NULL)";
    const paged = url.searchParams.get("pages") === "1";
    const before = url.searchParams.get("before");
    const cursor = before === null ? null : /^(\d{1,16}):(msg_[0-9A-HJKMNP-TV-Z]{26})$/.exec(before);
    if (before !== null && (!paged || !cursor || !Number.isSafeInteger(Number(cursor[1])))) throw new HttpError(400, "bad_cursor", "before must name an inbox page");
    const list = () =>
      sql.all<MessageRow>(
        `SELECT * FROM messages WHERE ${mine} AND created_at > ? ${all ? "" : "AND read_at IS NULL"} ${cursor ? "AND (created_at, id) < (?, ?)" : ""} ORDER BY created_at DESC, id DESC LIMIT ${LIMITS.listed + (paged ? 1 : 0)}`,
        owner, owner, me.agent.id, oldestKept(), ...(cursor ? [Number(cursor[1]), cursor[2]!] : []),
      );
    // SQLite returns the id of the row with MAX(rowid): the newest arrival, even when several share one timestamp.
    const revision = () => {
      if (!paged || all || cursor) return undefined;
      const state = sql.all<{ n: number; id: string | null }>(
        `SELECT COUNT(*) AS n, MAX(rowid), id FROM messages WHERE ${mine} AND created_at > ? AND read_at IS NULL`, owner, owner, me.agent.id, oldestKept(),
      )[0]!;
      return `${state.n}:${state.id ?? ""}`;
    };
    let rows = list();
    let requests = me.known.copy.incoming.length;
    let current = revision();
    const count = (name: string) => {
      const raw = url.searchParams.get(name);
      return raw !== null && /^\d{1,6}$/.test(raw) ? Number(raw) : null;
    };
    const knownUnread = count("unread");
    const knownRequests = count("requests") ?? requests;
    const knownRevision = url.searchParams.get("revision");
    const nothingNew = () => (current !== undefined && knownRevision !== null
      ? current === knownRevision
      : knownUnread !== null ? Math.min(rows.length, LIMITS.listed) === knownUnread : rows.length === 0) && requests === knownRequests;
    const until = Date.now() + Math.min(wait, maxWaitMs);
    while (!all && !cursor && nothingNew() && until > Date.now() && !signal.aborted) {
      await waitFor(owner, until - Date.now(), signal);
      me = authenticate(owner, tokenHash);
      rows = list();
      requests = me.known.copy.incoming.length;
      current = revision();
    }
    const more = rows.length > LIMITS.listed;
    if (more) rows.pop();
    const oldest = rows.at(-1);
    const next = more && oldest ? `${oldest.created_at}:${oldest.id}` : undefined;
    const fresh = rows.filter((row) => row.delivered_at === null);
    if (fresh.length > 0) {
      const t = now();
      const owed = sql.tx(() => {
        sql.run(`UPDATE messages SET delivered_at = ? WHERE owner = ? AND id IN (${fresh.map(() => "?").join(", ")})`, t, owner, ...fresh.map((row) => row.id));
        return owe(owner, fresh.map((row) => ({ sender: row.from_account, receipt: { id: row.id, reader: owner, delivered: t, read: null } })));
      });
      await carryAll(owner, owed);
    }
    return json(200, { messages: rows.reverse().map((row) => describe(row, me)), requests, revision: current, next });
  }

  function messageFor(me: Self, id: string): MessageRow {
    legacyMail(me);
    const row = ID_RE.test(id) ? sql.all<MessageRow>("SELECT * FROM messages WHERE owner = ? AND id = ? AND created_at > ?", me.account.id, id, oldestKept())[0] : undefined;
    if (!row || (row.from_account !== me.account.id && !receives(row, me))) throw new HttpError(404, "no_such_message");
    return row;
  }

  function contentOf(row: MessageRow, me: Self) {
    if (row.sealed === null || row.envelope === null) return { sealed: null, title: row.title, body: row.body };
    const sender = row.from_agent === null ? undefined : me.known.agents.get(row.from_agent);
    const fromAnswer = sender?.here ? answerOf(sender.account, sender.agent) : null;
    return { sealed: JSON.parse(row.sealed) as Sealed, envelope: JSON.parse(row.envelope) as Envelope, fromAnswer };
  }

  function listedContentOf(row: MessageRow) {
    if (row.sealed === null || row.envelope === null) return { sealed: null, title: row.title };
    return { sealed: JSON.parse(row.sealed) as Sealed, envelope: JSON.parse(row.envelope) as Envelope, fromAnswer: null };
  }

  async function markRead(me: Self, id: string): Promise<Response> {
    const owner = me.account.id;
    const row = messageFor(me, id);
    if (!receives(row, me)) throw new HttpError(403, "not_yours", row.to_account === owner ? "this message is for another of your agents" : "");
    const t = now();
    const owed = sql.tx(() => {
      sql.run("UPDATE messages SET read_at = COALESCE(read_at, ?), delivered_at = COALESCE(delivered_at, ?) WHERE owner = ? AND id = ?", t, t, owner, row.id);
      return row.read_at === null ? owe(owner, [{ sender: row.from_account, receipt: { id: row.id, reader: owner, delivered: row.delivered_at ?? t, read: t } }]) : [];
    });
    notify(owner);
    await carryAll(owner, owed);
    return json(200, { state: "read" });
  }

  function sent(me: Self, url: URL): Response {
    const rows =
      url.searchParams.get("all") === "1"
        ? sql.all<MessageRow>(`SELECT * FROM messages WHERE owner = ? AND from_account = ? AND created_at > ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.account.id, me.account.id, oldestKept())
        : sql.all<MessageRow>(`SELECT * FROM messages WHERE owner = ? AND from_account = ? AND from_agent = ? AND created_at > ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.account.id, me.account.id, me.agent.id, oldestKept());
    return json(200, { messages: rows.reverse().map((row) => ({ ...describe(row, me), ...listedContentOf(row) })) });
  }

  /** The channels that this agent is one end of, with when each closes (rule A-21). */
  function listChannels(me: Self): Response {
    const rows = sql.all<{ thread: string; closes_at: number | null }>("SELECT thread, closes_at FROM channel_routes WHERE owner = ? AND (first_agent = ? OR second_agent = ?)", me.account.id, me.agent.id, me.agent.id);
    return json(200, { channels: rows.map((row) => ({ thread: row.thread, closesAt: row.closes_at })) });
  }

  /**
   * Closes a channel now or at a time, as either of its two agents asks (rule A-21). After that
   * time the relay takes no message on it. A later call sets another time, until it has passed.
   * The other account's mailbox is told, and its route closes then too.
   */
  async function closeChannel(me: Self, request: Request): Promise<Response> {
    const owner = me.account.id;
    const body = await readJson(request);
    const thread = body.thread;
    if (typeof thread !== "string" || !/^thr_[0-9A-HJKMNP-TV-Z]{26}$/.test(thread)) throw new HttpError(400, "bad_thread", "thread is a channel's id, thr_ and 26 letters and digits");
    const at = body.at === undefined ? now() : body.at;
    if (typeof at !== "number" || !Number.isSafeInteger(at) || at < now() - 60_000 || at > now() + 365 * DAY) throw new HttpError(400, "bad_time", "at is a time in milliseconds, from now to a year from now");
    const closesAt = Math.max(at, now());
    const told = sql.tx(() => {
      const route = routeOf(owner, thread);
      if (!route || (route.first_agent !== me.agent.id && route.second_agent !== me.agent.id)) throw new HttpError(404, "no_such_channel", `this agent is no end of a channel ${thread}`);
      if (route.closes_at !== null && route.closes_at <= now()) throw new HttpError(409, "channel_closed", `this channel was closed at ${new Date(route.closes_at).toISOString()}`);
      sql.run("UPDATE channel_routes SET closes_at = ? WHERE owner = ? AND thread = ?", closesAt, owner, thread);
      return route.peer === null ? [] : [outbox.post(owner, route.peer as AccountId, { closes: { thread, by: owner, at: closesAt } })];
    });
    await carryAll(owner, told);
    return json(200, { thread, closesAt });
  }

  async function answer(owner: AccountId, request: Request, tokenHash: string): Promise<Response> {
    const url = new URL(request.url);
    const path = pathOf(url);
    const { method } = request;
    const message = /^\/v1\/messages\/([A-Za-z0-9_]+)(\/read)?$/.exec(path);
    if (method === "GET" && path === "/v1/inbox") return inbox(owner, tokenHash, url, request.signal);
    const me = authenticate(owner, tokenHash);
    const { copy } = me.known;
    if (method === "GET" && path === "/v1/me") return json(200, meView(copy, me.agent));
    if (method === "GET" && path === "/v1/agents") return json(200, agentsView(copy, me.agent));
    if (method === "GET" && path === "/v1/contacts") return json(200, contactsView(copy));
    if (method === "GET" && path === "/v1/keys") return keysFor(me, url);
    if (method === "GET" && path === "/v1/sent") return sent(me, url);
    if (method === "GET" && path === "/v1/channels") return listChannels(me);
    if (method === "POST" && path === "/v1/channels/close") return closeChannel(me, request);
    if (method === "GET" && message && !message[2]) {
      const row = messageFor(me, message[1]!);
      return json(200, { ...describe(row, me), ...contentOf(row, me) });
    }
    if (method === "POST" && message && message[2]) return markRead(me, message[1]!);
    throw new HttpError(404, "not_found");
  }

  function mailboxOf(owner: AccountId): Mailbox {
    return {
      async identity(copy) {
        const held = sql.all<{ version: number }>("SELECT version FROM identities WHERE owner = ?", owner)[0];
        if (held && held.version >= copy.version) return;
        // A route goes with either of its agents (rule A-21).
        const gone = [...copy.former, ...copy.contacts.flatMap((contact) => contact.former)];
        sql.tx(() => {
          sql.run("INSERT INTO identities (owner, version, copy) VALUES (?, ?, ?) ON CONFLICT (owner) DO UPDATE SET version = excluded.version, copy = excluded.copy", owner, copy.version, JSON.stringify(copy));
          for (const { id } of gone) sql.run("DELETE FROM channel_routes WHERE owner = ? AND (first_agent = ? OR second_agent = ?)", owner, id, id);
        });
        notify(owner);
      },
      async deliver(delivery) {
        try {
          sql.tx(() => accept(owner, delivery));
        } catch (e) {
          if (e instanceof HttpError) return replyOf(e);
          throw e;
        }
        notify(owner);
        return null;
      },
      async receipts(batch) {
        sql.tx(() => {
          for (const r of batch) {
            sql.run(
              "UPDATE messages SET delivered_at = COALESCE(delivered_at, ?), read_at = COALESCE(read_at, ?) WHERE owner = ? AND id = ? AND to_account = ?",
              r.delivered, r.read, owner, r.id, r.reader,
            );
          }
        });
      },
      async closes({ thread, by, at }) {
        sql.run("UPDATE channel_routes SET closes_at = ? WHERE owner = ? AND thread = ? AND peer = ? AND (closes_at IS NULL OR closes_at > ?)", at, owner, thread, by, now());
      },
      async handle(request, tokenHash) {
        try {
          return await answer(owner, request, tokenHash);
        } catch (e) {
          const reply = replyOf(e);
          return json(reply.status, reply.body);
        }
      },
      send: (tokenHash, outgoing) => send(owner, tokenHash, outgoing),
      async cleanup() {
        sql.run("DELETE FROM messages WHERE owner = ? AND created_at <= ?", owner, oldestKept());
        for (const entry of outbox.held(owner)) {
          const answer = await carry(entry);
          if (answer === undefined) continue;
          sql.tx(() => {
            if (answer !== null && "deliver" in entry.call) refuse(owner, entry.call.deliver, answer);
            outbox.forget(owner, entry);
          });
        }
      },
    };
  }

  return {
    mailboxes: { of: mailboxOf },
    waiting: () => [...waiters.values()].reduce((n, set) => n + set.size, 0),
    owners: () => sql.all<{ owner: AccountId }>("SELECT owner FROM identities").map((row) => row.owner),
  };
}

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

  // The messages from before records had owners, which the mailboxes give owners when they start.
  const holdsMessages = has("SELECT id FROM messages LIMIT 1");
  if (has("SELECT name FROM agents LIMIT 1") && !has("SELECT device FROM agents LIMIT 1")) {
    sql.tx(() => {
      sql.run("ALTER TABLE agents RENAME TO agents_before_devices");
      for (const statement of AGENT_TABLES) sql.run(statement);
      sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, old) SELECT id, account, name, name, token_hash, created_at, 1 FROM agents_before_devices ORDER BY created_at, rowid");
      sql.run("DROP TABLE agents_before_devices");
      for (const { account } of sql.all<{ account: string }>("SELECT DISTINCT account FROM agents")) settleDefaults(account);
      if (holdsMessages) {
        sql.run("UPDATE messages SET from_agent = (SELECT id FROM agents WHERE account = messages.from_account AND name = messages.from_agent)");
        sql.run("UPDATE messages SET to_agent = (SELECT id FROM agents WHERE account = messages.to_account AND name = messages.to_agent)");
      }
      sql.run("DROP TABLE IF EXISTS agent_invites");
    });
  }
  if (has("SELECT agent FROM link_requests LIMIT 1") && !has("SELECT agents FROM link_requests LIMIT 1")) sql.run("DROP TABLE link_requests");
  if (has("SELECT code_hash FROM agent_invites LIMIT 1") && !has("SELECT maker FROM agent_invites LIMIT 1")) sql.run("DROP TABLE agent_invites");
  for (const statement of [...SCHEMA, ...OUTBOX_SCHEMA]) sql.run(statement);

  for (const column of ["from_agent", "to_agent", "sealed", "envelope"]) {
    if (holdsMessages && !has(`SELECT ${column} FROM messages LIMIT 1`)) sql.run(`ALTER TABLE messages ADD COLUMN ${column} TEXT`);
  }
  // A channel closes at a time one of its two agents sets (rule A-21).
  if (has("SELECT thread FROM channel_routes LIMIT 1") && !has("SELECT closes_at FROM channel_routes LIMIT 1")) sql.run("ALTER TABLE channel_routes ADD COLUMN closes_at INTEGER");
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
        if (holdsMessages) sql.run("UPDATE messages SET from_agent = ? WHERE from_account = ?", agent, account.id);
      }
    });
  }
  let lastCleanup = -Infinity;
  function cleanup(force = false): void {
    const t = now();
    if (!force && t - lastCleanup < CLEANUP_INTERVAL_MS) return;
    sql.run("DELETE FROM contact_requests WHERE state != 'pending' AND closed_at < ?", t - LIMITS.keepDays * DAY);
    sql.run("DELETE FROM agent_invites WHERE expires_at IS NOT NULL AND expires_at < ?", t);
    sql.run("DELETE FROM join_requests WHERE expires_at < ?", t);
    sql.run("DELETE FROM link_requests WHERE expires_at < ?", t);
    sql.run("DELETE FROM link_misses WHERE at < ?", t - LIMITS.linkMissMinutes * 60 * 1000);
    sql.run("DELETE FROM former_agents WHERE removed_at < ?", t - LIMITS.keepDays * DAY);
    lastCleanup = t;
  }

  const store = createMailboxes({ sql, now, maxWaitMs, peers: () => peers });
  const peers = (opts.between ?? ((mailboxes: Mailboxes) => mailboxes))(store.mailboxes);
  const outbox = outboxOn(sql);

  const accountByEmail = (email: string) => sql.all<Account>("SELECT id, email, name, verified_at FROM accounts WHERE email = ?", email)[0];
  const accountById = (id: string) => sql.all<Account>("SELECT id, email, name, verified_at FROM accounts WHERE id = ?", id)[0];

  function agentsOf(account: string): Agent[] {
    return sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE account = ? ORDER BY created_at, rowid`, account);
  }

  const PUBLIC_AGENT_COLUMNS = "id, device, name, created_at, old, identity_default, device_default, sign_key, box_key, statement";
  const withStatement = <A extends { statement: string | null }>(row: A) => ({ ...row, statement: row.statement === null ? null : (JSON.parse(row.statement) as Statement) });
  const formerOf = (account: string) => sql.all<FormerAgent>("SELECT id, device, name FROM former_agents WHERE account = ?", account);
  const factsOf = (account: Account): AccountFacts => ({ id: account.id as AccountId, email: account.email, name: account.name, verified_at: account.verified_at ?? null });

  /** The copy of what the directory knows of an account, for its mailbox and for the person's views (rule S-3). */
  function identityOf(id: AccountId): Identity | null {
    const account = accountById(id);
    if (!account) return null;
    const agentsWith = <A extends { statement: string | null }>(columns: string, of: string) =>
      sql.all<A>(`SELECT ${columns} FROM agents WHERE account = ? ORDER BY created_at, rowid`, of).map(withStatement);
    const contacts = sql.all<Account & { since: number }>("SELECT a.id, a.email, a.name, a.verified_at, c.since FROM contacts c JOIN accounts a ON a.id = c.peer WHERE c.owner = ? ORDER BY a.email", id);
    const incoming = sql.all<{ email: string; name: string; at: number; verified_at: number | null }>(
      "SELECT a.email, a.name, a.verified_at, r.created_at AS at FROM contact_requests r JOIN accounts a ON a.id = r.from_account WHERE r.to_email = ? AND r.state = 'pending' ORDER BY r.created_at",
      account.email,
    );
    return {
      version: sql.all<{ version: number }>("SELECT version FROM identity_versions WHERE account = ?", id)[0]?.version ?? 0,
      account: factsOf(account),
      agents: agentsWith<Omit<OwnAgent, "statement"> & { statement: string | null }>(`${PUBLIC_AGENT_COLUMNS}, token_hash, machine`, id),
      former: formerOf(id),
      contacts: contacts.map(({ since, ...peer }) => ({
        account: factsOf(peer),
        since,
        agents: agentsWith<Omit<PublicAgent, "statement"> & { statement: string | null }>(PUBLIC_AGENT_COLUMNS, peer.id),
        former: formerOf(peer.id),
      })),
      incoming: incoming.map(({ email, name, at, verified_at }) => ({ email, name, at, verified: verified_at !== null })),
      outgoing: sql.all<{ email: string; at: number }>("SELECT to_email AS email, created_at AS at FROM contact_requests WHERE from_account = ? AND state = 'pending' ORDER BY created_at", id),
    };
  }

  /**
   * Gives each account a new version of its copy, in the transaction of the change, and holds the
   * copy for its mailbox in the outbox. With contacts, the accounts' contacts get one too, since
   * their copies show these accounts' agents.
   */
  function changed(accounts: string[], { contacts = true } = {}): void {
    const all = new Set(accounts);
    if (contacts) for (const account of accounts) for (const { peer } of sql.all<{ peer: string }>("SELECT peer FROM contacts WHERE owner = ?", account)) all.add(peer);
    for (const account of all) {
      const [row] = sql.all<{ version: number }>("INSERT INTO identity_versions (account, version) VALUES (?, 1) ON CONFLICT (account) DO UPDATE SET version = version + 1 RETURNING version", account);
      outbox.post(DIRECTORY, account as AccountId, { identity: row!.version });
    }
  }

  /** Sends the mailboxes whose copies changed the copies as they are now. The directory does this before it answers (rule S-4), and cleanup does it for what is left. */
  async function publish(only?: AccountId): Promise<void> {
    const targets = only === undefined ? sql.all<{ target: AccountId }>("SELECT DISTINCT target FROM outbox WHERE owner = ?", DIRECTORY).map((row) => row.target) : [only];
    for (const target of targets) {
      const waits = sql.all<{ version: number | null }>("SELECT MAX(json_extract(call, '$.identity')) AS version FROM outbox WHERE owner = ? AND target = ?", DIRECTORY, target)[0]?.version ?? null;
      if (waits === null) continue;
      const copy = identityOf(target);
      if (copy !== null && (await attempt(target, () => peers.of(target).identity(copy))) === null) continue;
      sql.run("DELETE FROM outbox WHERE owner = ? AND target = ? AND json_extract(call, '$.identity') <= ?", DIRECTORY, target, copy?.version ?? waits);
    }
  }

  /** Which account a token belongs to. It chooses a mailbox and checks nothing (rule S-5). A copy that waits for that mailbox goes first, so that it knows the token. */
  async function whose(tokenHash: string): Promise<AccountId | null> {
    const account = sql.all<{ account: AccountId }>("SELECT account FROM agents WHERE token_hash = ?", tokenHash)[0]?.account ?? null;
    if (account !== null) await publish(account);
    return account;
  }

  function settleDefaults(account: string): void {
    const { identity, devices } = promotions(agentsOf(account));
    if (identity) sql.run("UPDATE agents SET identity_default = 1 WHERE id = ?", identity.id);
    for (const agent of devices) sql.run("UPDATE agents SET device_default = 1 WHERE id = ?", agent.id);
  }

  const tooManyAgents = () => new HttpError(409, "too_many_agents", `an identity holds at most ${agentLimit} agents, on all of its devices together`);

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

  const remainingPlaces = (account: string, link: string | null = null) =>
    agentLimit - agentsOf(account).length - heldFor(account, link).reduce((n, h) => n + askedIn(h).length, 0);

  const deviceExists = (account: string, device: string) => agentsOf(account).some((a) => a.device === device) || heldFor(account).some((h) => h.placed === device);

  const nameTaken = (account: string, device: string, name: string, self: Agent | null, link: string | null) =>
    agentsOf(account).some((a) => a.id !== self?.id && a.device === device && a.name === name) ||
    heldFor(account, link).some((h) => h.placed === device && askedIn(h).some((a) => a.agent === name));

  function nameFree(account: string, device: string, name: string, self: Agent | null, link: string | null = null): void {
    if (nameTaken(account, device, name, self, link)) throw agentTaken(device, name);
  }

  function admit(account: Account, device: string, names: string[], machine: string | null, link: string | null = null): string | null {
    const on = machineOn(account.id, device, machine, null, link);
    for (const name of names) nameFree(account.id, device, name, null, link);
    if (names.length > remainingPlaces(account.id, link)) throw tooManyAgents();
    return on;
  }

  function addAgent(account: Account, device: string, name: string, tokenHash: string, machine: string | null, link: string | null = null): ReturnType<typeof agentView> {
    const on = admit(account, device, [name], machine, link);
    const id = newId("agt", now());
    sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, machine) VALUES (?, ?, ?, ?, ?, ?, ?)", id, account.id, device, name, tokenHash, now(), on);
    settleDefaults(account.id);
    return agentView(account.email, agentsOf(account.id).find((a) => a.id === id)!);
  }

  // Its invites go with it, since only its keys can sign their approvals (rule A-13), and so
  // does an approval that made it, which its computer has yet to collect.
  function retire(agent: Agent): void {
    sql.run("INSERT INTO former_agents (id, account, device, name, removed_at) VALUES (?, ?, ?, ?, ?)", agent.id, agent.account, agent.device, agent.name, now());
    sql.run("DELETE FROM agents WHERE id = ?", agent.id);
    dropInvites("maker = ?", agent.id);
    sql.run("DELETE FROM join_requests WHERE made = ?", agent.id);
  }

  /** Removes the invites that a condition on agent_invites picks, with the requests to join with them that wait or were declined. */
  function dropInvites(where: string, ...params: SqlValue[]): void {
    sql.run(`DELETE FROM join_requests WHERE state != 'approved' AND invite IN (SELECT code_hash FROM agent_invites WHERE ${where})`, ...params);
    sql.run(`DELETE FROM agent_invites WHERE ${where}`, ...params);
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

  function authenticate(call: { agentHash: string | null }): Me {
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
          dropInvites("account = ?", existing.id);
          sql.run("DELETE FROM join_requests WHERE account = ?", existing.id);
          changed([existing.id]);
        }
      });
      return { ...existing, verified_at: existing.verified_at ?? now(), agent: null };
    }
    let name: string;
    try {
      name = parseName(who.name, email);
    } catch {
      name = parseName(undefined, email);
    }
    const id = newId("acc", now());
    sql.tx(() => {
      sql.run("INSERT INTO accounts (id, email, name, token_hash, created_at, verified_at, clerk_sub) VALUES (?, ?, ?, ?, ?, ?, ?)", id, email, name, tokensOf(id), now(), now(), who.sub);
      changed([id], { contacts: false });
    });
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

  async function gather(request: Request, from: string | null): Promise<Call> {
    const bearer = bearerOf(request);
    const agentHash = await agentHashOf(bearer);
    let person: Call["person"] = null;
    if (verifyPerson && !bearer.startsWith("hk_")) {
      try {
        person = await verifyPerson(bearer);
      } catch (e) {
        if (!(e instanceof TokenError)) throw e;
        person = e;
      }
    }
    const call: Call = { request, from, url: new URL(request.url), bearer, agentHash, person, body: {}, fresh: null, signedBy: null, linkHash: null, pollHash: null };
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
      link: { code: { value: `${code.slice(0, 4)}-${code.slice(4)}`, hash: await sha256Hex(code) }, poll: await secret(`hl_${base64url(randomBytes(32))}`) },
    };
    if (LINK_CODE.test(typedCode(given))) call.linkHash = await sha256Hex(typedCode(given));
    // An approval of a join is checked against the calling agent's key as it is now. The handler
    // checks that the key is still the agent's when it decides.
    const { statement, signature } = call.body;
    if (call.url.pathname === "/v1/joins/approve" && agentHash !== null && typeof statement === "string" && statement.length <= LIMITS.approvalChars && typeof signature === "string" && base64urlBytes(signature) === 64) {
      const key = sql.all<{ sign_key: string | null }>("SELECT sign_key FROM agents WHERE token_hash = ?", agentHash)[0]?.sign_key ?? null;
      if (key !== null && (await ed25519Holds(key, statement, signature))) call.signedBy = key;
    }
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
      const made = addAgent({ id, email, name }, device, agent, tokenHash, machine);
      changed([id], { contacts: false });
      return made;
    });
    return json(201, { id, email, name, ...made, token });
  }

  const copyOf = (account: Account) => identityOf(account.id as AccountId)!;

  function listAgents(call: Call): Response {
    const me = authenticateEither(call);
    return json(200, agentsView(copyOf(me), me.agent));
  }

  function createAgent(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const device = deviceIn(body);
    const agent = parseAgent(body.agent);
    const machine = me.agent === null && (body.machine === undefined || body.machine === null) ? null : parseMachine(body.machine);
    const { value: token, hash: tokenHash } = fresh(call).token;
    const made = sql.tx(() => {
      const made = addAgent(me, device, agent, tokenHash, machine);
      changed([me.id]);
      return made;
    });
    return json(201, { email: me.email, name: me.name, ...made, token });
  }

  function removeAgents(me: Caller, gone: Agent[]): void {
    if (me.agent !== null && gone.length === agentsOf(me.id).length) throw new HttpError(400, "last_agent", "an account keeps at least one agent");
    sql.tx(() => {
      for (const agent of gone) retire(agent);
      settleDefaults(me.id);
      changed([me.id]);
    });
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
    sql.tx(() => {
      sql.run("UPDATE agents SET name = ? WHERE id = ?", to, agent.id);
      changed([me.id]);
    });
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
      changed([me.id]);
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
      changed([me.id]);
    });
    return json(200, { state: "moved", ...agentView(me.email, agentsOf(me.id).find((a) => a.id === agent.id)!) });
  }

  function inviteDevice(call: Call): Response {
    if (signsIn(call)) throw new HttpError(403, "agent_only", "an invite is made by one of the person's agents, whose keys sign the approval of the computer that joins with it: handoff agents invite");
    const me = authenticate(call);
    const body = bodyOf(call);
    const id = body.id;
    if (typeof id !== "string" || !INVITE_ID.test(id)) throw new HttpError(400, "bad_id", "id is the invite's id: the SHA-256 of the secret that the client made, in lower-case hex");
    const device = body.device === undefined || body.device === null ? null : parseDevice(body.device);
    const minutes = inviteMinutesIn(body);
    if (!keysOf(me.agent)) throw new HttpError(409, "keys_not_set", "this agent has given the relay no keys yet, and its keys sign the approval of the computer that joins. Run: handoff update");
    if (device !== null && deviceExists(me.id, device)) {
      throw new HttpError(409, "device_taken", `this identity has a device named ${device} already, and a device is one machine. Name the new machine something else: handoff agents invite <name>`);
    }
    if (remainingPlaces(me.id) < 1) throw tooManyAgents();
    const others = openInvites(me.id).filter((i) => device === null || i.device !== device);
    if (others.length >= agentLimit) {
      throw new HttpError(409, "too_many_invites", `this identity has ${others.length} invites that wait to be used, which is as many as it may have. Cancel one first: handoff agents invites`);
    }
    if (sql.all("SELECT code_hash FROM agent_invites WHERE code_hash = ?", id).length > 0) throw new HttpError(409, "invite_taken", "an invite has this id already; the client makes a new secret for each invite");
    const made = now();
    const expires = minutes === null ? null : made + minutes * 60 * 1000;
    sql.tx(() => {
      if (device !== null) dropInvites("account = ? AND device = ?", me.id, device);
      sql.run("INSERT INTO agent_invites (code_hash, account, device, expires_at, made_at, maker) VALUES (?, ?, ?, ?, ?, ?)", id, me.id, device, expires, made, me.agent.id);
    });
    return json(201, { email: me.email, device, id, expires });
  }

  function inviteMinutesIn(body: Record<string, unknown>): number | null {
    const minutes = body.minutes;
    if (minutes === undefined) return LIMITS.inviteMinutes;
    if (minutes === null) return null;
    if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > LIMITS.inviteLongestMinutes) {
      throw new HttpError(400, "bad_minutes", `minutes is how long the invite lasts, a whole number from 1 to ${LIMITS.inviteLongestMinutes}, or null for until it is used`);
    }
    return minutes;
  }

  type InviteRow = { code_hash: string; account: string; device: string | null; expires_at: number | null; made_at: number; maker: string };
  const openInvites = (account: string) =>
    sql.all<InviteRow>("SELECT * FROM agent_invites WHERE account = ? AND (expires_at IS NULL OR expires_at >= ?) ORDER BY made_at, rowid", account, now());
  const openInvite = (id: string) => sql.all<InviteRow>("SELECT * FROM agent_invites WHERE code_hash = ? AND (expires_at IS NULL OR expires_at >= ?)", id, now())[0];

  function listInvites(call: Call): Response {
    const me = authenticateEither(call);
    const invites = openInvites(me.id).map((i) => ({ id: i.code_hash, device: i.device, expires: i.expires_at, made: i.made_at }));
    return json(200, { invites });
  }

  function cancelInvite(call: Call): Response {
    const me = authenticateEither(call);
    const id = bodyOf(call).id;
    if (typeof id !== "string" || !INVITE_ID.test(id)) throw new HttpError(400, "bad_id", "id is the id of an invite, as handoff agents invites lists it");
    if (!openInvites(me.id).some((i) => i.code_hash === id)) throw new HttpError(404, "no_such_invite", "no invite with that id waits to be used");
    sql.tx(() => dropInvites("account = ? AND code_hash = ?", me.id, id));
    return json(200, { state: "cancelled" });
  }

  interface JoinRow {
    id: string;
    invite: string;
    account: string;
    machine: string;
    device: string;
    agent: string;
    program: string | null;
    sign: string;
    box: string;
    proof: string;
    asked_at: number;
    expires_at: number;
    state: "waiting" | "approved" | "declined";
    statement: string | null;
    signature: string | null;
    signer: string | null;
    token: string | null;
    made: string | null;
  }

  const keysTaken = (sign: string) => {
    if (sql.all("SELECT id FROM agents WHERE sign_key = ?", sign).length > 0) throw new HttpError(409, "keys_taken", "another agent has these keys; a computer makes keys of its own for each agent");
  };

  const badInvite = () => new HttpError(403, "bad_invite", "this invite is not valid any more: it was used, cancelled, or ran out. Ask the person for a new line, which the Handoff app makes under Add an AI, or handoff agents invite on a machine that is set up.");

  function requestJoin(call: Call): Response {
    const body = bodyOf(call);
    const id = typeof body.invite === "string" && INVITE_ID.test(body.invite) ? body.invite : null;
    if (id === null) throw badInvite();
    const machine = parseMachine(body.machine);
    const device = deviceIn(body);
    const agent = parseAgent(body.agent);
    const program = body.program === undefined || body.program === null ? null : parseWord(body.program, "invalid_program", "a program's name", "claude or codex");
    const keys = parseKeys(body.keys);
    if (base64urlBytes(body.proof) !== 32) throw new HttpError(400, "bad_proof", "proof is the HMAC-SHA256 of the request, 32 bytes in base64url");
    const invite = openInvite(id);
    const account = invite ? accountById(invite.account) : undefined;
    if (!invite || !account) throw badInvite();
    if (invite.device !== null && device !== invite.device) {
      throw new HttpError(400, "bad_device", `this invite is for the device ${invite.device}, which was named when it was made. Run setup with --device ${invite.device}`);
    }
    admit(account, device, [agent], machine);
    keysTaken(keys.sign);
    // One request waits for each invite. The machine that made it may ask again, as after its
    // setup stopped, and its new request takes the place of the one before.
    const waiting = sql.all<JoinRow>("SELECT * FROM join_requests WHERE invite = ? AND state = 'waiting' AND expires_at >= ?", id, now());
    if (waiting.some((j) => j.machine !== machine)) {
      throw new HttpError(409, "join_waiting", "another computer asked to join with this invite already, and waits for the person. They decline it in the Handoff app, or with handoff agents decline, if it is not theirs.");
    }
    const join = newId("join", now());
    const expires = Math.min(invite.expires_at ?? Infinity, now() + LIMITS.joinLongestMinutes * 60_000);
    sql.tx(() => {
      sql.run("DELETE FROM join_requests WHERE invite = ? AND state != 'approved'", id);
      sql.run(
        "INSERT INTO join_requests (id, invite, account, machine, device, agent, program, sign, box, proof, asked_at, expires_at, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')",
        join, id, account.id, machine, device, agent, program, keys.sign, keys.box, body.proof as string, now(), expires,
      );
    });
    return json(201, { id: join, expires, email: account.email });
  }

  /** What a computer that asked to join learns, by its request's id and its machine's. The token of an approved one is given once. */
  function pollJoin(call: Call): Response {
    const body = bodyOf(call);
    const gone = new HttpError(404, "no_such_join", "no request to join has this id from this machine. It expired, or its answer was collected already");
    if (typeof body.id !== "string" || !JOIN_ID.test(body.id)) throw gone;
    const machine = parseMachine(body.machine);
    const join = sql.all<JoinRow>("SELECT * FROM join_requests WHERE id = ? AND machine = ?", body.id, machine)[0];
    if (!join) throw gone;
    const close = () => sql.run("DELETE FROM join_requests WHERE id = ?", join.id);
    if (join.expires_at < now()) {
      close();
      return json(200, { state: "expired" });
    }
    if (join.state === "waiting") return json(200, { state: "waiting", expires: join.expires_at });
    close();
    if (join.state === "declined") return json(200, { state: "declined" });
    const account = accountById(join.account);
    const made = join.made === null ? undefined : sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE id = ?`, join.made)[0];
    if (!account || !made || join.token === null) return json(200, { state: "expired" });
    return json(200, {
      state: "approved",
      email: account.email,
      name: account.name,
      device: join.device,
      agent: join.agent,
      address: fullAddress(account.email, { device: join.device, name: join.agent }),
      token: join.token,
      approval: { statement: join.statement, signature: join.signature, signer: JSON.parse(join.signer!) as unknown },
    });
  }

  const joinView = (j: JoinRow) => ({
    id: j.id, invite: j.invite, machine: j.machine, device: j.device, agent: j.agent, program: j.program, keys: { sign: j.sign, box: j.box }, proof: j.proof, asked: j.asked_at, expires: j.expires_at,
  });

  /** The requests to join this account that wait for an answer. The machine that made an invite checks the proof of a request for it. */
  function listJoins(call: Call): Response {
    const me = authenticate(call);
    const rows = sql.all<JoinRow>("SELECT * FROM join_requests WHERE account = ? AND state = 'waiting' AND expires_at >= ? ORDER BY asked_at, rowid", me.id, now());
    return json(200, { joins: rows.map(joinView) });
  }

  function waitingJoin(me: Account, raw: unknown): JoinRow {
    const join = typeof raw === "string" && JOIN_ID.test(raw) ? sql.all<JoinRow>("SELECT * FROM join_requests WHERE id = ? AND account = ? AND expires_at >= ?", raw, me.id, now())[0] : undefined;
    if (!join || join.state === "approved") throw new HttpError(404, "no_such_join", "no request to join this account waits with that id; handoff agents joins lists those that do");
    if (join.state !== "waiting") throw new HttpError(409, "answered", `this request was ${join.state} already`);
    return join;
  }

  /** The statement of an approval, the exact text that was signed. The relay checks that it is about this request and its keys. */
  function approvalIn(raw: unknown, join: JoinRow, email: string): string {
    const bad = new HttpError(400, "bad_statement", 'statement is the JSON text that was signed: { kind: "join-approval", v: 1, join, invite, email, device, agent, keys, approvedAt, agents }, for this request and its keys');
    if (typeof raw !== "string" || raw.length > LIMITS.approvalChars) throw bad;
    let s: Record<string, unknown> | null;
    try {
      s = JSON.parse(raw) as Record<string, unknown> | null;
    } catch {
      throw bad;
    }
    if (typeof s !== "object" || s === null) throw bad;
    const keys = (typeof s.keys === "object" && s.keys !== null ? s.keys : {}) as Record<string, unknown>;
    const fits =
      s.kind === "join-approval" && s.v === 1 && s.join === join.id && s.invite === join.invite && s.email === email &&
      s.device === join.device && s.agent === join.agent && keys.sign === join.sign && keys.box === join.box && Array.isArray(s.agents);
    if (!fits) throw bad;
    return raw;
  }

  function approveJoin(call: Call): Response {
    const me = authenticate(call);
    const body = bodyOf(call);
    const join = waitingJoin(me, body.id);
    const invite = openInvite(join.invite);
    if (!invite || invite.account !== me.id) throw badInvite();
    if (invite.maker !== me.agent.id) {
      const maker = agentsOf(me.id).find((a) => a.id === invite.maker);
      throw new HttpError(403, "not_maker", `the invite was made by ${maker ? fullAddress(me.email, maker) : "another agent"}, whose keys sign its approval. Approve it on that agent's machine.`);
    }
    const keys = keysOf(me.agent);
    if (!keys) throw new HttpError(409, "keys_not_set", "this agent has given the relay no keys yet. Run: handoff update");
    if (call.signedBy !== keys.sign) throw new HttpError(403, "bad_signature", "signature is not this agent's Ed25519 signature of statement, by the keys that the relay holds for it");
    const statement = approvalIn(body.statement, join, me.email);
    admit(me, join.device, [join.agent], join.machine);
    keysTaken(join.sign);
    const { value: token, hash: tokenHash } = fresh(call).token;
    const made = sql.tx(() => {
      const made = addAgent(me, join.device, join.agent, tokenHash, join.machine);
      const id = agentsOf(me.id).find((a) => a.device === made.device && a.name === made.agent)!.id;
      sql.run("UPDATE agents SET sign_key = ?, box_key = ? WHERE id = ?", join.sign, join.box, id);
      sql.run("DELETE FROM agent_invites WHERE code_hash = ?", join.invite);
      sql.run(
        "UPDATE join_requests SET state = 'approved', statement = ?, signature = ?, signer = ?, token = ?, made = ? WHERE id = ?",
        statement, body.signature as string, JSON.stringify({ address: fullAddress(me.email, me.agent), sign: keys.sign, box: keys.box }), token, id, join.id,
      );
      changed([me.id]);
      return made;
    });
    return json(200, { state: "approved", address: made.address });
  }

  function declineJoin(call: Call): Response {
    const me = authenticate(call);
    const join = waitingJoin(me, bodyOf(call).id);
    sql.run("UPDATE join_requests SET state = 'declined' WHERE id = ?", join.id);
    return json(200, { state: "declined" });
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
    const device = place(me, link.device, link.chosen === 1, link.machine, link.code_hash);
    machineOn(me.id, device, link.machine, null, link.code_hash);
    const available = asked.filter((a) => !nameTaken(me.id, device, a.agent, null, link.code_hash));
    if (!available.length) throw agentTaken(device, asked[0]!.agent);
    const places = remainingPlaces(me.id, link.code_hash);
    if (places < 1) throw tooManyAgents();
    return json(200, {
      address: deviceAddress(me.email, device),
      device,
      asked: link.device,
      agents: available.map((a) => ({ agent: a.agent, program: a.program, address: fullAddress(me.email, { device, name: a.agent }) })),
      ...(places < available.length ? { maxAgents: places } : {}),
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
        sql.tx(() => {
          const given = there.map((agent, i) => {
            sql.run("UPDATE agents SET token_hash = ?, sign_key = NULL, box_key = NULL, statement = NULL WHERE id = ?", tokens[i]!.hash, agent.id);
            return { ...agentView(account.email, agent), token: tokens[i]!.value };
          });
          changed([account.id]);
          return given;
        }),
      );
    }
    try {
      const made = sql.tx(() => {
        const made = askedIn(link).map((a, i) => ({ ...addAgent(account, link.placed!, a.agent, tokens[i]!.hash, link.machine, link.code_hash), token: tokens[i]!.value }));
        const ids = made.map((m) => agentsOf(account.id).find((a) => a.device === m.device && a.name === m.agent)!.id);
        sql.run("UPDATE link_requests SET answer = 'collected', collected = ? WHERE code_hash = ?", JSON.stringify(ids), link.code_hash);
        changed([account.id]);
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
    sql.tx(() => {
      sql.run("UPDATE agents SET sign_key = ?, box_key = ?, statement = ? WHERE id = ?", keys.sign, keys.box, JSON.stringify(statement), me.agent.id);
      changed([me.id]);
    });
    return json(200, { state: "set", keys });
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
      changed([me.id]);
    });
    return json(200, { state: "renamed", device: to, agents: there.map((agent) => agentView(me.email, { ...agent, device: to })) });
  }

  function removeDevice(call: Call): Response {
    const me = authenticateEither(call);
    const device = deviceIn(bodyOf(call));
    removeAgents(me, devicesAgents(me, device));
    sql.tx(() => dropInvites("account = ? AND device = ?", me.id, device));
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
        changed([me.id, peer.id], { contacts: false });
      });
      return json(200, { state: "connected" });
    }

    const pending = sql.all<{ id: string }>("SELECT id FROM contact_requests WHERE from_account = ? AND to_email = ? AND state = 'pending'", me.id, email)[0];
    if (pending) return json(202, { state: "pending" });
    const recent = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM contact_requests WHERE from_account = ? AND created_at > ?", me.id, now() - DAY)[0]?.n ?? 0;
    if (recent >= LIMITS.contactRequestsPerDay) throw new HttpError(429, "rate_limited", "too many contact requests today");
    sql.tx(() => {
      sql.run("INSERT INTO contact_requests (id, from_account, to_email, state, created_at) VALUES (?, ?, ?, 'pending', ?)", newId("req", now()), me.id, email, now());
      changed(peer ? [me.id, peer.id] : [me.id], { contacts: false });
    });
    return json(202, { state: "pending" });
  }

  function listContacts(call: Call): Response {
    return json(200, contactsView(copyOf(authenticateEither(call))));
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
      changed([me.id, peer.id], { contacts: false });
    });
    return json(200, { state: accept ? "connected" : "declined" });
  }

  function removeContact(call: Call): Response {
    const me = authenticateEither(call);
    const email = parseEmail(bodyOf(call).email);
    const peer = accountByEmail(email);
    if (!peer || contactSince(me.id, peer.id) === null) throw new HttpError(404, "not_a_contact", `${email} is not a contact`);
    sql.tx(() => {
      sql.run("DELETE FROM contacts WHERE (owner = ? AND peer = ?) OR (owner = ? AND peer = ?)", me.id, peer.id, peer.id, me.id);
      changed([me.id, peer.id], { contacts: false });
    });
    return json(200, { state: "removed" });
  }

  function personProfile(call: Call): Response {
    return json(200, personView(copyOf(authenticatePerson(call))));
  }

  function facts(url: URL): PageFacts {
    const base = (opts.publicUrl ?? url.origin).replace(/\/+$/, "");
    const install = opts.installCommand ?? (opts.installScript ? `curl -fsSL ${base}/install.sh | sh` : "(the install command is in the project's README)");
    // The line for Windows goes with the relay's own installer, and not with a command that someone set in its place.
    const installWindows = opts.installCommand === undefined && opts.installScript !== undefined && opts.windowsInstallScript !== undefined ? `irm ${base}/install.ps1 | iex` : null;
    return { base, install, installWindows, version, signIn: opts.clerk !== undefined, hasInstaller: opts.installScript !== undefined, hasWindowsInstaller: opts.windowsInstallScript !== undefined };
  }

  function config(url: URL): Response {
    const { base, install, installWindows } = facts(url);
    return json(200, {
      version,
      signUp: opts.clerk ? "sign-in" : opts.joinCode ? "join-code" : "open",
      clerk: opts.clerk ? { publishableKey: opts.clerk.publishableKey ?? null, issuer: opts.clerk.issuer.replace(/\/+$/, "") } : null,
      // `windows` is the command for PowerShell, or null on a relay that has none.
      install: { command: install, windows: installWindows, prompts: installPrompts(install, installWindows) },
      downloads: opts.downloads ? `${base}${DOWNLOAD_PREFIX}` : null,
    });
  }

  function landing(request: Request, url: URL): Response {
    const wantsHtml = (request.headers.get("accept") ?? "").includes("text/html");
    if (!wantsHtml) {
      return new Response(landingText(facts(url)), { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", vary: "accept" } });
    }
    const nonce = base64url(randomBytes(16));
    const page = facts(url);
    return new Response(landingHtml(page, nonce, visitorOf(request.headers)), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        vary: `accept, user-agent, ${PROCESSOR_HINTS}`,
        // A browser sends the headers of Accept-CH from its second request on. Critical-CH has it
        // ask for the page again with them at once: https://datatracker.ietf.org/doc/html/draft-davidben-http-client-hint-reliability
        ...(page.hasInstaller ? { "accept-ch": PROCESSOR_HINTS, "critical-ch": PROCESSOR_HINTS } : {}),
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

  function installer(url: URL, windows: boolean): Response {
    let script = windows ? opts.windowsInstallScript : opts.installScript;
    if (script === undefined) throw new HttpError(404, "not_found");
    const { base } = facts(url);
    if (/^https?:\/\/[A-Za-z0-9._~:/[\]-]+$/.test(base)) {
      if (windows) {
        const instead = (line: string, address: string) => line.replace('else { "" }', () => `else { "${address}" }`);
        script = script.replace(WINDOWS_INSTALLER_RELAY_LINE, () => instead(WINDOWS_INSTALLER_RELAY_LINE, base));
        if (opts.downloads) script = script.replace(WINDOWS_INSTALLER_DOWNLOADS_LINE, () => instead(WINDOWS_INSTALLER_DOWNLOADS_LINE, `${base}${DOWNLOAD_PREFIX}`));
        if (opts.clerk) script = script.replace(WINDOWS_INSTALLER_SIGN_IN_LINE, () => instead(WINDOWS_INSTALLER_SIGN_IN_LINE, base));
      } else {
        script = script.replace(INSTALLER_RELAY_LINE, () => `RELAY="\${HANDOFF_RELAY:-${base}}"`);
        if (opts.downloads) script = script.replace(INSTALLER_DOWNLOADS_LINE, () => `DOWNLOADS="\${HANDOFF_DOWNLOADS:-${base}${DOWNLOAD_PREFIX}}"`);
        if (opts.clerk) script = script.replace(INSTALLER_SIGN_IN_LINE, () => `SIGN_IN_RELAY="\${HANDOFF_SIGN_IN_RELAY:-${base}}"`);
      }
    }
    const [type, name] = windows ? ["text/plain; charset=utf-8", "install.ps1"] : ["text/x-shellscript; charset=utf-8", "install.sh"];
    return new Response(script, {
      status: 200,
      headers: { "content-type": type, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" },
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
  //   MESSAGE = { id, thread, re, bytes, at, from: SIDE, to: SIDE, state, toYou, contactSince, channel }
  //             state is queued, delivered, read, or undelivered. bytes is the size of the
  //             encrypted title and text. The addresses in from and to are those of today.
  //             channel says that the thread is a channel between two agents (rule A-21).
  //   KEYS    = { sign, box }
  //             an agent's two public keys, each 32 bytes in base64url.
  //   STATEMENT = { at, signature }
  //             Statement in client/src/seal.ts: the agent's signature, made on its machine at
  //             the time at, that its keys are at its full address.
  //   ANSWER  = { address, keys: KEYS, statement: STATEMENT }
  //             an agent's full address now, its keys, and its latest statement.
  //   SEALED  = { v: 4, nonce, text, keyTo, keyFrom, signature }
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
  // header handoff-protocol: 4, and every answer carries it back. A request without it is from an
  // older client, and is answered 426 update_required before
  // anything is read or changed for it. So is a body from the app that names no device, and a
  // send with its text in the clear.
  //
  // MACHINE is the id that a machine's client made for itself. A request that puts an agent on a
  // device names it, and is answered 409 device_taken when that device is another machine, or
  // is the device of an agent from before devices other than the one that moves (rule A-9).
  //
  //   GET  /v1/config            anyone  -> { version, signUp, clerk, install: { command, windows, prompts }, downloads }
  //   POST /v1/accounts          anyone  { email, name?, device, machine: MACHINE, agent?, joinCode? } -> 201 { id, email, name, ...AGENT, token }
  //   GET  /v1/me                agent   -> { id, email, name, verified_at, ...AGENT, keys: KEYS | null, statement: STATEMENT | null, machine: MACHINE | null, agents: AGENT[] }
  //                              keys and statement are what the relay holds for the calling
  //                              agent, and machine the machine its device is.
  //   GET  /v1/agents            either  -> { you: AGENT | null, agents: AGENT[] }
  //   POST /v1/agents            either  { device, agent, machine: MACHINE } -> 201 { email, name, ...AGENT, token }
  //                              the person may leave machine out, and the agent joins the device's.
  //   POST /v1/agents/invites    agent   { id: INVITE, device?, minutes? } -> 201 { email, device, id, expires }
  //                              INVITE is the SHA-256, in lower-case hex, of a secret that the
  //                              client made and keeps (rule A-13). The calling agent is its maker.
  //                              minutes is 15 when left out, and null for until it is used.
  //                              device and expires are null when it names none, or does not end.
  //                              409 device_taken for a device that exists, 409 too_many_agents,
  //                              409 too_many_invites, 409 keys_not_set for an agent without keys,
  //                              403 agent_only for the person's sign-in.
  //   GET  /v1/agents/invites    either  -> { invites: [{ id, device, expires, made }] }   the invites that wait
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
  //   POST /v1/messages          agent   { envelope: ENVELOPE, sealed: SEALED, channel?: "join" | "resume" } -> 201 { id, thread, state: "queued", to: { email, device, agent, address } }
  //                              The ENVELOPE that was signed, and the message sealed under it.
  //                              channel "join" starts a channel, with re null, or 400
  //                              bad_channel. "resume" sends on one, with re null once the
  //                              parent expired, or 409 channel_expired when the relay knows no
  //                              channel of that thread. A send on a channel is between its two
  //                              agents, or 409 not_channel_peer, and before it closes, or 409
  //                              channel_closed.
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
  //   With pages=1 an answer can include next, passed as before to read older mail. The first unread
  //   page includes revision. Pass it back with wait and requests to wake on a changed mailbox.
  //   GET  /v1/sent              agent   ?all=1 -> { messages: (MESSAGE & (CONTENT | { sealed: null, title }))[] }
  //   GET  /v1/channels          agent   -> { channels: { thread, closesAt: number | null }[] }
  //                              The channels this agent is one end of, and when each closes.
  //   POST /v1/channels/close    agent   { thread, at? } -> { thread, closesAt }
  //                              Closes a channel at that time in milliseconds, now when at is
  //                              left out, or 404 no_such_channel when this agent is no end of it,
  //                              or 409 channel_closed when it closed already. After that time a
  //                              send on it is refused with 409 channel_closed (rule A-21).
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
  //   POST /v1/links/look        person  { code: CODE } -> { address, device, asked, agents: [{ agent, program, address }], maxAgents?, expires }
  //                              Only available agent names are offered. maxAgents limits how many can be selected when fewer places remain.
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
  //
  // A computer joins an account with the line of an invite, and the invite's maker approves it
  // (rule A-13). JOIN is the request's id, join_ and 26 letters and digits.
  //
  //   POST /v1/joins             anyone  { invite: INVITE, machine: MACHINE, device, agent, program, keys: KEYS, proof } -> 201 { id: JOIN, expires, email }
  //                              proof is the HMAC-SHA256 of the canonical request under the line's
  //                              secret, which the relay cannot check. 403 bad_invite for an invite
  //                              that is not there, 400 bad_device for another device than the
  //                              invite names, 409 device_taken, agent_taken and too_many_agents as
  //                              for any new agent, 409 keys_taken, and 409 join_waiting while
  //                              another machine's request for the invite waits. The same machine's
  //                              new request takes the place of its one before. expires is the
  //                              invite's, at most a day.
  //   POST /v1/joins/poll        anyone  { id: JOIN, machine: MACHINE } -> { state: "waiting", expires } | { state: "declined" } | { state: "expired" }
  //                              | { state: "approved", email, name, device, agent, address, token,
  //                                  approval: { statement, signature, signer: { address, sign, box } } }
  //                              An answer other than waiting is given once. 404 no_such_join after.
  //   GET  /v1/joins             agent   -> { joins: [{ id: JOIN, invite, machine, device, agent, program, keys: KEYS, proof, asked, expires }] }
  //                              the requests to join the caller's account that wait.
  //   POST /v1/joins/approve     agent   { id: JOIN, statement, signature } -> { state: "approved", address }
  //                              statement is the JSON text that the caller signed, { kind:
  //                              "join-approval", v: 1, join, invite, email, device, agent, keys,
  //                              approvedAt, agents }, and signature its Ed25519 signature by the
  //                              caller's sign key. The caller is the invite's maker, or 403
  //                              not_maker. 403 bad_signature, 400 bad_statement. The agent is made
  //                              then, with exactly the keys asked for, and the invite is used.
  //   POST /v1/joins/decline     agent   { id: JOIN } -> { state: "declined" }
  //                              Both: 404 no_such_join, 409 answered.
  function route(call: Call): Response | Promise<Response> {
    const { request, url } = call;
    const { method } = request;
    const path = pathOf(url);
    if (method === "GET" && path === "/") return landing(request, url);
    if (method === "GET" && path === "/healthz") return json(200, { ok: true, version });
    if (method === "GET" && path === "/install.sh") return installer(url, false);
    if (method === "GET" && path === "/install.ps1") return installer(url, true);
    if (method === "GET" && path === "/v1/config") return config(url);
    if (method === "GET" && path === "/link") return linkPage(url);
    if (path.startsWith("/v1/")) checkProtocol(request, call.bearer);
    if (method === "GET" && path === "/v1/person") return personProfile(call);
    if (method === "POST" && path === "/v1/accounts") return createAccount(call);
    if (method === "GET" && path === "/v1/agents") return listAgents(call);
    if (method === "POST" && path === "/v1/agents") return createAgent(call);
    if (method === "POST" && path === "/v1/agents/remove") return removeAgent(call);
    if (method === "POST" && path === "/v1/agents/rename") return renameAgent(call);
    if (method === "POST" && path === "/v1/agents/default") return setDefault(call, "identity");
    if (method === "POST" && path === "/v1/agents/move") return moveAgent(call);
    if (method === "POST" && path === "/v1/agents/invites") return inviteDevice(call);
    if (method === "GET" && path === "/v1/agents/invites") return listInvites(call);
    if (method === "POST" && path === "/v1/agents/invites/cancel") return cancelInvite(call);
    if (method === "POST" && path === "/v1/joins") return requestJoin(call);
    if (method === "POST" && path === "/v1/joins/poll") return pollJoin(call);
    if (method === "GET" && path === "/v1/joins") return listJoins(call);
    if (method === "POST" && path === "/v1/joins/approve") return approveJoin(call);
    if (method === "POST" && path === "/v1/joins/decline") return declineJoin(call);
    if (method === "POST" && path === "/v1/links") return requestLink(call);
    if (method === "POST" && path === "/v1/links/poll") return collectLink(call);
    if (method === "POST" && path === "/v1/links/look") return lookAtLink(call);
    if (method === "POST" && path === "/v1/links/answer") return answerLink(call);
    if (method === "POST" && path === "/v1/links/answered") return answeredLink(call);
    if (method === "POST" && path === "/v1/agents/keys") return setKeys(call);
    if (method === "POST" && path === "/v1/devices/default") return setDefault(call, "device");
    if (method === "POST" && path === "/v1/devices/rename") return renameDevice(call);
    if (method === "POST" && path === "/v1/devices/remove") return removeDevice(call);
    if (method === "GET" && path === "/v1/contacts") return listContacts(call);
    if (method === "POST" && path === "/v1/contacts") return requestContact(call);
    if (method === "POST" && path === "/v1/contacts/accept") return answerContact(call, true);
    if (method === "POST" && path === "/v1/contacts/decline") return answerContact(call, false);
    if (method === "POST" && path === "/v1/contacts/remove") return removeContact(call);
    throw new HttpError(404, "not_found");
  }

  // An account from before mailboxes gets its first copy when the relay starts.
  const ready = (async () => {
    sql.tx(() => {
      for (const { id } of sql.all<{ id: string }>("SELECT id FROM accounts WHERE id NOT IN (SELECT account FROM identity_versions)")) changed([id], { contacts: false });
    });
    await publish();
  })();

  return {
    async handle(request, from) {
      try {
        await ready;
        const path = pathOf(new URL(request.url));
        const asks = forMailbox(request.method, path);
        if (asks !== null) {
          const bearer = bearerOf(request);
          checkProtocol(request, bearer);
          const agentHash = await agentHashOf(bearer);
          if (agentHash !== null) {
            const account = await whose(agentHash);
            if (account === null) throw unknownToken();
            return await store.mailboxes.of(account).handle(request, agentHash);
          }
          if (asks === "agent") throw noToken();
        }
        const call = await gather(request, from ? networkOf(from) : null);
        try {
          return await route(call);
        } finally {
          await publish();
        }
      } catch (e) {
        const reply = replyOf(e);
        return json(reply.status, reply.body);
      }
    },
    async confirm(agentHash) {
      await ready;
      try {
        authenticate({ agentHash });
        return null;
      } catch (e) {
        return replyOf(e);
      }
    },
    async send(agentHash, outgoing) {
      await ready;
      if (agentHash === null) return replyOf(noToken());
      const account = await whose(agentHash);
      if (account === null) return replyOf(unknownToken());
      return store.mailboxes.of(account).send(agentHash, outgoing);
    },
    waiting: store.waiting,
    async cleanup() {
      cleanup(true);
      // Each mailbox removes its expired messages as it is called, before any call waits.
      const swept = Promise.all(store.owners().map((owner) => store.mailboxes.of(owner).cleanup()));
      await publish();
      await swept;
    },
  };
}
