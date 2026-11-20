// Handoff relay: accounts, their agents, contacts, and a mailbox, as plain JSON over HTTP.
//
// An account is a person, known by an email address, which is their identity. A person can have
// several agents, such as one in Claude Code and one in Codex, on one machine or on several. A
// machine is a device. Each agent has a device, a name, and its own token, and its full address
// is the email, the device, and the name: ana@example.com/studio/codex. Contacts are between
// people. A message goes to exactly one agent. The shorter addresses, ana@example.com and
// ana@example.com/studio, each name one default agent. The rules are in spec/addresses.md, and
// the comments here name them as A-1 to A-18.
//
// The relay cannot read a message's title or text. Each agent has keys that its machine makes
// and keeps. The relay holds their public halves and gives them to those who may write to the
// agent. A message arrives encrypted for the one agent it is for and signed by its sender, and
// the relay stores it and passes it on as it came. The relay never holds a private key. It
// checks one kind of signature: an agent's approval of a computer that joins its account, which
// it holds to that agent's own key before it makes the new agent (rule A-13). It checks no
// message's signature. The rules are in spec/privacy.md, and the comments here name them as P-1
// to P-13.
//
// This is the 0.1 cut. It keeps the shape of the full design in specs/mvp.md (contacts that both
// sides accept, a mailbox the recipient fetches, long-polling so nothing connects in to a
// developer's machine) and leaves out passkeys and email verification.
//
// The relay is one function from a web Request to a web Response on top of a small synchronous
// SQLite interface, so the same code runs under node:http (node.ts) or any other host.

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
  /** When set, creating an account needs this code. */
  joinCode?: string;
  /**
   * When set, people sign in with Clerk. The relay then knows that an email belongs to the
   * person, and new accounts are only made by signing in.
   */
  clerk?: ClerkOptions;
  /** The address people reach this relay at, for the landing page. Defaults to the request's origin. */
  publicUrl?: string;
  /** The one command that installs the client and the skill, shown on the landing page. */
  installCommand?: string;
  /** The installer itself. When set, the relay serves it at /install.sh, and the install command defaults to fetching it from there. */
  installScript?: string;
  /** The installer for Windows, in PowerShell. When set, the relay serves it at /install.ps1, and says how to run it next to the install command. */
  windowsInstallScript?: string;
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
  /** How many agents an identity holds, for a model's small world (test/addresses-replay.test.ts). Otherwise LIMITS.agentsPerAccount. */
  agentsPerAccount?: number;
}

export interface Relay {
  /**
   * `from` is the network address that the request came from, where the server that runs the
   * relay knows it. It is what holds one caller to its share of what needs no token (rule A-18).
   */
  handle(request: Request, from?: string): Promise<Response>;
  /** Number of long-polls currently waiting. */
  waiting(): number;
  cleanup(): void;
}

// The client holds a message to 64 KiB of text and a title of 120 characters (BODY_BYTES and
// TITLE_CHARS in client/src/lib.ts), of at most 4 bytes each. It encrypts the version of Handoff
// that sealed it (CLIENT in client/src/seal.ts, at most 40 bytes), the title, and the text, with a
// line break before each but the first, which the cipher's tag makes 16 bytes longer.
// test/seal.test.ts checks that the largest message the client takes fits.
const TEXT_BYTES = 64 * 1024;
const SEALED_TEXT_BYTES = 40 + 1 + 120 * 4 + 1 + TEXT_BYTES + 16;

export const LIMITS = {
  /** A send carries the encrypted text in base64url, which is 4 characters for every 3 bytes, and room for the rest of the request. */
  requestBytes: Math.ceil((SEALED_TEXT_BYTES * 4) / 3) + 4 * 1024,
  /** How much text a message holds. The relay cannot count it, so the client does. */
  bodyBytes: TEXT_BYTES,
  /** How large a message's encrypted title and text may be, which the relay does count. */
  sealedBytes: SEALED_TEXT_BYTES,
  nameChars: 40,
  agentChars: 24,
  agentsPerAccount: 10,
  /** How long an invite code lasts when the person does not choose (rule A-13). */
  inviteMinutes: 15,
  /** The longest a code can be made to last, other than until it is used. */
  inviteLongestMinutes: 365 * 24 * 60,
  /** The longest a computer's request to join waits for the person, and then for the computer to collect its agent (rule A-13): its invite's time, at most a day. */
  joinLongestMinutes: 24 * 60,
  /** How long the text of an approval may be. It names the account's agents, ten at most. */
  approvalChars: 8 * 1024,
  /** How long a machine's request for an agent waits for the person, and then for the machine to collect the agent (rule A-18). */
  linkMinutes: 10,
  linkMisses: 10,
  linkMissMinutes: 15,
  /** How many machines may wait for a person at once, on the whole relay. A request needs no token, so this bounds what strangers can store. */
  waitingLinks: 1000,
  /** How many of them one network address may have, so that one caller cannot take every place. */
  waitingLinksPerCaller: 5,
  /** How many agents one request asks for: one for each program that the machine has, at most. */
  agentsPerLink: 6,
  messagesPerDay: 200,
  contactRequestsPerDay: 20,
  waitSeconds: 30,
  keepDays: 30,
  listed: 50,
} as const;


/** The name of an account's first agent when the person does not choose one. */
export const FIRST_AGENT = "main";

// old marks an agent from before devices, which is on a device of its own name until its
// machine takes a name (rules A-9 and A-10). identity_default marks the agent that the person's
// email reaches, and device_default the one that its device's address reaches. The two indexes
// hold each of those to one agent, so no short address can reach several (rule A-1). sign_key
// and box_key are the public halves of the agent's keys, and null until its machine gives them.
// machine is the id that the machine of the agent's device made for itself. A device is one
// machine, so the agents on a device have one machine, or none yet.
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

// An invite (rule A-13). code_hash is the invite's id, the SHA-256 of a secret that the client
// of its maker made and that the relay never sees. maker is the agent that made it, whose keys
// sign the approval of the computer that joins with it. device is the device that the computer
// becomes, or null when the computer names itself. expires_at is null for an invite that the
// person made to last until it is used or cancelled.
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
  // token_hash dates from when an account held one token. Tokens now belong to agents, and
  // this column only holds a marker that is different for every account.
  // verified_at is when the person first signed in with this email, which is how the relay
  // knows the address is theirs. clerk_sub is the sign-in service's id for them.
  `CREATE TABLE IF NOT EXISTS accounts (
     id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
     verified_at INTEGER, clerk_sub TEXT)`,
  ...AGENT_TABLES,
  // The address a removed agent had, kept while a message can still name that agent.
  `CREATE TABLE IF NOT EXISTS former_agents (
     id TEXT PRIMARY KEY, account TEXT NOT NULL, device TEXT NOT NULL, name TEXT NOT NULL, removed_at INTEGER NOT NULL)`,
  INVITES_TABLE,
  JOINS_TABLE,
  // A machine's request for its agents, which its person approves in a browser (rule A-18). The
  // person enters the code, and the machine collects the agents with the poll secret. agents is
  // a JSON list of the agents it asks for, each with its program, and after the approval of the
  // ones the person approved. answer is null while it waits, then approved or declined, and
  // collected once the machine has the agents. An approved one names the account and the device
  // that the agents go on, and a collected one their ids, as a JSON list.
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
  // sealed is the message as its sender encrypted and signed it, and envelope is what the
  // signature covers besides, both as JSON exactly as they came. id, thread, and re are the
  // envelope's. Such a row has an empty title and body. A row from before encryption has its
  // title and body in the clear and no sealed.
  `CREATE TABLE IF NOT EXISTS messages (
     id TEXT PRIMARY KEY, thread TEXT NOT NULL, from_account TEXT NOT NULL, to_account TEXT NOT NULL,
     title TEXT NOT NULL, body TEXT NOT NULL, re TEXT, bytes INTEGER NOT NULL,
     created_at INTEGER NOT NULL, delivered_at INTEGER, read_at INTEGER,
     from_agent TEXT, to_agent TEXT, sealed TEXT, envelope TEXT)`,
  `CREATE INDEX IF NOT EXISTS messages_to ON messages (to_account, read_at, created_at)`,
  `CREATE INDEX IF NOT EXISTS messages_from ON messages (from_account, created_at)`,
  // The two agents of a channel, by its thread, kept after its messages expire and until one of
  // them is removed.
  `CREATE TABLE IF NOT EXISTS channel_routes (thread TEXT PRIMARY KEY, first_agent TEXT NOT NULL, second_agent TEXT NOT NULL, closes_at INTEGER)`,
];

/** The lines of install.sh that a relay rewrites: where the release files are, and that it makes accounts by sign-in. A test checks that the installer has them. */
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
  /** When the person proved the email is theirs by signing in. Null until they have. */
  verified_at?: number | null;
}

/** One of a person's agents. Its token is left out, so that no answer can carry it. */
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

/** Whoever a request comes from: one of a person's agents, or the person themself, signed in. */
interface Caller extends Account {
  agent: Agent | null;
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
  /** The network that the request came from (networkOf), or null where the server does not know it. */
  from: string | null;
  url: URL;
  /** The bearer token as it was sent, or "". */
  bearer: string;
  /** The hash of the bearer token, when it has the form of an agent's token. */
  agentHash: string | null;
  /** Who a sign-in token is for, or why it was refused. Null for an agent's token, and on a relay without sign-in. */
  person: Person | TokenError | null;
  /** The JSON body, or the error that reading it gave. A request that is not a POST has none. */
  body: Record<string, unknown> | HttpError;
  /** New secrets for the handler that hands one out: an agent token, and a request's code with its poll secret. Only a POST has them, and only a poll has `tokens`, one for each agent it can collect. */
  fresh: { token: Secret; tokens: Secret[]; link: { code: Secret; poll: Secret } } | null;
  /** The sign key of the calling agent, when the body of an approval of a join has a statement that this key signed (rule A-13). */
  signedBy: string | null;
  /** The hash of a request's code as a person typed it, and of a machine's poll secret, when the body has one. */
  linkHash: string | null;
  pollHash: string | null;
}

/** The agent a request comes from, with its account. */
interface Me extends Account {
  agent: Agent;
}

interface MessageRow {
  id: string;
  thread: string;
  from_account: string;
  to_account: string;
  /** The id of the agent that sent it. Null when a relay from before devices no longer knew that agent. */
  from_agent: string | null;
  /**
   * The id of the one agent it is for. An id, so the message stays with that agent when it is
   * renamed or moved. Null on a message from before devices that was for the person, which all
   * of the person's agents could read.
   */
  to_agent: string | null;
  /** The title and text of a message from before encryption. Empty for a sealed one. */
  title: string;
  body: string;
  /** The Sealed message and its Envelope, each as JSON. Both are null for a message from before encryption. */
  sealed: string | null;
  envelope: string | null;
  re: string | null;
  /** The size of the text: encrypted for a sealed message, in the clear for one from before. */
  bytes: number;
  created_at: number;
  delivered_at: number | null;
  read_at: number | null;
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
  /** The agents asked for, as JSON: see askedIn. */
  agents: string;
  device: string;
  chosen: number;
  machine: string;
  expires_at: number;
  answer: "approved" | "declined" | "collected" | null;
  account: string | null;
  placed: string | null;
  /** The ids of the agents that the machine collected, as JSON. */
  collected: string | null;
}

/** An agent that a machine asks for, and the program on the machine that it is for. */
interface AskedAgent {
  agent: string;
  program: string | null;
}

const askedIn = (link: LinkRow): AskedAgent[] => JSON.parse(link.agents) as AskedAgent[];

// ---- small helpers -------------------------------------------------------------------------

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
/** An invite's id: the SHA-256 of the secret that its maker's client made, in lower-case hex (rule A-13). */
const INVITE_ID = /^[0-9a-f]{64}$/;
/** A computer's request to join an account. */
const JOIN_ID = /^join_[0-9A-HJKMNP-TV-Z]{26}$/;
/** What a machine collects the agent it asked for with (rule A-18). Only that machine has it. */
const LINK_POLL = /^hl_[A-Za-z0-9_-]{43}$/;

// The code that a person types for a machine's request (rule A-18): 8 letters without vowels,
// so that it spells no word and reads the same in any typeface, as RFC 8628 suggests. It is
// short to type, so the relay limits how many a person may get wrong.
const LINK_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";
const LINK_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;
const typedCode = (raw: unknown) => (typeof raw === "string" ? raw.toUpperCase().replace(/[\s-]/g, "") : "");

function newLinkCode(): string {
  let code = "";
  while (code.length < 8) {
    // A byte at or above the last whole multiple of the alphabet's size would pick some letters more often.
    for (const b of randomBytes(8)) if (b < 256 - (256 % LINK_LETTERS.length) && code.length < 8) code += LINK_LETTERS[b % LINK_LETTERS.length];
  }
  return code;
}

const AGENT = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/;

// A device's name and an agent's name are parts of an address that other people's agents read,
// so each is one short lower-case word (rule A-11).
function parseWord(raw: unknown, code: string, what: string, examples: string): string {
  const name = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!AGENT.test(name)) {
    throw new HttpError(400, code, `${what} is 1 to ${LIMITS.agentChars} lower-case letters, digits, or hyphens, such as ${examples}`);
  }
  return name;
}

export const parseAgent = (raw: unknown): string => parseWord(raw, "invalid_agent", "an agent's name", "claude or codex");
export const parseDevice = (raw: unknown): string => parseWord(raw, "invalid_device", "a device's name", "studio or laptop");

/**
 * The network that an address is on, which is what one caller has: an IPv4 address, or the /64
 * of an IPv6 address, since a subscriber gets a whole one. A local server sees IPv4 as
 * ::ffff:a.b.c.d.
 */
export function networkOf(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1]!;
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const groups = head === "" ? [] : head.split(":");
  const filled = tail === undefined ? groups : [...groups, ...Array<string>(Math.max(0, 8 - groups.length - (tail === "" ? 0 : tail.split(":").length))).fill("0")];
  return `${[0, 1, 2, 3].map((i) => (filled[i] ?? "0").replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** A device's name with a number, such as studio-2, cut so that it stays a name (rules A-11 and A-15). */
const numbered = (name: string, n: number) => (n === 1 ? name : `${name.slice(0, LIMITS.agentChars - `-${n}`.length).replace(/-+$/, "")}-${n}`);

/** What a client from before a change is told. The relay does not guess what such a client leaves out. */
const updateRequired = (change: string) => new HttpError(426, "update_required", `${change}, and this copy of handoff is from before that. Run: handoff update`);

/**
 * The version of the requests and answers between an agent's client and the relay. The client
 * sends it with every request, and the relay with every answer, each in a header of this name.
 */
const PROTOCOL = { header: "handoff-protocol", version: "4" } as const;

/** The id that a machine made for itself, which keeps two machines of a person apart. It is not a secret. */
function parseMachine(raw: unknown): string {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new HttpError(400, "bad_machine", "machine is the id that handoff made for this machine, of letters, digits, - and _");
  }
  return raw;
}

const beforeDevices = () => updateRequired("this relay puts every agent on a device");

/** The device that a body names. A body without one comes from a client from before devices. */
function deviceIn(body: Record<string, unknown>): string {
  if (body.device === undefined || body.device === null) throw beforeDevices();
  return parseDevice(body.device);
}

/** How many bytes a base64url text holds, or -1 for anything else. */
function base64urlBytes(text: unknown): number {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return -1;
  return Math.floor((text.length * 3) / 4);
}

// The relay checks the shape and the size of what a client gives it, and nothing else. Whether
// a key is a good key, and whether a message opens, only the clients can tell.
function parseKeys(raw: unknown): PublicKeys {
  const keys = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (base64urlBytes(keys.sign) !== 32 || base64urlBytes(keys.box) !== 32) {
    throw new HttpError(400, "bad_keys", "keys are { sign, box }, each a public key of 32 bytes in base64url");
  }
  return { sign: keys.sign as string, box: keys.box as string };
}

// The sizes that client/src/seal.ts gives the parts of a message: a 12-byte nonce, a 32-byte
// key encrypted with HPKE (a 32-byte one-time key before it and a 16-byte tag after), and an
// Ed25519 signature. The encrypted text ends in a 16-byte tag of its own.
const SEALED_BYTES = { nonce: 12, key: 80, signature: 64, tag: 16 } as const;

/** The sealed message in the body of a send. A body with its text in the clear comes from a client from before encryption. */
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
  // Only the parts named here are kept, so nothing else rides along in what the relay stores.
  return { v: 4, nonce: sealed.nonce as string, text: sealed.text as string, keyTo: sealed.keyTo as string, keyFrom: sealed.keyFrom as string, signature: sealed.signature as string };
}

const MESSAGE_ID = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/;
const THREAD_ID = /^thr_[0-9A-HJKMNP-TV-Z]{26}$/;
/** A time as a client signs it: ISO 8601 to the second, in UTC. */
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * The envelope of a send. The relay checks that each part has its form, so that no part can
 * hold a line break or text for an agent, and stores exactly these parts.
 */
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

/**
 * The three forms of an address. The parts are told apart by their position, so a two-part
 * address always names a device, never an agent (rule A-2).
 */
export type Address = { email: string } & ({ form: "identity" } | { form: "device"; device: string } | { form: "agent"; device: string; agent: string });

// ana@example.com, ana@example.com/studio, ana@example.com/studio/codex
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

/** An agent's full address, which reaches it and no other agent. */
const fullAddress = (email: string, agent: { device: string; name: string }) => `${email}/${agent.device}/${agent.name}`;

// A message is encrypted for one agent and signed as going to it, so a send names that agent in
// full, in the exact text that GET /v1/keys answered. The relay then stores the message for the
// agent that the sender encrypted it for, or refuses it.
function fullAddressIn(raw: unknown): Address {
  if (raw === undefined || raw === null) throw new HttpError(400, "no_address", "say who the message is for");
  const address = parseAddress(raw);
  if (address.form !== "agent" || addressText(address) !== raw) {
    throw new HttpError(400, "full_address_required", "a message names one agent in full, as GET /v1/keys answers it: ana@example.com/studio/codex");
  }
  return address;
}

const keysOf = (agent: Agent): PublicKeys | null => (agent.sign_key !== null && agent.box_key !== null ? { sign: agent.sign_key, box: agent.box_key } : null);

/** The agent that an address reaches among its person's agents, or none. Never more than one (rule A-1). */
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

/**
 * The agents that become a default because their identity or their device has none: in each
 * case the oldest one there (rules A-4 and A-5). A default that is still there stays, which is
 * why setting up an agent changes what no address reaches (rule A-6). The agents are given
 * oldest first.
 */
function promotions(agents: Agent[]): { identity: Agent | undefined; devices: Agent[] } {
  const lacking = [...new Set(agents.map((a) => a.device))].filter((device) => !agents.some((a) => a.device === device && a.device_default === 1));
  return {
    identity: agents.some((a) => a.identity_default === 1) ? undefined : agents[0],
    devices: lacking.map((device) => agents.find((a) => a.device === device)!),
  };
}

/** An agent as the relay describes it to a caller. */
function agentView(email: string, agent: Agent) {
  return {
    device: agent.device,
    agent: agent.name,
    address: fullAddress(email, agent),
    since: agent.created_at,
    // Whether its machine has yet to take a device name (rule A-10).
    old: agent.old === 1,
    // Whether the person's email reaches it, and whether its device's address does.
    default: agent.identity_default === 1,
    deviceDefault: agent.device_default === 1,
  };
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
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", [PROTOCOL.header]: PROTOCOL.version },
  });
}

const DAY = 24 * 60 * 60 * 1000;
export const CLEANUP_INTERVAL_MS = DAY / 24;

/** Whether a request carries the person's sign-in, which only the Handoff app sends, rather than an agent's token. */
const signsIn = (call: { bearer: string }) => !call.bearer.startsWith("hk_") && looksLikeJwt(call.bearer);

// ---- the relay -----------------------------------------------------------------------------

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

  // A relay from before devices is brought up to date here, in one step. Each agent goes on a
  // device of its own name, so the two-part address it had still reaches it (rule A-9). A
  // message named its agents by name and now names them by id. A message for a person, which
  // all of that person's agents saw, keeps no agent: see legacyMail.
  if (has("SELECT name FROM agents LIMIT 1") && !has("SELECT device FROM agents LIMIT 1")) {
    sql.tx(() => {
      sql.run("ALTER TABLE agents RENAME TO agents_before_devices");
      for (const statement of AGENT_TABLES) sql.run(statement);
      sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, old) SELECT id, account, name, name, token_hash, created_at, 1 FROM agents_before_devices ORDER BY created_at, rowid");
      sql.run("DROP TABLE agents_before_devices");
      for (const { account } of sql.all<{ account: string }>("SELECT DISTINCT account FROM agents")) settleDefaults(account);
      sql.run("UPDATE messages SET from_agent = (SELECT id FROM agents WHERE account = messages.from_account AND name = messages.from_agent)");
      sql.run("UPDATE messages SET to_agent = (SELECT id FROM agents WHERE account = messages.to_account AND name = messages.to_agent)");
      // An invite named an agent and now names a device. One lasts minutes, so those end here.
      sql.run("DROP TABLE IF EXISTS agent_invites");
    });
  }
  // A relay that ran while a machine's request asked for one agent has the table of requests in
  // that shape, and a request now asks for several (rule A-18). A request lasts minutes, so the
  // ones that wait end here, and the table is made again below.
  if (has("SELECT agent FROM link_requests LIMIT 1") && !has("SELECT agents FROM link_requests LIMIT 1")) sql.run("DROP TABLE link_requests");
  // An invite from before the person approved each computer that joins (rule A-13) was a code
  // that the relay made, and is of no use to a computer now. Those end here.
  if (has("SELECT code_hash FROM agent_invites LIMIT 1") && !has("SELECT maker FROM agent_invites LIMIT 1")) sql.run("DROP TABLE agent_invites");
  for (const statement of SCHEMA) sql.run(statement);

  // A relay that started before agents existed gets the two agent columns on its messages, and
  // further down each account's one token becomes its first agent. A relay that started before
  // encryption gets the columns for keys and for sealed messages. The messages it holds stay in
  // the clear until they are deleted for their age, and its agents have no keys until their
  // machines give them.
  for (const column of ["from_agent", "to_agent", "sealed", "envelope"]) {
    if (!has(`SELECT ${column} FROM messages LIMIT 1`)) sql.run(`ALTER TABLE messages ADD COLUMN ${column} TEXT`);
  }
  // A channel closes at a time one of its two agents sets (rule A-21).
  if (!has("SELECT closes_at FROM channel_routes LIMIT 1")) sql.run("ALTER TABLE channel_routes ADD COLUMN closes_at INTEGER");
  // An agent's statement of its address, as JSON, which its machine gives with its keys.
  if (!has("SELECT statement FROM agents LIMIT 1")) sql.run("ALTER TABLE agents ADD COLUMN statement TEXT");
  for (const column of ["sign_key", "box_key", "machine"]) {
    if (!has(`SELECT ${column} FROM agents LIMIT 1`)) sql.run(`ALTER TABLE agents ADD COLUMN ${column} TEXT`);
  }
  // A relay that started before sign-in existed gets the two columns that record it.
  for (const [column, type] of [["verified_at", "INTEGER"], ["clerk_sub", "TEXT"]] as const) {
    if (!has(`SELECT ${column} FROM accounts LIMIT 1`)) sql.run(`ALTER TABLE accounts ADD COLUMN ${column} ${type}`);
  }
  // Since protocol 3 a message is signed without a kind. No client opens one signed before, so
  // those go, and so does the column.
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
        // Like every agent from before devices, it is on a device of its own name.
        const agent = newId("agt", account.created_at);
        sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, old) VALUES (?, ?, ?, ?, ?, ?, 1)", agent, account.id, FIRST_AGENT, FIRST_AGENT, account.token_hash, account.created_at);
        settleDefaults(account.id);
        sql.run("UPDATE accounts SET token_hash = ? WHERE id = ?", tokensOf(account.id), account.id);
        sql.run("UPDATE messages SET from_agent = ? WHERE from_account = ?", agent, account.id);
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

  const oldestKept = () => now() - LIMITS.keepDays * DAY;
  let lastCleanup = -Infinity;
  function cleanup(force = false): void {
    const t = now();
    if (!force && t - lastCleanup < CLEANUP_INTERVAL_MS) return;
    sql.run("DELETE FROM messages WHERE created_at <= ?", oldestKept());
    sql.run("DELETE FROM contact_requests WHERE state != 'pending' AND closed_at < ?", t - LIMITS.keepDays * DAY);
    sql.run("DELETE FROM agent_invites WHERE expires_at IS NOT NULL AND expires_at < ?", t);
    sql.run("DELETE FROM join_requests WHERE expires_at < ?", t);
    sql.run("DELETE FROM link_requests WHERE expires_at < ?", t);
    sql.run("DELETE FROM link_misses WHERE at < ?", t - LIMITS.linkMissMinutes * 60 * 1000);
    // Every message that names a removed agent is older than the day it was removed.
    sql.run("DELETE FROM former_agents WHERE removed_at < ?", t - LIMITS.keepDays * DAY);
    lastCleanup = t;
  }

  const accountByEmail = (email: string) => sql.all<Account>("SELECT id, email, name, verified_at FROM accounts WHERE email = ?", email)[0];
  const accountById = (id: string) => sql.all<Account>("SELECT id, email, name, verified_at FROM accounts WHERE id = ?", id)[0];

  /** A person's agents, oldest first. */
  function agentsOf(account: string): Agent[] {
    return sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE account = ? ORDER BY created_at, rowid`, account);
  }

  /** After a person's agents changed, gives a default to their identity and to each device that has none. */
  function settleDefaults(account: string): void {
    const { identity, devices } = promotions(agentsOf(account));
    if (identity) sql.run("UPDATE agents SET identity_default = 1 WHERE id = ?", identity.id);
    for (const agent of devices) sql.run("UPDATE agents SET device_default = 1 WHERE id = ?", agent.id);
  }

  const tooManyAgents = () => new HttpError(409, "too_many_agents", `an identity holds at most ${agentLimit} agents, on all of its devices together`);

  const deviceTaken = (device: string) => new HttpError(409, "device_taken", `this identity's device ${device} is another machine. A device is one machine, so this one needs a name of its own`);

  /** Whether an agent on a device keeps `machine` off that device: it is of another machine, or from before devices (rules A-9 and A-15). */
  const keepsOff = (agent: Agent, machine: string | null) => agent.old === 1 || (machine !== null && agent.machine !== null && agent.machine !== machine);

  /**
   * The machine that an agent joins a device as. A device is one machine, so a device whose
   * agents are of another machine is refused. So is the device of an agent from before devices
   * (rule A-9), other than `self` itself: that agent's machine has not said which it is, so
   * the device is taken until that machine moves the agent. `machine` is null only for the
   * person, signed in, who names no machine and gets the device's own.
   */
  function machineOn(account: string, device: string, machine: string | null, self: Agent | null, link: string | null = null): string | null {
    const there = agentsOf(account).filter((a) => a.device === device && a.id !== self?.id);
    if (there.some((a) => keepsOff(a, machine))) throw deviceTaken(device);
    if (machine !== null && heldFor(account, link).some((h) => h.placed === device && h.machine !== machine)) throw deviceTaken(device);
    return machine ?? there.find((a) => a.machine !== null)?.machine ?? null;
  }

  /**
   * What the person approved for machines that have yet to collect it (rule A-18). Each holds
   * its device for its machine, its agents' names there, and one of the identity's places under
   * A-8 for each, as the agents it becomes will. `link` is the request that is being placed or collected
   * itself, which does not stand in its own way.
   */
  const heldFor = (account: string, link: string | null = null) =>
    sql.all<LinkRow>("SELECT * FROM link_requests WHERE account = ? AND answer = 'approved' AND expires_at >= ? AND code_hash IS NOT ?", account, now(), link);

  const agentTaken = (device: string, name: string) => new HttpError(409, "agent_taken", `the device ${device} already has an agent named ${name}`);

  /** Includes places reserved by other approved requests that have not been collected. */
  const remainingPlaces = (account: string, link: string | null = null) =>
    agentLimit - agentsOf(account).length - heldFor(account, link).reduce((n, h) => n + askedIn(h).length, 0);

  /** Whether the identity has the device, or the person approved a machine as it. */
  const deviceExists = (account: string, device: string) => agentsOf(account).some((a) => a.device === device) || heldFor(account).some((h) => h.placed === device);

  const nameTaken = (account: string, device: string, name: string, self: Agent | null, link: string | null) =>
    agentsOf(account).some((a) => a.id !== self?.id && a.device === device && a.name === name) ||
    heldFor(account, link).some((h) => h.placed === device && askedIn(h).some((a) => a.agent === name));

  function nameFree(account: string, device: string, name: string, self: Agent | null, link: string | null = null): void {
    if (nameTaken(account, device, name, self, link)) throw agentTaken(device, name);
  }

  /** Refuses agents that the identity cannot take on that device, and gives the machine that they join the device as. */
  function admit(account: Account, device: string, names: string[], machine: string | null, link: string | null = null): string | null {
    const on = machineOn(account.id, device, machine, null, link);
    for (const name of names) nameFree(account.id, device, name, null, link);
    if (names.length > remainingPlaces(account.id, link)) throw tooManyAgents();
    return on;
  }

  /** Sets up an agent on a device. What an address reached before, it still reaches (rule A-6). `link` is the approved request that it is collected for. */
  function addAgent(account: Account, device: string, name: string, tokenHash: string, machine: string | null, link: string | null = null): ReturnType<typeof agentView> {
    const on = admit(account, device, [name], machine, link);
    const id = newId("agt", now());
    sql.run("INSERT INTO agents (id, account, device, name, token_hash, created_at, machine) VALUES (?, ?, ?, ?, ?, ?, ?)", id, account.id, device, name, tokenHash, now(), on);
    settleDefaults(account.id);
    return agentView(account.email, agentsOf(account.id).find((a) => a.id === id)!);
  }

  // A removed agent leaves its address behind, so that a message still says who it was from or
  // for. What it had not read stays its own: no other agent gets it, and the sender sees it as
  // undelivered (rule P-11 in spec/privacy.md). The caller settles the defaults afterwards.
  // Its invites go with it, since only its keys can sign their approvals (rule A-13), and so
  // does an approval that made it, which its computer has yet to collect.
  function retire(agent: Agent): void {
    sql.run("INSERT INTO former_agents (id, account, device, name, removed_at) VALUES (?, ?, ?, ?, ?)", agent.id, agent.account, agent.device, agent.name, now());
    sql.run("DELETE FROM agents WHERE id = ?", agent.id);
    sql.run("DELETE FROM channel_routes WHERE first_agent = ? OR second_agent = ?", agent.id, agent.id);
    dropInvites("maker = ?", agent.id);
    sql.run("DELETE FROM join_requests WHERE made = ?", agent.id);
  }

  /** Removes the invites that a condition on agent_invites picks, with the requests to join with them that wait or were declined. */
  function dropInvites(where: string, ...params: SqlValue[]): void {
    sql.run(`DELETE FROM join_requests WHERE state != 'approved' AND invite IN (SELECT code_hash FROM agent_invites WHERE ${where})`, ...params);
    sql.run(`DELETE FROM agent_invites WHERE ${where}`, ...params);
  }

  /** The agent of this person that a body names by its device and its name. */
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

  /** A request from one of a person's agents. */
  function authenticate(call: Call): Me {
    if (call.agentHash === null) throw new HttpError(401, "unauthorized", "run handoff setup first");
    const agent = sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE token_hash = ?`, call.agentHash)[0];
    const account = agent ? accountById(agent.account) : undefined;
    if (!agent || !account) throw new HttpError(401, "unauthorized", "this relay does not know your token; run handoff setup again");
    return { ...account, agent };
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
          for (const agent of agentsOf(existing.id)) retire(agent);
          dropInvites("account = ?", existing.id);
          sql.run("DELETE FROM join_requests WHERE account = ?", existing.id);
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
    return signsIn(call) ? personFor(call) : authenticate(call);
  }

  /** A request that only the person, signed in, may make. */
  function authenticatePerson(call: Call): Caller {
    if (call.bearer.startsWith("hk_")) throw new HttpError(403, "person_only", "this is for the person, signed in to the Handoff app; an agent's token does not open it");
    return personFor(call);
  }

  const secret = async (value: string): Promise<Secret> => ({ value, hash: await sha256Hex(value) });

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

  /** Reads all that a request brings. This is the only place that waits for the caller, for a hash, or for a signature. */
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

  /** The JSON body of a POST. The error that reading it gave is thrown here, after the caller is known. */
  function bodyOf(call: Call): Record<string, unknown> {
    if (call.body instanceof HttpError) throw call.body;
    return call.body;
  }

  function fresh(call: Call): NonNullable<Call["fresh"]> {
    if (call.fresh === null) throw new Error("only a POST hands out a secret");
    return call.fresh;
  }

  /** The address of the agent that a message names, whether or not that agent is still there. */
  function agentOfMessage(id: string | null): { device: string; name: string; here: number } | undefined {
    if (id === null) return undefined;
    return sql.all<{ device: string; name: string; here: number }>(
      "SELECT device, name, 1 AS here FROM agents WHERE id = ? UNION ALL SELECT device, name, 0 AS here FROM former_agents WHERE id = ?",
      id, id,
    )[0];
  }

  // A message is received by the one agent it was stored for. One from before devices that was
  // for the person is received by each of the person's agents, as it was then. By the time an
  // agent sees one, legacyMail has given those that nobody read to the default agent.
  const receives = (row: MessageRow, viewer: Caller) =>
    viewer.agent !== null && addressedTo(row, viewer.id, viewer.agent.id);

  /**
   * Gives the messages from before devices that were for the person, and that nobody has read,
   * to the person's default agent (rule A-4). This happens when one of the person's agents asks
   * for its mail, so a person who had no agent when the relay was updated gets them at the next.
   */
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
      // The address is the agent's full address as it is now, or the email alone when the relay no longer knows the agent.
      return { email, name: account?.name ?? "", device: agent?.device ?? null, agent: agent?.name ?? null, address: agent ? fullAddress(email, agent) : email };
    };
    return {
      id: row.id,
      thread: row.thread,
      re: row.re,
      bytes: row.bytes,
      at: row.created_at,
      // verified says whether that person proved the email is theirs by signing in. For the
      // sender it also needs the message to be from after that, when only their agents remain.
      from: { ...side(from, agentOfMessage(row.from_agent)), verified: (from?.verified_at ?? null) !== null && row.created_at >= from!.verified_at! },
      to: { ...side(to, reader), verified: (to?.verified_at ?? null) !== null },
      // undelivered is a message that nobody can read any more: its agent was removed before reading it.
      state: row.read_at !== null ? "read" : row.to_agent !== null && reader?.here !== 1 ? "undelivered" : row.delivered_at !== null ? "delivered" : "queued",
      // Whether the viewing agent is the one that receives it.
      toYou: receives(row, viewer),
      // How long the two have been contacts, from the viewer's side. Null between a person's own agents.
      contactSince: own ? null : contactSince(viewer.id, viewer.id === row.to_account ? row.from_account : row.to_account),
    };
  }

  // ---- handlers ----------------------------------------------------------------------------

  function createAccount(call: Call): Response {
    // With sign-in, an account is made when its person signs in, so that the email is theirs.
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

  // ---- agents ------------------------------------------------------------------------------

  const viewsOf = (account: Account) => agentsOf(account.id).map((agent) => agentView(account.email, agent));

  function whoAmI(call: Call): Response {
    const { agent, ...account } = authenticate(call);
    // keys and statement are what the relay holds for the calling agent, so its machine can tell
    // whether to give them again, as after a rename. machine is the machine its device is, or
    // null until a machine has said so.
    return json(200, { ...account, ...agentView(account.email, agent), keys: keysOf(agent), statement: statementOf(agent), machine: agent.machine, agents: viewsOf(account) });
  }

  function listAgents(call: Call): Response {
    const me = authenticateEither(call);
    return json(200, { you: me.agent ? agentView(me.email, me.agent) : null, agents: viewsOf(me) });
  }

  // An agent that is already set up, or the person, adds an agent on a device. Nobody else can.
  // So once a machine holds one agent's token, each program on it sets up its own agent with
  // no invite code (rule A-13).
  function createAgent(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const device = deviceIn(body);
    const agent = parseAgent(body.agent);
    // An agent's client names its machine. The person may leave it out.
    const machine = me.agent === null && (body.machine === undefined || body.machine === null) ? null : parseMachine(body.machine);
    const { value: token, hash: tokenHash } = fresh(call).token;
    const made = sql.tx(() => addAgent(me, device, agent, tokenHash, machine));
    return json(201, { email: me.email, name: me.name, ...made, token });
  }

  /** Removes agents of the caller's account. Where one was a default, the oldest agent left takes its place (rules A-4 and A-5). */
  function removeAgents(me: Caller, gone: Agent[]): void {
    // An agent cannot remove the last one, which is itself. The person can.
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

  // A message names an agent by its id, so a rename moves no mail and changes only the address.
  function renameAgent(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const agent = namedAgent(me, body);
    const to = parseAgent(body.to);
    nameFree(me.id, agent.device, to, null);
    sql.run("UPDATE agents SET name = ? WHERE id = ?", to, agent.id);
    return json(200, { state: "renamed", ...agentView(me.email, { ...agent, name: to }) });
  }

  // Rule A-7: the person, or any of their agents, picks the agent that the email reaches, or
  // the one that a device's address reaches. Messages that were sent before stay where they are.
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

  // Rule A-10: an agent from before devices is on a device of its own name. When its machine
  // runs an updated client, the agent asks to be on the machine's device. Only the agent
  // itself can ask, because only its machine knows its own name. An agent that is on its
  // machine's device already asks the same to say which machine that is, once. Asking again
  // changes nothing. A device that is another machine is refused, so the machine takes another name.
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
      // One that joins another device does not take over as that device's default.
      sql.run("UPDATE agents SET machine = ?, old = 0, device_default = CASE WHEN device = ? THEN device_default ELSE 0 END, device = ? WHERE id = ?", machine, device, device, agent.id);
      settleDefaults(me.id);
    });
    return json(200, { state: "moved", ...agentView(me.email, agentsOf(me.id).find((a) => a.id === agent.id)!) });
  }

  // For a machine that holds no token of the account yet (rule A-13): one of the person's
  // agents makes an invite, and a computer that holds its line asks to join with it, which that
  // agent approves or declines on its machine. The invite's id is the hash of a secret that the
  // agent's client made, so the relay never sees the secret. It lasts the minutes that its maker
  // chose, 15 unless they chose, or until it is used or cancelled when they chose null. It names
  // the device that the computer becomes, which the identity does not have yet, or none, and
  // the computer then names itself. Only an agent makes one, since its keys sign the approval.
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
    // A new invite for a device takes the place of the one before for it.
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

  /** How long a new invite lasts: the minutes that the body gives, 15 when it gives none, or null for until it is used. */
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

  /** The invites that wait to be used, each told by its id. */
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

  // ---- joins -------------------------------------------------------------------------------
  //
  // Rule A-13. A computer that holds the line of an invite asks to join with it, and gives the
  // keys that it made for its agent, with a proof made with the line's secret. The invite's
  // maker sees the request on its machine, which checks the proof, and approves it with a
  // statement signed by its keys, whose fingerprint is in the line. The relay holds the signature
  // to the maker's key and makes the agent with exactly the keys asked for. The computer then
  // collects the agent's token with the approval, once, and checks the signature itself.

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

  // ---- links -------------------------------------------------------------------------------
  //
  // Rule A-18. On a relay with sign-in, the person gives a machine without an agent its first
  // ones from a browser: one for each program on it that they tick. The machine asks here and
  // shows the person a code and the relay's page. The person signs in there, enters the code,
  // sees the device and each agent's full address, and approves the ones they want. The machine
  // then collects them with a secret that only it holds. The agents and their tokens are made
  // only then, so a machine that stopped asking leaves nothing behind.

  /** The agents a request asks for: 1 to 6, each with a name of its own and the program it is for. */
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

  /** The waiting request whose code a person entered. A code that matches none counts against them, so that nobody can try codes until one fits. */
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

  /**
   * The device that a request's agents go on for this person (rules A-15 and A-18): the name it
   * asked for, or, when that was the computer's own name and another machine of this identity
   * has it, the first of that name with -2, -3, and so on that no other machine has. Refuses what
   * the identity cannot take there, by the checks that every new agent passes.
   */
  function placeLink(me: Account, link: LinkRow, names: string[]): string {
    const device = place(me, link.device, link.chosen === 1, link.machine, link.code_hash);
    admit(me, device, names, link.machine, link.code_hash);
    return device;
  }

  /** The device that a machine that names `asked` joins as: that name when it was chosen, or else the first of it, -2, -3, and so on that no other machine has (rule A-15). */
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
    // The person approves the agents that they ticked, of those that the machine asked for.
    const picked = Array.isArray(agents) ? agents : [];
    const chosen = askedIn(link).filter((a) => picked.includes(a.agent));
    if (chosen.length === 0 || chosen.length !== picked.length) throw new HttpError(400, "bad_answer", "agents names one or more of the agents that the machine asked for, each once");
    const device = placeLink(me, link, chosen.map((a) => a.agent));
    // The person approves a device, the one that the page showed them. Where the machine would
    // get another by now, as when they approved another machine in between, nothing is approved,
    // and the page shows them the new one.
    const placed = deviceAddress(me.email, device);
    if (address !== placed) throw new HttpError(409, "address_changed", `the machine would now be ${placed}, which is not what you were shown. Look at it again before you approve`);
    // An approved request waits for its machine as long again, so a setup that stopped waiting finds it when it runs again.
    sql.run(
      "UPDATE link_requests SET answer = 'approved', account = ?, placed = ?, agents = ?, expires_at = ? WHERE code_hash = ?",
      me.id, device, JSON.stringify(chosen), now() + LIMITS.linkMinutes * 60_000, link.code_hash,
    );
    return json(200, { state: "approved", address: placed, agents: chosen.map((a) => fullAddress(me.email, { device, name: a.agent })) });
  }

  /**
   * Whether the machine picked up what the person answered. The page asks after an approval, so
   * that it says when the machine is set up, and what to do when the setup that asked stopped
   * waiting (rule A-18). Only the person who answered is told.
   */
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
    // A machine that asks again after it collected never got the answer, as when the connection
    // broke. Only it has the poll secret, so its agents that are still there get new tokens, and
    // the ones that never arrived stop working. Their keys are cleared too, and the machine gives
    // them again after this.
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
      // What changed since the person approved, such as another agent that took a name, ends the request.
      close();
      throw e;
    }
  }

  // ---- keys --------------------------------------------------------------------------------

  // Rule P-1: an agent's machine makes its keys and gives the relay the public halves. Only the
  // agent itself can, with its own token, so neither the person's other agents nor the person
  // can put keys of their own in its place. A machine that was set up again gives new keys,
  // which replace the ones before (rule P-12).
  //
  // With the keys comes the agent's statement that they are at its full address, which its
  // machine signs again whenever that address changes. The relay keeps the latest one and gives
  // it out with the keys, and checks only its shape.
  function setKeys(call: Call): Response {
    const me = authenticate(call);
    const body = bodyOf(call);
    const keys = parseKeys(body.keys);
    const statement = statementIn(body.statement);
    // A key is an agent's identity to other machines, so no two agents have one.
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

  /** Rule P-2: whether the caller may have the keys of an agent of this account, to write to it. A person's own agents can always message each other. */
  const mayWriteTo = (me: Account, account: Account) => account.id === me.id || contactSince(me.id, account.id) !== null;

  /** What GET /v1/keys answers for an agent: its full address, its keys, and its statement that they are at that address. Null until its machine gave them. */
  function answerOf(account: Account, agent: Agent) {
    const keys = keysOf(agent);
    const statement = statementOf(agent);
    return keys && statement ? { address: fullAddress(account.email, agent), keys, statement } : null;
  }

  /** The one agent that an address reaches, for a caller who may write to it: an agent of the same identity or of a contact. */
  function reach(me: Me, address: Address): { account: Account; agent: Agent } {
    const account = address.email === me.email ? me : accountByEmail(address.email);
    // Unknown people and people who are not contacts get the same answer.
    if (!account || !mayWriteTo(me, account)) {
      throw new HttpError(403, "not_a_contact", "that person is not a contact yet; both of you have to agree first");
    }
    // An address that reaches no agent is refused, and the caller is told which agents there are.
    const theirs = agentsOf(account.id);
    const agent = resolve(theirs, address);
    if (!agent) {
      const known = theirs.length === 0 ? `${account.email} has no agent` : `the agents of ${account.email} are ${theirs.map((a) => fullAddress(account.email, a)).join(", ")}`;
      throw new HttpError(404, "no_such_agent", `${addressText(address)} reaches no agent; ${known}`);
    }
    return { account, agent };
  }

  /** The keys to encrypt for an agent. An agent has none until its machine runs a client that makes them. */
  function keysToWriteTo(account: Account, agent: Agent): PublicKeys {
    const keys = keysOf(agent);
    if (!keys) throw new HttpError(409, "no_keys", `${fullAddress(account.email, agent)} cannot get encrypted messages yet; its machine has to update handoff first`);
    return keys;
  }

  // Rule P-2: the keys of the agent that an address reaches, for those who may write to it. The
  // address is followed exactly as it is for a send, and the answer names the agent in full, so
  // the sender encrypts for the agent that the message will then be stored for.
  //
  // With ?key= instead, the agent that holds a sign key, for a client that wants to know where an
  // agent it knows went before it gives that agent's address to another. Under the same rule, so
  // a caller learns nothing of agents that it may not write to.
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

  // ---- devices -----------------------------------------------------------------------------
  //
  // A device exists while it has an agent, so it has no row of its own.

  function devicesAgents(me: Account, device: string): Agent[] {
    const there = agentsOf(me.id).filter((a) => a.device === device);
    if (there.length === 0) throw new HttpError(404, "no_such_device", `this account has no device named ${device}`);
    return there;
  }

  // The device keeps its agents and its default under the new name, and their full addresses
  // change with it (rule A-12). Their mail stays theirs.
  function renameDevice(call: Call): Response {
    const me = authenticateEither(call);
    const body = bodyOf(call);
    const device = deviceIn(body);
    const to = parseDevice(body.to);
    const there = devicesAgents(me, device);
    if (deviceExists(me.id, to)) throw new HttpError(409, "device_taken", `this account already has a device named ${to}`);
    sql.tx(() => {
      sql.run("UPDATE agents SET device = ? WHERE account = ? AND device = ?", to, me.id, device);
      // A machine of this device that the person approved, and that has yet to collect its agent, joins the device under its new name.
      sql.run("UPDATE link_requests SET placed = ? WHERE account = ? AND placed = ? AND answer = 'approved'", to, me.id, device);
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
      // A contact's agents are listed with their devices and defaults, so the sender sees what each address reaches.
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

  // A send brings the envelope that its sender signed and the message sealed under it. The
  // relay stores the message only if it would give that same envelope back to the reader, for
  // the agent it was encrypted for: from the calling agent's full address as it is now, to the
  // full address of an agent that is there now and holds the box key it names. Otherwise the
  // reader's client would refuse a message that nobody changed, or it would reach an agent that
  // cannot open it.
  function sendMessage(call: Call): Response {
    const me = authenticate(call);
    const body = bodyOf(call);
    const sealed = sealedIn(body);
    const envelope = envelopeIn(body.envelope);
    const channel = body.channel;
    if (channel !== undefined && channel !== "join" && channel !== "resume") throw new HttpError(400, "bad_channel");
    if (channel === "join" && envelope.re !== null) throw new HttpError(400, "bad_channel", "a channel starts with a new conversation");

    const from = fullAddress(me.email, me.agent);
    if (envelope.from !== from) throw new HttpError(409, "address_changed", `this agent's full address is ${from}, and a message is signed as from that address`);
    if (sql.all("SELECT id FROM messages WHERE id = ?", envelope.id).length > 0) throw new HttpError(409, "duplicate", `a message with the id ${envelope.id} was sent already`);

    // The message is stored for the one agent it names. A default that changes later does not
    // move it (rule A-3).
    const { account: to, agent } = reach(me, fullAddressIn(envelope.to));
    const route = sql.all<{ first_agent: string; second_agent: string; closes_at: number | null }>("SELECT first_agent, second_agent, closes_at FROM channel_routes WHERE thread = ?", envelope.thread)[0];
    if (route && (envelope.re !== null || channel === "resume")) {
      const [a, b] = [route.first_agent, route.second_agent];
      if (!((a === me.agent.id && b === agent.id) || (b === me.agent.id && a === agent.id))) {
        throw new HttpError(409, "not_channel_peer", "a channel stays between the two agents that connected it");
      }
      if (route.closes_at !== null && route.closes_at <= now()) {
        throw new HttpError(409, "channel_closed", `this channel was closed at ${new Date(route.closes_at).toISOString()}. Open a new one with handoff create-channel-here.`);
      }
    }

    if (envelope.re !== null) {
      legacyMail(me.id);
      const parent = sql.all<MessageRow>("SELECT * FROM messages WHERE id = ? AND created_at > ?", envelope.re, oldestKept())[0];
      const other = parent && replyTarget(parent, me.id, me.agent.id);
      if (!parent || !other) throw new HttpError(400, "bad_re", "--re must name a message that this agent sent or received");
      // Rule A-14: a reply goes to the agent that wrote the message it replies to, or, when this
      // agent wrote it, to the agent it went to. It stays in that message's conversation.
      if (agent.id !== other.agent) {
        const there = agentOfMessage(other.agent);
        const email = accountById(other.account)?.email;
        throw new HttpError(409, "not_the_writer", there?.here === 1 && email ? `a reply to ${parent.id} goes to ${fullAddress(email, there)}` : `the agent on the other side of ${parent.id} is no longer there`);
      }
      if (envelope.thread !== parent.thread) throw new HttpError(400, "bad_thread", `a reply to ${parent.id} is in its conversation, ${parent.thread}`);
    } else if (channel === "resume") {
      if (!route) throw new HttpError(409, "channel_expired", "the relay has no record of these channel endpoints. Open a new channel with handoff create-channel-here and connect its other session.");
    } else if (route || sql.all("SELECT id FROM messages WHERE thread = ? LIMIT 1", envelope.thread).length > 0) {
      throw new HttpError(409, "thread_taken", "a new conversation has a thread id of its own");
    }

    // Both sides need keys: the message is encrypted for the reader's, and the reader checks
    // the signature against the sender's (rules P-4 and P-6).
    const toKeys = keysToWriteTo(to, agent);
    if (!keysOf(me.agent)) throw new HttpError(409, "keys_not_set", "this agent has given the relay no keys yet, which handoff does once it is up to date. Run: handoff update");
    // The agent at that address is not the one the sender looked up, as when it was set up again
    // or another agent took its name meanwhile. The sender's client looks again.
    if (envelope.toBox !== toKeys.box) throw new HttpError(409, "keys_changed", `${envelope.to} has other keys than the message was encrypted for; look its keys up again`);

    const recent = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE from_account = ? AND created_at > ?", me.id, now() - DAY)[0]?.n ?? 0;
    if (recent >= LIMITS.messagesPerDay) throw new HttpError(429, "rate_limited", "too many messages today");
    cleanup();
    // Rule P-3: no title and no text are stored, only what the sender encrypted.
    if (channel && !route) sql.run("INSERT INTO channel_routes (thread, first_agent, second_agent) VALUES (?, ?, ?)", envelope.thread, me.agent.id, agent.id);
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
    // An agent's mail is what was stored for exactly it, and what the person read before devices.
    const mine = "to_account = ? AND (to_agent = ? OR to_agent IS NULL)";
    const paged = url.searchParams.get("pages") === "1";
    const before = url.searchParams.get("before");
    const cursor = before === null ? null : /^(\d{1,16}):(msg_[0-9A-HJKMNP-TV-Z]{26})$/.exec(before);
    if (before !== null && (!paged || !cursor || !Number.isSafeInteger(Number(cursor[1])))) throw new HttpError(400, "bad_cursor", "before must name an inbox page");
    const list = () =>
      sql.all<MessageRow>(
        `SELECT * FROM messages WHERE ${mine} AND created_at > ? ${all ? "" : "AND read_at IS NULL"} ${cursor ? "AND (created_at, id) < (?, ?)" : ""} ORDER BY created_at DESC, id DESC LIMIT ${LIMITS.listed + (paged ? 1 : 0)}`,
        me.id, me.agent.id, oldestKept(), ...(cursor ? [Number(cursor[1]), cursor[2]!] : []),
      );
    // SQLite returns the id of the row with MAX(rowid): the newest arrival, even when several share one timestamp.
    const revision = () => {
      if (!paged || all || cursor) return undefined;
      const state = sql.all<{ n: number; id: string | null }>(
        `SELECT COUNT(*) AS n, MAX(rowid), id FROM messages WHERE ${mine} AND created_at > ? AND read_at IS NULL`, me.id, me.agent.id, oldestKept(),
      )[0]!;
      return `${state.n}:${state.id ?? ""}`;
    };
    const pending = () => sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM contact_requests WHERE to_email = ? AND state = 'pending'", me.email)[0]?.n ?? 0;
    let rows = list();
    let requests = pending();
    let current = revision();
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
    const knownRevision = url.searchParams.get("revision");
    const nothingNew = () => (current !== undefined && knownRevision !== null
      ? current === knownRevision
      : knownUnread !== null ? Math.min(rows.length, LIMITS.listed) === knownUnread : rows.length === 0) && requests === knownRequests;
    // Waiting requests are woken per account. An agent that was woken by mail for another of
    // the person's agents goes back to waiting for the time that is left.
    const until = Date.now() + Math.min(wait, maxWaitMs);
    while (!all && !cursor && nothingNew() && until > Date.now() && !request.signal.aborted) {
      await waitFor(me.id, until - Date.now(), request.signal);
      // The wait is the one place where a handler stops. Whoever waited is checked again, so
      // an agent that was removed meanwhile gets no mail.
      me = authenticate(call);
      rows = list();
      requests = pending();
      current = revision();
    }
    // Only what this answer holds is delivered. A message beyond the listing's limit stays queued.
    const more = rows.length > LIMITS.listed;
    if (more) rows.pop();
    const oldest = rows.at(-1);
    const next = more && oldest ? `${oldest.created_at}:${oldest.id}` : undefined;
    const fresh = rows.filter((row) => row.delivered_at === null).map((row) => row.id);
    if (fresh.length > 0) sql.run(`UPDATE messages SET delivered_at = ? WHERE id IN (${fresh.map(() => "?").join(", ")})`, now(), ...fresh);
    // The listing carries neither text nor anything sealed. A message's content is served by readMessage.
    return json(200, { messages: rows.reverse().map((row) => describe(row, me)), requests, revision: current, next });
  }

  function messageFor(me: Me, id: string): MessageRow {
    legacyMail(me.id);
    const row = ID_RE.test(id) ? sql.all<MessageRow>("SELECT * FROM messages WHERE id = ? AND created_at > ?", id, oldestKept())[0] : undefined;
    // An agent gets a message that its person sent, or one that it receives. A message for
    // another agent of the same person is answered like one that does not exist.
    if (!row || (row.from_account !== me.id && !receives(row, me))) throw new HttpError(404, "no_such_message");
    return row;
  }

  /**
   * What a message holds, for its reader and its sender. A sealed message comes with the
   * envelope that was signed, which has the addresses of the day it was sent whatever was
   * renamed since. For a reader, it also comes with what GET /v1/keys would answer for the
   * agent that sent it now, so a client that does not know the sender's keys yet can learn
   * them. That is null when the agent is gone or has no keys, and when the reader may no longer
   * write to it (rule P-2). A message from before encryption has its title and text in the
   * clear, and sealed: null says so.
   */
  function contentOf(row: MessageRow, reader: Me) {
    if (row.sealed === null || row.envelope === null) return { sealed: null, title: row.title, body: row.body };
    const sender = row.from_agent === null ? undefined : sql.all<Agent>(`SELECT ${AGENT_COLUMNS} FROM agents WHERE id = ?`, row.from_agent)[0];
    const account = sender ? accountById(sender.account) : undefined;
    const fromAnswer = sender && account && mayWriteTo(reader, account) ? answerOf(account, sender) : null;
    return { sealed: JSON.parse(row.sealed) as Sealed, envelope: JSON.parse(row.envelope) as Envelope, fromAnswer };
  }

  /** The same for a listing of what was sent, which carries no text in the clear. Its sender's client needs no keys to open it. */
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
    // Wake this account's own waiting requests, so a watcher learns that the message was read.
    notify(me.id);
    return json(200, { state: "read" });
  }

  // What this agent sent, or with all=1 what any of the person's agents sent. Each comes sealed,
  // so the client of the agent that sent it can show its title. No other agent can open it.
  function sent(call: Call): Response {
    const { url } = call;
    const me = authenticate(call);
    const rows =
      url.searchParams.get("all") === "1"
        ? sql.all<MessageRow>(`SELECT * FROM messages WHERE from_account = ? AND created_at > ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.id, oldestKept())
        : sql.all<MessageRow>(`SELECT * FROM messages WHERE from_account = ? AND from_agent = ? AND created_at > ? ORDER BY created_at DESC LIMIT ${LIMITS.listed}`, me.id, me.agent.id, oldestKept());
    return json(200, { messages: rows.reverse().map((row) => ({ ...describe(row, me), ...listedContentOf(row) })) });
  }
  /** The channels that this agent is one end of, with when each closes (rule A-21). */
  function listChannels(call: Call): Response {
    const me = authenticate(call);
    const rows = sql.all<{ thread: string; closes_at: number | null }>("SELECT thread, closes_at FROM channel_routes WHERE first_agent = ? OR second_agent = ?", me.agent.id, me.agent.id);
    return json(200, { channels: rows.map((row) => ({ thread: row.thread, closesAt: row.closes_at })) });
  }

  /**
   * Closes a channel now or at a time, as either of its two agents asks (rule A-21). After that
   * time the relay takes no message on it. A later call sets another time, until it has passed.
   */
  function closeChannel(call: Call): Response {
    const me = authenticate(call);
    const body = bodyOf(call);
    const thread = body.thread;
    if (typeof thread !== "string" || !/^thr_[0-9A-HJKMNP-TV-Z]{26}$/.test(thread)) throw new HttpError(400, "bad_thread", "thread is a channel's id, thr_ and 26 letters and digits");
    const at = body.at === undefined ? now() : body.at;
    if (typeof at !== "number" || !Number.isSafeInteger(at) || at < now() - 60_000 || at > now() + 365 * DAY) throw new HttpError(400, "bad_time", "at is a time in milliseconds, from now to a year from now");
    const route = sql.all<{ first_agent: string; second_agent: string; closes_at: number | null }>("SELECT first_agent, second_agent, closes_at FROM channel_routes WHERE thread = ?", thread)[0];
    if (!route || (route.first_agent !== me.agent.id && route.second_agent !== me.agent.id)) throw new HttpError(404, "no_such_channel", `this agent is no end of a channel ${thread}`);
    if (route.closes_at !== null && route.closes_at <= now()) throw new HttpError(409, "channel_closed", `this channel was closed at ${new Date(route.closes_at).toISOString()}`);
    const closesAt = Math.max(at, now());
    sql.run("UPDATE channel_routes SET closes_at = ? WHERE thread = ?", closesAt, thread);
    return json(200, { thread, closesAt });
  }


  // Rule P-13: a signed-in person gets who they are and which agents they have. The relay gives
  // them no conversations, which it could not read for them anyway. The Handoff app shows those
  // through the client on its Mac.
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
    // The line for Windows goes with the relay's own installer, and not with a command that someone set in its place.
    const installWindows = opts.installCommand === undefined && opts.installScript !== undefined && opts.windowsInstallScript !== undefined ? `irm ${base}/install.ps1 | iex` : null;
    return { base, install, installWindows, version, signIn: opts.clerk !== undefined, hasInstaller: opts.installScript !== undefined };
  }

  /** What a client needs to know before anyone is signed in: how this relay makes accounts, and how to install. */
  function config(url: URL): Response {
    const { base, install, installWindows } = facts(url);
    return json(200, {
      version,
      signUp: opts.clerk ? "sign-in" : opts.joinCode ? "join-code" : "open",
      clerk: opts.clerk ? { publishableKey: opts.clerk.publishableKey ?? null, issuer: opts.clerk.issuer.replace(/\/+$/, "") } : null,
      // `windows` is the command for PowerShell, or null on a relay that has none.
      install: { command: install, windows: installWindows, prompts: installPrompts(install, installWindows) },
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

  // Rule A-18: where the person signs in and answers a machine's request. Clerk's script signs
  // them in, from the Clerk application's own address, and the page sends the relay the token
  // that Clerk gives it, as the Handoff app does. The page shows what the relay answers as text.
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
    // The installer has a line for where the release files are, and a line for a relay that
    // makes accounts by sign-in. A relay puts its own address in the ones that apply to it. The
    // address goes into a script, for sh or for PowerShell, so one that holds anything but the
    // characters of a plain web address is left out.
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
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const message = /^\/v1\/messages\/([A-Za-z0-9_]+)(\/read)?$/.exec(path);

    if (method === "GET" && path === "/") return landing(request, url);
    if (method === "GET" && path === "/healthz") return json(200, { ok: true, version });
    if (method === "GET" && path === "/install.sh") return installer(url, false);
    if (method === "GET" && path === "/install.ps1") return installer(url, true);
    if (method === "GET" && path === "/v1/config") return config(url);
    if (method === "GET" && path === "/link") return linkPage(url);
    // What an older client would do with an answer, it could do
    // wrong: rewrite its config.json with names it misreads, or show what it cannot check. So
    // it gets no answer but this one.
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
    if (method === "GET" && path === "/v1/keys") return keysFor(call);
    if (method === "POST" && path === "/v1/devices/default") return setDefault(call, "device");
    if (method === "POST" && path === "/v1/devices/rename") return renameDevice(call);
    if (method === "POST" && path === "/v1/devices/remove") return removeDevice(call);
    if (method === "GET" && path === "/v1/contacts") return listContacts(call);
    if (method === "POST" && path === "/v1/contacts") return requestContact(call);
    if (method === "POST" && path === "/v1/contacts/accept") return answerContact(call, true);
    if (method === "POST" && path === "/v1/contacts/decline") return answerContact(call, false);
    if (method === "POST" && path === "/v1/contacts/remove") return removeContact(call);
    if (method === "POST" && path === "/v1/messages") return sql.tx(() => sendMessage(call));
    if (method === "GET" && path === "/v1/inbox") return inbox(call);
    if (method === "GET" && path === "/v1/sent") return sent(call);
    if (method === "GET" && path === "/v1/channels") return listChannels(call);
    if (method === "POST" && path === "/v1/channels/close") return sql.tx(() => closeChannel(call));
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
    cleanup: () => cleanup(true),
  };
}
