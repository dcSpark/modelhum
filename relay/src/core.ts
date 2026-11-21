// What the edge, the directory and the mailboxes share: the shapes that pass between them, the
// limits, the parsing of a request, and the views of an identity copy.

import { looksLikeJwt, type ClerkOptions } from "./clerk.ts";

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
  /** Goes on with work after a request was answered: ctx.waitUntil on Cloudflare. By default nothing waits for the work. */
  later?: (work: Promise<unknown>) => void;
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

/**
 * A reader's mailbox's word to the sender's about a message: that it was delivered, and read when
 * read is set, or that its agent was removed before it read it, so that it reaches nobody (rule P-11).
 */
export type Receipt = { id: string; reader: AccountId } & ({ delivered: number; read: number | null } | { undelivered: true });

/** One end's mailbox tells the other end's what became of a channel: that it closes at a time, or that it is gone with an agent that its account removed (rule A-21). */
export type ChannelChange = { thread: string; by: AccountId } & ({ closesAt: number } | { gone: true });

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
  /**
   * From the sender's mailbox, when it refuses a send for its keys or its limit for the day: the
   * refusal of the thread or of the address that this mailbox gives first, as the relay always
   * did, or null. It stores nothing.
   */
  wouldRefuse(delivery: Delivery): Promise<Refusal | null>;
  receipts(batch: Receipt[]): Promise<void>;
  channel(change: ChannelChange): Promise<void>;
  /** An agent's own request, which the edge's routing rule sends here, by the hash of its token. */
  handle(request: Request, tokenHash: string): Promise<Response>;
  send(tokenHash: string, outgoing: Outgoing): Promise<Reply>;
  /** Removes the messages that are kept no longer, and tries again the calls that its outbox holds. */
  cleanup(): Promise<void>;
}

export interface Mailboxes {
  of(account: AccountId): Mailbox;
}

/** An agent's open WebSocket to its mailbox (rule S-12), as the host holds it. */
export interface Watcher {
  /** The hash of the token that opened it. The mailbox checks it again at each change. */
  readonly tokenHash: string;
  /** The last state sent. The host keeps it with the socket, also while its object sleeps. */
  sent: string | null;
  send(text: string): void;
  close(code: number, reason: string): void;
}

/** The sockets that a host holds for its mailboxes. */
export interface Watchers {
  /** Takes an agent's socket request, which its mailbox checked. The response is the host's answer to the request. */
  open(owner: AccountId, agent: string, tokenHash: string): { response: Response; watcher: Watcher };
  of(owner: AccountId): Iterable<Watcher>;
}

/** The close code of a socket whose caller the relay refuses: a token that it does not know, a removed agent, or a request without the protocol header. */
export const SOCKET_REFUSED = 4001;

export const SOCKET_PATH = "/v1/inbox/socket";

export const notAWebSocket = () => new HttpError(400, "websocket_required", `${SOCKET_PATH} is a WebSocket`);

/** How a host closes a socket request that the relay answered with a refusal. */
export async function socketRefusal(response: Response): Promise<{ code: number; reason: string }> {
  const body = (await response.json().catch(() => ({}))) as { error?: unknown };
  return { code: response.status >= 500 ? 1011 : SOCKET_REFUSED, reason: typeof body.error === "string" ? body.error : String(response.status) };
}

/** Who exists. One for the whole relay. */
export interface Directory {
  /** Which account a token belongs to. It chooses a mailbox and checks nothing (rule S-5). */
  whose(tokenHash: string): Promise<AccountId | null>;
  /** Every request but an agent's to its own mailbox. */
  handle(request: Request, from?: string): Promise<Response>;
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

// The calls from one part to another that must not be lost (rule S-6). owner is the part that
// makes the call, DIRECTORY or a mailbox's account, and target the account whose mailbox it calls.
export const OUTBOX_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, target TEXT NOT NULL, call TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS outbox_queues ON outbox (owner, target, seq)`,
];

export const DIRECTORY = "directory";

/** Whether a query runs on this database, as a way to see which tables and columns an older relay left. */
export function runs(sql: Sql, query: string): boolean {
  try {
    sql.all(query);
    return true;
  } catch {
    return false;
  }
}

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

export interface Agent {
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

/** A call that waits in the outbox. identity names the version from which the directory sends the account's copy. */
export type OutboxCall = { identity: number } | { deliver: Delivery } | { receipts: Receipt[] } | { channel: ChannelChange };

export interface OutboxEntry {
  seq: number;
  target: AccountId;
  call: OutboxCall;
}

/** What a part does with the calls in its outbox: makes one, and settles its answer in the transaction that removes the call. */
export interface Carrier<A> {
  /** A throw means that the target could not be reached. */
  carry(owner: string, entry: OutboxEntry): Promise<A>;
  settle(owner: string, entry: OutboxEntry, answer: A): void;
}

/**
 * The outbox (rule S-6). A part writes a call in the transaction of its own change. The calls from
 * one owner to one target are carried in the order they were written, and one at a time: a call
 * waits until each earlier one to that target has returned, and a call that one attempt holds is
 * not tried by another. A call that cannot be made stops the calls after it to that target until
 * the next attempt, which cleanup makes at the latest.
 */
export function outboxOn<A>(sql: Sql, carrier: Carrier<A>) {
  const running = new Map<string, Promise<void>>();
  const awaited = new Map<number, { answer: A } | null>();

  async function drain(owner: string, target: AccountId): Promise<void> {
    for (;;) {
      const row = sql.all<{ seq: number; call: string }>("SELECT seq, call FROM outbox WHERE owner = ? AND target = ? ORDER BY seq LIMIT 1", owner, target)[0];
      if (!row) return;
      const entry: OutboxEntry = { seq: row.seq, target, call: JSON.parse(row.call) as OutboxCall };
      let answer: A;
      try {
        answer = await carrier.carry(owner, entry);
      } catch (e) {
        console.error(`relay: a call to the mailbox of ${target} failed, and it waits for cleanup with the calls after it:`, e instanceof Error ? e.message : e);
        return;
      }
      sql.tx(() => {
        carrier.settle(owner, entry, answer);
        sql.run("DELETE FROM outbox WHERE owner = ? AND seq = ?", owner, entry.seq);
      });
      if (awaited.has(entry.seq)) awaited.set(entry.seq, { answer });
    }
  }

  /** Carries what waits from owner to target, after the attempt that holds those calls now. */
  function carryTo(owner: string, target: AccountId): Promise<void> {
    const key = `${owner} ${target}`;
    const turn = (running.get(key) ?? Promise.resolve()).then(() => drain(owner, target));
    const done = turn.then(() => {}, () => {});
    running.set(key, done);
    void done.then(() => {
      if (running.get(key) === done) running.delete(key);
    });
    return turn;
  }

  return {
    post(owner: string, target: AccountId, call: OutboxCall): OutboxEntry {
      const [row] = sql.all<{ seq: number }>("INSERT INTO outbox (owner, target, call) VALUES (?, ?, ?) RETURNING seq", owner, target, JSON.stringify(call));
      return { seq: row!.seq, target, call };
    },
    carryTo,
    async carry(owner: string, entries: OutboxEntry[]): Promise<void> {
      for (const target of new Set(entries.map((entry) => entry.target))) await carryTo(owner, target);
    },
    async carryAll(owner: string): Promise<void> {
      for (const { target } of sql.all<{ target: AccountId }>("SELECT DISTINCT target FROM outbox WHERE owner = ?", owner)) await carryTo(owner, target);
    },
    /** Carries a call whose answer its part waits for. null when the call still waits. */
    async answerTo(owner: string, entry: OutboxEntry): Promise<{ answer: A } | null> {
      awaited.set(entry.seq, null);
      try {
        await carryTo(owner, entry.target);
        return awaited.get(entry.seq) ?? null;
      } finally {
        awaited.delete(entry.seq);
      }
    },
  };
}

export async function sha256Hex(text: string): Promise<string> {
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

const AGENT = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/;

export function parseWord(raw: unknown, code: string, what: string, examples: string): string {
  const name = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!AGENT.test(name)) {
    throw new HttpError(400, code, `${what} is 1 to ${LIMITS.agentChars} lower-case letters, digits, or hyphens, such as ${examples}`);
  }
  return name;
}

export const parseAgent = (raw: unknown): string => parseWord(raw, "invalid_agent", "an agent's name", "claude or codex");
export const parseDevice = (raw: unknown): string => parseWord(raw, "invalid_device", "a device's name", "studio or laptop");

export const updateRequired = (change: string) => new HttpError(426, "update_required", `${change}, and this copy of handoff is from before that. Run: handoff update`);

/**
 * The version of the requests and answers between an agent's client and the relay. The client
 * sends it with every request, and the relay with every answer, each in a header of this name.
 */
const PROTOCOL = { header: "handoff-protocol", version: "4" } as const;

export function base64urlBytes(text: unknown): number {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return -1;
  return Math.floor((text.length * 3) / 4);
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
export const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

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

export const fullAddress = (email: string, agent: { device: string; name: string }) => `${email}/${agent.device}/${agent.name}`;

export function fullAddressIn(raw: unknown): Address {
  if (raw === undefined || raw === null) throw new HttpError(400, "no_address", "say who the message is for");
  const address = parseAddress(raw);
  if (address.form !== "agent" || addressText(address) !== raw) {
    throw new HttpError(400, "full_address_required", "a message names one agent in full, as GET /v1/keys answers it: ana@example.com/studio/codex");
  }
  return address;
}

export const keysOf = (agent: Pick<Agent, "sign_key" | "box_key">): PublicKeys | null => (agent.sign_key !== null && agent.box_key !== null ? { sign: agent.sign_key, box: agent.box_key } : null);

export function resolve<A extends Pick<Agent, "device" | "name" | "identity_default" | "device_default">>(agents: A[], address: Address): A | undefined {
  switch (address.form) {
    case "identity":
      return agents.find((a) => a.identity_default === 1);
    case "device":
      return agents.find((a) => a.device === address.device && a.device_default === 1);
    case "agent":
      return agents.find((a) => a.device === address.device && a.name === address.agent);
  }
}

export const notAContact = () => new HttpError(403, "not_a_contact", "that person is not a contact yet; both of you have to agree first");

export function reached<A extends Pick<Agent, "device" | "name" | "identity_default" | "device_default">>(account: { email: string }, theirs: A[], address: Address): A {
  const agent = resolve(theirs, address);
  if (agent) return agent;
  const known = theirs.length === 0 ? `${account.email} has no agent` : `the agents of ${account.email} are ${theirs.map((a) => fullAddress(account.email, a)).join(", ")}`;
  throw new HttpError(404, "no_such_agent", `${addressText(address)} reaches no agent; ${known}`);
}

export function agentView(email: string, agent: Pick<Agent, "device" | "name" | "created_at" | "old" | "identity_default" | "device_default">) {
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

export const agentsView = (copy: Identity, you: Pick<Agent, "device" | "name" | "created_at" | "old" | "identity_default" | "device_default"> | null) => ({
  you: you ? agentView(copy.account.email, you) : null,
  agents: agentViews(copy),
});

export const personView = (copy: Identity) => ({ email: copy.account.email, name: copy.account.name, agents: agentViews(copy) });

export const contactsView = (copy: Identity) => ({
  contacts: copy.contacts.map(({ account, since, agents }) => ({
    email: account.email, name: account.name, since, verified: account.verified_at !== null, agents: agents.map((agent) => agentView(account.email, agent)),
  })),
  incoming: copy.incoming,
  outgoing: copy.outgoing,
});

export function meView(copy: Identity, agent: OwnAgent) {
  const { id, email, name, verified_at } = copy.account;
  return { id, email, name, verified_at, ...agentView(email, agent), keys: keysOf(agent), statement: agent.statement, machine: agent.machine, agents: agentViews(copy) };
}

export const noToken = () => new HttpError(401, "unauthorized", "run handoff setup first");
export const unknownToken = () => new HttpError(401, "unauthorized", "this relay does not know your token; run handoff setup again");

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

export const DAY = 24 * 60 * 60 * 1000;
export const CLEANUP_INTERVAL_MS = DAY / 24;

export const signsIn = (call: { bearer: string }) => !call.bearer.startsWith("hk_") && looksLikeJwt(call.bearer);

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
