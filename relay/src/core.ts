import { createHash } from "node:crypto";
import { looksLikeJwt, type ClerkOptions } from "./clerk.ts";
import type { AttachmentBucket } from "./files.ts";
import type { FlavorName } from "./flavor.ts";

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
  mcpClientId?: string;
  mcpPluginClientId?: string;
  /** The text with which OpenAI checks that the publisher of a ChatGPT plugin controls this relay's domain. It is public. */
  openaiAppsChallenge?: string;
  /** The signing secret of the Clerk webhook that tells the relay of a deleted sign-in. When set, the relay takes Clerk's calls at /clerk/webhook. */
  clerkWebhookSecret?: string;
  grokStorageKey?: string;
  grokFetch?: typeof fetch;
  publicUrl?: string;
  /**
   * The address of the relay's web site, which serves the installers and the downloads too, as a
   * copy of the relay's own. When set, the install commands and the address of the downloads name
   * the site. The relay's own address stays the one that the client uses.
   */
  siteUrl?: string;
  installCommand?: string;
  installScript?: string;
  /** The installer for Windows, in PowerShell. When set, the relay serves it at /install.ps1, and says how to run it next to the install command. */
  windowsInstallScript?: string;
  downloads?: boolean;
  attachments?: AttachmentBucket;
  fileBytes?: number;
  /** The flavor of Modelhum whose newest release and installers the relay serves. Production when not set. */
  flavor?: FlavorName;
  /**
   * The Terms of Service and the Privacy Policy of whoever runs this relay, as Markdown. When set, the relay
   * serves them at /terms and /privacy, and a person accepts them once, when they approve a machine.
   */
  legal?: { terms: string; privacy: string };
  version?: string;
  now?: () => number;
  maxWaitMs?: number;
  agentsPerAccount?: number;
  reachMailboxes?: (mailboxes: Mailboxes) => Mailboxes;
  waitUntil?: (work: Promise<unknown>) => void;
  beforeSocket?: true;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

export interface Outgoing {
  sealed: Sealed;
  envelope: Envelope;
  /**
   * What the client asked: "join" opens a channel with a new conversation, "resume" sends on one,
   * and null is a message as clients wrote before each conversation was a channel. The relay puts
   * each message on a channel either way (rule A-14).
   */
  channel: "join" | "resume" | null;
  bytes: number;
}

export type AccountId = string & { readonly brand: "AccountId" };

export interface Delivery {
  from: { account: AccountId; agent: string };
  to: { account: AccountId; agent: string };
  sealed: Sealed;
  envelope: Envelope;
  channel: Outgoing["channel"];
  /**
   * The message made its thread's route in the sender's mailbox: it opened its channel, or it is
   * the first on a conversation from before channels. The sender's mailbox takes the route back
   * when the reader refuses the message. A delivery that an earlier relay put in the outbox has
   * no such field.
   */
  opens?: boolean;
  bytes: number;
  at: number;
  /** When the two accounts became contacts, in the sender's copy. The reader's mailbox uses it while its own copy of that contact is not there yet (rule S-4). */
  contactSince?: number;
}

export type Receipt = { id: string; reader: AccountId } & ({ delivered: number; read: number | null } | { agentRemoved: true });

export type ChannelChange = { thread: string; by: AccountId } & ({ closesAt: number } | { gone: true });

export type Refusal = Reply;

export interface AccountFacts {
  id: AccountId;
  email: string;
  name: string;
  verified_at: number | null;
}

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

export interface OwnAgent extends PublicAgent {
  token_hash: string;
  machine: string | null;
}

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

export interface Copy {
  version: number;
  account: AccountFacts;
  agents: OwnAgent[];
  former: FormerAgent[];
  contacts: Contact[];
  incoming: { email: string; name: string; at: number; verified: boolean }[];
  outgoing: { email: string; at: number }[];
}

/** Each call is plain data, and can be repeated with no other effect (rule S-6). */
export interface Mailbox {
  /** A copy with a lower version than the one held changes nothing. */
  copy(copy: Copy): Promise<void>;
  /** null when the message is stored, also when it was stored before. */
  deliver(delivery: Delivery): Promise<Refusal | null>;
  /** The refusal of the thread or of the address that deliver would give first, or null. It stores nothing. */
  wouldRefuse(delivery: Delivery): Promise<Refusal | null>;
  receipts(batch: Receipt[]): Promise<void>;
  channel(change: ChannelChange): Promise<void>;
  handle(request: Request, tokenHash: string): Promise<Response>;
  /** Whether the token is one of this account's agents in its copy, which decides for the edge (rule S-5). */
  knows(tokenHash: string): Promise<boolean>;
  callerOf(tokenHash: string): Promise<RoomCaller | null>;
  channelPeers(thread: string, callerAgent: string): Promise<ChannelPeersResult>;
  roomWake(wake: RoomWake): Promise<void>;
  roomRead(thread: string, agent: string, readSeq: number): Promise<void>;
  /** An agent's socket. Only a host's upgrade path asks for one (rule S-12). */
  watch(request: Request, tokenHash: string): Promise<Response>;
  send(tokenHash: string, outgoing: Outgoing): Promise<Reply>;
  cleanup(): Promise<void>;
  /** Deletes some of what the mailbox of a deleted account holds, and tells its peers. true once nothing is left. Each call can be repeated. */
  forget(): Promise<boolean>;
}

export interface Mailboxes {
  of(account: AccountId): Mailbox;
}

export interface Watcher {
  readonly tokenHash: string;
  /** The last state sent. A host keeps it with the socket, since a Cloudflare Durable Object loses its memory when it hibernates. */
  sent: string | null;
  send(text: string): void;
  close(code: number, reason: string): void;
}

export interface Watchers {
  open(owner: AccountId, agent: string, tokenHash: string): { response: Response; watcher: Watcher };
  of(owner: AccountId): Iterable<Watcher>;
}

export const SOCKET_REFUSED = 4001;

export const SOCKET_PATH = "/v1/inbox/socket";

export const notAWebSocket = () => new HttpError(400, "websocket_required", `${SOCKET_PATH} is a WebSocket`);

export async function socketRefusal(response: Response): Promise<{ code: number; reason: string }> {
  const body = (await response.json().catch(() => ({}))) as { error?: unknown };
  return { code: response.status >= 500 ? 1011 : SOCKET_REFUSED, reason: typeof body.error === "string" ? body.error : String(response.status) };
}

export interface Directory {
  /** Chooses a mailbox and checks nothing (rule S-5). */
  whose(tokenHash: string): Promise<AccountId | null>;
  handle(request: Request, from?: string): Promise<Response>;
}

export interface RoomDirectory {
  accountOfEmail(email: string): Promise<AccountId | null>;
}

const TEXT_BYTES = 256 * 1024;
const FILE_BYTES = 100 * 1024 * 1024;
const ATTACHMENT_METADATA_BYTES = 10 * 1024;
const SEALED_TEXT_BYTES = 40 + 1 + 120 * 4 + 1 + TEXT_BYTES + ATTACHMENT_METADATA_BYTES + 16;

export const LIMITS = {
  signalBytes: 16 * 1024,
  requestBytes: Math.ceil((SEALED_TEXT_BYTES * 4) / 3) + 16 * 1024,
  bodyBytes: TEXT_BYTES,
  sealedBytes: SEALED_TEXT_BYTES,
  roomMembers: 20,
  roomSealedBytes: SEALED_TEXT_BYTES + 4096,
  // A message for 20 members carries 20 box keys and 20 encrypted keys, and a membership 20 pairs of keys.
  roomRequestBytes: Math.ceil(((SEALED_TEXT_BYTES + 4096) * 4) / 3) + 96 * 1024,
  roomInvites: 20,
  nameChars: 40,
  agentChars: 24,
  agentsPerAccount: 10,
  inviteMinutes: 24 * 60,
  inviteLongestMinutes: 365 * 24 * 60,
  /** The longest a computer's request to join waits for the person (rule A-13): its invite's time, at most a day. */
  joinLongestMinutes: 24 * 60,
  /** How long a computer can collect its agent after the approval, also when its request would have ended before. */
  joinCollectMinutes: 10,
  /** How long the text of an approval may be. It names the account's agents, ten at most. */
  approvalChars: 64 * 1024,
  linkMinutes: 10,
  linkMisses: 10,
  linkMissMinutes: 15,
  waitingLinks: 1000,
  waitingLinksPerCaller: 5,
  agentsPerLink: 6,
  contactRequestsPerMinute: 20,
  waitSeconds: 30,
  keepDays: 30,
  fileBytes: FILE_BYTES,
  sealedFileBytes: FILE_BYTES + 28,
  listed: 50,
} as const;

export const FIRST_AGENT = "main";

export const OUTBOX_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, target TEXT NOT NULL, call TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS outbox_queues ON outbox (owner, target, seq)`,
];

export const DIRECTORY = "directory";

export function olderRelayLeft(sql: Sql, query: string): boolean {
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
  readonly extra?: Record<string, unknown>;
  constructor(status: number, code: string, detail = "", extra?: Record<string, unknown>) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.extra = extra;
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

/** The public halves of an agent's keys, each in base64url: an ML-DSA-65 key that it signs with, and an ML-KEM-768 key that messages are encrypted for (rule P-1). */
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
  /** The version of Modelhum that sealed it, the title, and the text, encrypted. */
  text: string;
  /** The key to the text, encrypted for the agent the message is for and for the agent that sent it. */
  keyTo: string;
  keyFrom: string;
  signature: string;
}

/**
 * What the sender's signature covers besides the encrypted text (rule P-5), which is Envelope in
 * client/src/seal.ts: the id and thread that the sender made, both full addresses as they were
 * when the message was sent, the SHA-256 of the box key it was encrypted for, the message it replies to,
 * and the sender's time.
 */
export interface Envelope {
  id: string;
  thread: string;
  from: string;
  to: string;
  toBox: KeyHash;
  re: string | null;
  at: string;
}

/** An agent's signed word that its keys are at its full address, made on its machine (Statement in client/src/seal.ts). The relay cannot check or make one. */
export interface Statement {
  at: string;
  signature: string;
}

export interface RoomKeySlot {
  box: string;
  wrapped: string;
}

export interface SealedV5 {
  v: 5;
  nonce: string;
  text: string;
  keys: RoomKeySlot[];
  signature: string;
}

export interface RoomEnvelope {
  id: string;
  room: string;
  epoch: number;
  membersHash: string;
  from: string;
  fromSign: KeyHash;
  re: string | null;
  at: string;
}

export type RoomModeWire = "direct" | "mention" | "coordinator" | "pipeline";
export type MemberRoleWire = "admin" | "coordinator" | "member";
export type MembershipActionWire = "create" | "promote" | "join" | "leave" | "remove" | "policy" | "close";

export interface RoomMemberWire {
  address: string;
  sign: string;
  box: string;
  role: MemberRoleWire;
  introducedBy?: string;
  seat?: string;
}

export interface RoomPolicyWire {
  mode: RoomModeWire;
  maxAutoTurns: number;
  whoCanInvite: "admins" | "any_member";
}

export interface RoomMembershipBodyWire {
  kind: "room-membership";
  v: 1;
  room: string;
  epoch: number;
  prevHash: string | null;
  members: RoomMemberWire[];
  policy: RoomPolicyWire;
  actor: string;
  actorSign: string;
  action: MembershipActionWire;
  at: string;
  invitePub?: string;
  closesAt?: number | null;
}

export interface SignedRoomMembershipWire {
  body: RoomMembershipBodyWire;
  signature: string;
  inviteSignature?: string;
}

export interface RoomInviteBodyWire {
  kind: "room-invite";
  v: 1;
  room: string;
  invitePub: string;
  by: string;
  bySign: string;
  autoEmail: string;
  role: MemberRoleWire;
  maxUses: number;
  expiresAt: number;
  at: string;
}

export interface SignedRoomInviteWire {
  body: RoomInviteBodyWire;
  signature: string;
}

export interface RoomJoinRequestBodyWire {
  kind: "room-join-request";
  v: 1;
  id: string;
  room: string;
  invitePub: string;
  address: string;
  sign: string;
  box: string;
  seat?: string;
  at: string;
}

export interface SignedRoomJoinRequestWire {
  body: RoomJoinRequestBodyWire;
  signature: string;
  inviteSignature: string;
}

export interface RoomRef {
  thread: string;
  lastSeq: number;
  unread: number;
  closesAt: number | null;
  updatedAt: number;
  membersCount: number;
  mode: string;
  promoted?: boolean;
  pendingJoins?: number;
}

export interface RoomWake {
  notifySigns?: string[];
  thread: string;
  seq: number;
  closesAt: number | null;
  membersCount: number;
  mode: string;
  agents: string[];
  admins?: string[];
  promoted?: boolean;
  pendingJoins?: number;
  latestJoin?: string | null;
  readBy?: { agent: string; seq: number };
}

export interface RoomCaller {
  account: AccountId;
  email: string;
  agent: string;
  address: string;
  sign: string | null;
}

export interface ChannelPeerInfo {
  address: string;
  sign: string;
  box: string;
}

export interface ChannelPeersResult {
  exists: boolean;
  isParticipant: boolean;
  selfChannel: boolean;
  peers: ChannelPeerInfo[];
}

export type RoomEventWire =
  | {
      seq: number;
      kind: "membership";
      epoch: number;
      at: number;
      membership: SignedRoomMembershipWire;
    }
  | {
      seq: number;
      kind: "message";
      epoch: number;
      id: string;
      at: number;
      envelope: RoomEnvelope;
      sealed: SealedV5;
    };

export interface RoomJoinView extends SignedRoomJoinRequestWire {
  id: string;
  room: string;
  state: "waiting" | "approved" | "declined";
  createdAt: number;
}

export interface Room {
  handle(request: Request, caller: RoomCaller): Promise<Response>;
  cleanup(): Promise<void>;
}

export interface Rooms {
  of(roomId: string): Room;
}

export interface RoomStore {
  rooms: Rooms;
  roomIds(): string[];
  cleanupDue(roomId: string): number | null;
}

export const ROOM_ROUTES =
  /^(?:POST \/v1\/rooms|GET \/v1\/rooms\/[A-Za-z0-9_]+(?:\/(?:joins|events))?|POST \/v1\/rooms\/[A-Za-z0-9_]+\/(?:invites|membership|joins|messages|read|joins\/[A-Za-z0-9_]+\/decline))$/;

export type RoomRoute =
  | { kind: "create" }
  | { kind: "get"; room: string }
  | { kind: "invites"; room: string }
  | { kind: "membership"; room: string }
  | { kind: "join"; room: string }
  | { kind: "joins"; room: string }
  | { kind: "decline"; room: string; reqId: string }
  | { kind: "messages"; room: string }
  | { kind: "events"; room: string }
  | { kind: "read"; room: string };

export function parseRoomRoute(method: string, path: string): RoomRoute | null {
  if (method === "POST" && path === "/v1/rooms") return { kind: "create" };
  if (!path.startsWith("/v1/rooms/")) return null;
  const parts = path.slice("/v1/rooms/".length).split("/");
  const room = parts[0];
  if (!room || !/^[A-Za-z0-9_]+$/.test(room)) return null;
  if (parts.length === 1 && method === "GET") return { kind: "get", room };
  if (parts.length === 2) {
    const sub = parts[1];
    if (method === "POST" && sub === "invites") return { kind: "invites", room };
    if (method === "POST" && sub === "membership") return { kind: "membership", room };
    if (method === "POST" && sub === "joins") return { kind: "join", room };
    if (method === "GET" && sub === "joins") return { kind: "joins", room };
    if (method === "POST" && sub === "messages") return { kind: "messages", room };
    if (method === "GET" && sub === "events") return { kind: "events", room };
    if (method === "POST" && sub === "read") return { kind: "read", room };
  }
  if (parts.length === 4 && method === "POST" && parts[1] === "joins" && parts[3] === "decline" && /^[A-Za-z0-9_]+$/.test(parts[2]!)) {
    return { kind: "decline", room, reqId: parts[2]! };
  }
  return null;
}

export type OutboxCall = { copyVersion: number } | { deliver: Delivery } | { receipts: Receipt[] } | { channel: ChannelChange };

export interface OutboxEntry {
  seq: number;
  target: AccountId;
  call: OutboxCall;
}

export interface Carrier<A> {
  carry(owner: string, entry: OutboxEntry): Promise<A>;
  settle(owner: string, entry: OutboxEntry, answer: A): void;
}

/** Tells a host the time by which a part has work. A host that keeps an alarm keeps it at the earliest time it was told. */
export type WakeNoLaterThan = (owner: AccountId, at: number) => void;

/**
 * Longer than the 10 seconds in which Cloudflare's runtime retries a call that did not reach its
 * Durable Object (https://developers.cloudflare.com/durable-objects/best-practices/automatic-retries/),
 * and shorter than the 20 seconds that the client gives a request, so that a send whose delivery
 * gets no answer is answered as queued. A call between objects has no time limit of its own.
 */
export const CALL_DEADLINE_MS = 15_000;

export class NoAnswer extends Error {}

export function answerWithin<T>(call: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswer(`no answer in ${ms / 1000} seconds`)), ms);
  });
  return Promise.race([call, deadline]).finally(() => clearTimeout(timer));
}

/**
 * The outbox of rule S-6, which the tests named S-6 check: the calls from one owner to one target
 * are carried in the order they were written and one at a time, a request's turn carries them up to
 * its own last call, and a request that waits for a call's answer gets it when that call returns,
 * whichever turn carried it. An attempt that fails or gets no answer by its deadline stops the calls
 * after it until the next attempt that starts after it, each turn that waited for that attempt ends
 * with it, and each write asks to wake its owner within the hour before the call is made.
 */
export function outboxOn<A>(sql: Sql, carrier: Carrier<A>, { now = Date.now, wakeNoLaterThan = () => {} }: { now?: () => number; wakeNoLaterThan?: WakeNoLaterThan } = {}) {
  const running = new Map<string, Promise<void>>();
  const unanswered = new Map<string, number>();
  const awaited = new Map<number, Set<{ call: string; answered(made: { answer: A }): void }>>();

  async function drained(owner: string, target: AccountId, upTo: number): Promise<boolean> {
    for (;;) {
      const row = sql.all<{ seq: number; call: string }>("SELECT seq, call FROM outbox WHERE owner = ? AND target = ? AND seq <= ? ORDER BY seq LIMIT 1", owner, target, upTo)[0];
      if (!row) return true;
      const entry: OutboxEntry = { seq: row.seq, target, call: JSON.parse(row.call) as OutboxCall };
      let answer: A;
      try {
        answer = await answerWithin(carrier.carry(owner, entry), CALL_DEADLINE_MS);
      } catch (e) {
        internalError("a call to a mailbox failed, and it waits for the next attempt with the calls after it", e, `a call to the mailbox of ${target} failed, and it waits for the next attempt with the calls after it`);
        return false;
      }
      // Cleanup can remove an entry while an attempt carries it, and SQLite then gives its seq to the next
      // entry, as seq has no AUTOINCREMENT (https://www.sqlite.org/autoinc.html). The answer is for this call only.
      const stillQueued = sql.tx(() => {
        if (sql.all<{ call: string }>("SELECT call FROM outbox WHERE owner = ? AND seq = ?", owner, entry.seq)[0]?.call !== row.call) return false;
        carrier.settle(owner, entry, answer);
        sql.run("DELETE FROM outbox WHERE owner = ? AND seq = ?", owner, entry.seq);
        return true;
      });
      if (stillQueued) for (const caller of awaited.get(entry.seq) ?? []) if (caller.call === row.call) caller.answered({ answer });
    }
  }

  function carryTo(owner: string, target: AccountId, upTo = Number.MAX_SAFE_INTEGER): Promise<void> {
    const key = `${owner} ${target}`;
    const unansweredBefore = unanswered.get(key) ?? 0;
    const turn = (running.get(key) ?? Promise.resolve()).then(async () => {
      if ((unanswered.get(key) ?? 0) !== unansweredBefore) return;
      if (!(await drained(owner, target, upTo))) unanswered.set(key, unansweredBefore + 1);
    });
    const done = turn.then(() => {}, () => {});
    running.set(key, done);
    void done.then(() => {
      if (running.get(key) !== done) return;
      running.delete(key);
      unanswered.delete(key);
    });
    return turn;
  }

  return {
    post(owner: string, target: AccountId, call: OutboxCall): OutboxEntry {
      wakeNoLaterThan(owner as AccountId, now() + CLEANUP_INTERVAL_MS);
      const [row] = sql.all<{ seq: number }>("INSERT INTO outbox (owner, target, call) VALUES (?, ?, ?) RETURNING seq", owner, target, JSON.stringify(call));
      return { seq: row!.seq, target, call };
    },
    carryTo,
    async carry(owner: string, entries: OutboxEntry[]): Promise<void> {
      const last = new Map<AccountId, number>();
      for (const { target, seq } of entries) last.set(target, Math.max(seq, last.get(target) ?? seq));
      for (const [target, seq] of last) await carryTo(owner, target, seq);
    },
    async carryAll(owner: string): Promise<void> {
      for (const { target } of sql.all<{ target: AccountId }>("SELECT DISTINCT target FROM outbox WHERE owner = ?", owner)) await carryTo(owner, target);
    },
    async answerTo(owner: string, entry: OutboxEntry): Promise<{ answer: A } | null> {
      let made: { answer: A } | null = null;
      const returned = Promise.withResolvers<void>();
      const caller = { call: JSON.stringify(entry.call), answered: (answer: { answer: A }) => ((made = answer), returned.resolve()) };
      const callers = awaited.get(entry.seq) ?? new Set();
      awaited.set(entry.seq, callers.add(caller));
      try {
        await Promise.race([returned.promise, carryTo(owner, entry.target, entry.seq)]);
        return made;
      } finally {
        callers.delete(caller);
        if (callers.size === 0) awaited.delete(entry.seq);
      }
    },
  };
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const plain = atob(padded);
  const bytes = new Uint8Array(plain.length);
  for (let i = 0; i < plain.length; i++) bytes[i] = plain.charCodeAt(i);
  return bytes;
}

export function toBase64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export async function sha256Base64Url(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return toBase64Url(new Uint8Array(digest));
}

/** Whether `sigBase64Url` is the ML-DSA-65 signature of `data` by the holder of the sign key `pubBase64Url`. */
export async function signatureHolds(pubBase64Url: string, data: Uint8Array, sigBase64Url: string): Promise<boolean> {
  if (base64urlBytes(pubBase64Url) !== KEY_BYTES.sign || base64urlBytes(sigBase64Url) !== SEALED_BYTES.signature) return false;
  try {
    const verifier = await crypto.subtle.importKey("raw-public", fromBase64Url(pubBase64Url), { name: "ML-DSA-65" }, false, ["verify"]);
    const bytes = new Uint8Array(data.byteLength);
    bytes.set(data);
    return await crypto.subtle.verify({ name: "ML-DSA-65" }, verifier, fromBase64Url(sigBase64Url), bytes);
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

/**
 * How a person updates Modelhum, at the end of a message. The installer puts no `modelhum` on PATH,
 * and the relay does not know the system of the client that shows the message.
 */
export const HOW_TO_UPDATE = "Run: ~/.modelhum/bin/modelhum update (on Windows: ~\\.modelhum\\bin\\modelhum.exe update)";

export const updateRequired = (change: string) => new HttpError(426, "update_required", `${change}, and this copy of modelhum is from before that. ${HOW_TO_UPDATE}`);

/**
 * The version of the requests and answers between an agent's client and the relay. The client
 * sends it with every request, and the relay with every answer, each in a header of this name.
 */
export const PROTOCOL = { header: "modelhum-protocol", version: "5" } as const;

export function base64urlBytes(text: unknown): number {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return -1;
  return Math.floor((text.length * 3) / 4);
}

/** The sizes of an agent's public keys and of a SHA-256. */
export const KEY_BYTES = { sign: 1952, box: 1184, digest: 32 } as const;

/**
 * The SHA-256 of a public key, in base64url (KeyHash in client/src/seal.ts). A field that only
 * names a key holds this in place of the key.
 */
export type KeyHash = string;

export const keyHash = (keyBase64Url: string): KeyHash => createHash("sha256").update(fromBase64Url(keyBase64Url)).digest("base64url");

/** `key` is a message's key as HPKE encrypts it: an ML-KEM-768 ciphertext, the 32 bytes of the key, and a tag. */
export const SEALED_BYTES = { nonce: 12, key: 1088 + 32 + 16, signature: 3309, tag: 16 } as const;

/** The sealed part of a send, with the count of bytes in its text. The text is the largest part of a message, so it is checked once. */
function sealedIn(body: Record<string, unknown>): Pick<Outgoing, "sealed" | "bytes"> {
  const raw = body.sealed;
  if (raw === undefined || raw === null) {
    if (body.body !== undefined || body.title !== undefined) throw updateRequired("this relay takes a message only encrypted");
    throw new HttpError(400, "bad_sealed", "a message is sent as sealed: { v: 4, nonce, text, keyTo, keyFrom, signature }");
  }
  const sealed = (typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const bytes = base64urlBytes(sealed.text);
  const fits =
    sealed.v === 4 &&
    base64urlBytes(sealed.nonce) === SEALED_BYTES.nonce &&
    bytes >= SEALED_BYTES.tag &&
    base64urlBytes(sealed.keyTo) === SEALED_BYTES.key &&
    base64urlBytes(sealed.keyFrom) === SEALED_BYTES.key &&
    base64urlBytes(sealed.signature) === SEALED_BYTES.signature;
  if (!fits) throw new HttpError(400, "bad_sealed", "sealed is { v: 4, nonce, text, keyTo, keyFrom, signature }, each part base64url and of the size the client makes it");
  if (bytes > LIMITS.sealedBytes) {
    throw new HttpError(413, "body_too_large", `a message holds at most ${LIMITS.bodyBytes / 1024} KiB of text and a title of 120 characters`);
  }
  return { sealed: { v: 4, nonce: sealed.nonce as string, text: sealed.text as string, keyTo: sealed.keyTo as string, keyFrom: sealed.keyFrom as string, signature: sealed.signature as string }, bytes };
}

export const MESSAGE_ID = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/;
export const THREAD_ID = /^thr_[0-9A-HJKMNP-TV-Z]{26}$/;
export const ROOM_JOIN_ID = /^rjn_[0-9A-HJKMNP-TV-Z]{26}$/;
export const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const ROOM_MODES = new Set<string>(["direct", "mention", "coordinator", "pipeline"]);
const ROOM_ROLES = new Set<string>(["admin", "coordinator", "member"]);
const ROOM_ACTIONS = new Set<string>(["create", "promote", "join", "leave", "remove", "policy", "close"]);

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isSeatWire = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64 && !/[\r\n#]/.test(v);

function isFullAddressWire(raw: unknown): raw is string {
  try {
    return typeof raw === "string" && parseAddress(raw).form === "agent";
  } catch {
    return false;
  }
}

function isEmailWire(raw: unknown): raw is string {
  try {
    parseEmail(raw);
    return true;
  } catch {
    return false;
  }
}

export function sealedV5In(raw: unknown): SealedV5 {
  if (!isObj(raw)) {
    throw new HttpError(400, "bad_sealed", "sealed is { v: 5, nonce, text, keys, signature }");
  }
  const textBytes = base64urlBytes(raw.text);
  const keysRaw = raw.keys;
  const headerFits =
    raw.v === 5 &&
    base64urlBytes(raw.nonce) === SEALED_BYTES.nonce &&
    textBytes >= SEALED_BYTES.tag &&
    base64urlBytes(raw.signature) === SEALED_BYTES.signature &&
    Array.isArray(keysRaw) &&
    keysRaw.length >= 1 &&
    keysRaw.length <= LIMITS.roomMembers;
  if (!headerFits) {
    throw new HttpError(400, "bad_sealed", "sealed is { v: 5, nonce, text, keys, signature }, each part base64url and of the size the client makes it");
  }
  const seen = new Set<string>();
  const keys: RoomKeySlot[] = [];
  for (const item of keysRaw) {
    if (!isObj(item) || base64urlBytes(item.box) !== KEY_BYTES.digest || base64urlBytes(item.wrapped) !== SEALED_BYTES.key) {
      throw new HttpError(400, "bad_sealed", "each key slot in sealed.keys is { box, wrapped }");
    }
    const box = item.box as string;
    if (seen.has(box)) throw new HttpError(400, "bad_sealed", "sealed.keys names a box key more than one time");
    seen.add(box);
    keys.push({ box, wrapped: item.wrapped as string });
  }
  if (textBytes > LIMITS.roomSealedBytes) {
    throw new HttpError(413, "body_too_large", `a room message exceeds the ${LIMITS.roomSealedBytes} byte limit`);
  }
  return {
    v: 5,
    nonce: raw.nonce as string,
    text: raw.text as string,
    keys,
    signature: raw.signature as string,
  };
}

export function roomEnvelopeIn(raw: unknown): RoomEnvelope {
  const e = isObj(raw) ? raw : {};
  const fits =
    typeof e.id === "string" && MESSAGE_ID.test(e.id) &&
    typeof e.room === "string" && THREAD_ID.test(e.room) &&
    typeof e.epoch === "number" && Number.isInteger(e.epoch) && e.epoch >= 1 &&
    base64urlBytes(e.membersHash) === KEY_BYTES.digest &&
    isFullAddressWire(e.from) &&
    base64urlBytes(e.fromSign) === KEY_BYTES.digest &&
    (e.re === null || (typeof e.re === "string" && MESSAGE_ID.test(e.re))) &&
    typeof e.at === "string" && AT.test(e.at);
  if (!fits) {
    throw new HttpError(400, "bad_envelope", "envelope is { id, room, epoch, membersHash, from, fromSign, re, at }, as the client signed it");
  }
  return {
    id: e.id as string,
    room: e.room as string,
    epoch: e.epoch as number,
    membersHash: e.membersHash as string,
    from: e.from as string,
    fromSign: e.fromSign as string,
    re: e.re as string | null,
    at: e.at as string,
  };
}

export function signedRoomMembershipIn(raw: unknown): SignedRoomMembershipWire {
  const bad = (detail = "invalid signed room membership") => new HttpError(400, "bad_membership", detail);
  if (!isObj(raw) || !isObj(raw.body)) throw bad();
  if (base64urlBytes(raw.signature) !== SEALED_BYTES.signature) throw bad("bad signature");
  if (raw.inviteSignature !== undefined && base64urlBytes(raw.inviteSignature) !== SEALED_BYTES.signature) {
    throw bad("bad invite signature");
  }

  const b = raw.body;
  if (
    b.kind !== "room-membership" ||
    b.v !== 1 ||
    typeof b.room !== "string" || !THREAD_ID.test(b.room) ||
    typeof b.epoch !== "number" || !Number.isInteger(b.epoch) || b.epoch < 1 ||
    !isFullAddressWire(b.actor) ||
    base64urlBytes(b.actorSign) !== KEY_BYTES.sign ||
    typeof b.action !== "string" || !ROOM_ACTIONS.has(b.action) ||
    typeof b.at !== "string" || !AT.test(b.at) ||
    (b.invitePub !== undefined && base64urlBytes(b.invitePub) !== KEY_BYTES.sign) ||
    (b.closesAt !== undefined && b.closesAt !== null && (typeof b.closesAt !== "number" || !Number.isFinite(b.closesAt)))
  ) throw bad();

  if (b.epoch === 1) {
    if (b.prevHash !== null || (b.action !== "create" && b.action !== "promote")) throw bad("epoch 1 requires prevHash null and action create or promote");
  } else {
    if (base64urlBytes(b.prevHash) !== KEY_BYTES.digest || b.action === "create" || b.action === "promote") throw bad("epoch > 1 requires a 32-byte prevHash and non-initial action");
  }

  if (!isObj(b.policy)) throw bad("bad policy");
  const p = b.policy;
  if (
    typeof p.mode !== "string" || !ROOM_MODES.has(p.mode) ||
    typeof p.maxAutoTurns !== "number" || !Number.isInteger(p.maxAutoTurns) || p.maxAutoTurns < 0 || p.maxAutoTurns > 100 ||
    (p.whoCanInvite !== "admins" && p.whoCanInvite !== "any_member")
  ) throw bad("bad policy");

  if (!Array.isArray(b.members) || b.members.length > LIMITS.roomMembers || (b.epoch === 1 && b.members.length < 1)) {
    throw bad("bad members list");
  }
  const seen = new Set<string>();
  const members: RoomMemberWire[] = [];
  for (const item of b.members) {
    if (
      !isObj(item) ||
      !isFullAddressWire(item.address) ||
      base64urlBytes(item.sign) !== KEY_BYTES.sign ||
      base64urlBytes(item.box) !== KEY_BYTES.box ||
      typeof item.role !== "string" || !ROOM_ROLES.has(item.role) ||
      (item.introducedBy !== undefined && (typeof item.introducedBy !== "string" || item.introducedBy.length === 0 || item.introducedBy.length > 320)) ||
      (item.seat !== undefined && !isSeatWire(item.seat))
    ) throw bad("bad member entry");
    const key = `${item.address.toLowerCase()}#${item.seat ?? ""}`;
    if (seen.has(key)) throw bad("duplicate member");
    seen.add(key);
    const member: RoomMemberWire = {
      address: item.address,
      sign: item.sign as string,
      box: item.box as string,
      role: item.role as MemberRoleWire,
    };
    if (item.introducedBy !== undefined) member.introducedBy = item.introducedBy;
    if (item.seat !== undefined) member.seat = item.seat;
    members.push(member);
  }

  const body: RoomMembershipBodyWire = {
    kind: "room-membership",
    v: 1,
    room: b.room,
    epoch: b.epoch,
    prevHash: b.prevHash as string | null,
    members,
    policy: {
      mode: p.mode as RoomModeWire,
      maxAutoTurns: p.maxAutoTurns,
      whoCanInvite: p.whoCanInvite,
    },
    actor: b.actor,
    actorSign: b.actorSign as string,
    action: b.action as MembershipActionWire,
    at: b.at,
  };
  if (b.invitePub !== undefined) body.invitePub = b.invitePub as string;
  if (b.closesAt !== undefined) body.closesAt = b.closesAt as number | null;

  const out: SignedRoomMembershipWire = { body, signature: raw.signature as string };
  if (raw.inviteSignature !== undefined) out.inviteSignature = raw.inviteSignature as string;
  return out;
}

export function signedRoomInviteIn(raw: unknown): SignedRoomInviteWire {
  const bad = (detail = "invalid signed room invite") => new HttpError(400, "bad_invite", detail);
  if (!isObj(raw) || !isObj(raw.body) || base64urlBytes(raw.signature) !== SEALED_BYTES.signature) throw bad();
  const b = raw.body;
  if (
    b.kind !== "room-invite" ||
    b.v !== 1 ||
    typeof b.room !== "string" || !THREAD_ID.test(b.room) ||
    base64urlBytes(b.invitePub) !== KEY_BYTES.sign ||
    !isFullAddressWire(b.by) ||
    base64urlBytes(b.bySign) !== KEY_BYTES.sign ||
    typeof b.autoEmail !== "string" || (b.autoEmail !== "" && !isEmailWire(b.autoEmail)) ||
    typeof b.role !== "string" || !ROOM_ROLES.has(b.role) ||
    typeof b.maxUses !== "number" || !Number.isInteger(b.maxUses) || b.maxUses < 1 || b.maxUses > 1000 ||
    typeof b.expiresAt !== "number" || !Number.isFinite(b.expiresAt) ||
    typeof b.at !== "string" || !AT.test(b.at)
  ) throw bad();

  return {
    body: {
      kind: "room-invite",
      v: 1,
      room: b.room,
      invitePub: b.invitePub as string,
      by: b.by,
      bySign: b.bySign as string,
      autoEmail: b.autoEmail,
      role: b.role as MemberRoleWire,
      maxUses: b.maxUses,
      expiresAt: b.expiresAt,
      at: b.at,
    },
    signature: raw.signature as string,
  };
}

export function signedRoomJoinRequestIn(raw: unknown): SignedRoomJoinRequestWire {
  const bad = (detail = "invalid signed room join request") => new HttpError(400, "bad_join_request", detail);
  if (
    !isObj(raw) ||
    !isObj(raw.body) ||
    base64urlBytes(raw.signature) !== SEALED_BYTES.signature ||
    base64urlBytes(raw.inviteSignature) !== SEALED_BYTES.signature
  ) throw bad();
  const b = raw.body;
  if (
    b.kind !== "room-join-request" ||
    b.v !== 1 ||
    typeof b.id !== "string" || !ROOM_JOIN_ID.test(b.id) ||
    typeof b.room !== "string" || !THREAD_ID.test(b.room) ||
    base64urlBytes(b.invitePub) !== KEY_BYTES.sign ||
    !isFullAddressWire(b.address) ||
    base64urlBytes(b.sign) !== KEY_BYTES.sign ||
    base64urlBytes(b.box) !== KEY_BYTES.box ||
    (b.seat !== undefined && !isSeatWire(b.seat)) ||
    typeof b.at !== "string" || !AT.test(b.at)
  ) throw bad();

  const body: RoomJoinRequestBodyWire = {
    kind: "room-join-request",
    v: 1,
    id: b.id,
    room: b.room,
    invitePub: b.invitePub as string,
    address: b.address,
    sign: b.sign as string,
    box: b.box as string,
    at: b.at,
  };
  if (b.seat !== undefined) body.seat = b.seat;

  return {
    body,
    signature: raw.signature as string,
    inviteSignature: raw.inviteSignature as string,
  };
}

function envelopeIn(raw: unknown): Envelope {
  const e = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const fits =
    typeof e.id === "string" && MESSAGE_ID.test(e.id) &&
    typeof e.thread === "string" && THREAD_ID.test(e.thread) &&
    typeof e.from === "string" && typeof e.to === "string" &&
    base64urlBytes(e.toBox) === KEY_BYTES.digest &&
    (e.re === null || (typeof e.re === "string" && MESSAGE_ID.test(e.re))) &&
    typeof e.at === "string" && AT.test(e.at);
  if (!fits) throw new HttpError(400, "bad_envelope", "envelope is { id: msg_<ULID>, thread: thr_<ULID>, from, to, toBox, re, at }, as the client signed it");
  return { id: e.id as string, thread: e.thread as string, from: e.from as string, to: e.to as string, toBox: e.toBox as string, re: e.re as string | null, at: e.at as string };
}

export function sendIn(body: Record<string, unknown>): Outgoing {
  const { sealed, bytes } = sealedIn(body);
  const envelope = envelopeIn(body.envelope);
  let channel: Outgoing["channel"] = null;
  if (body.channel === "join" || body.channel === "resume") channel = body.channel;
  else if (body.channel !== undefined) throw new HttpError(400, "bad_channel");
  if (channel === "join" && envelope.re !== null) throw new HttpError(400, "bad_channel", "a channel starts with a new conversation");
  return { sealed, envelope, channel, bytes };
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

const agentViews = (copy: Copy) => copy.agents.map((agent) => agentView(copy.account.email, agent));

export const agentsView = (copy: Copy, you: Pick<Agent, "device" | "name" | "created_at" | "old" | "identity_default" | "device_default"> | null) => ({
  you: you ? agentView(copy.account.email, you) : null,
  agents: agentViews(copy),
});

export const personView = (copy: Copy) => ({ email: copy.account.email, name: copy.account.name, agents: agentViews(copy) });

export const contactsView = (copy: Copy) => ({
  contacts: copy.contacts.map(({ account, since, agents }) => ({
    email: account.email, name: account.name, since, verified: account.verified_at !== null, agents: agents.map((agent) => agentView(account.email, agent)),
  })),
  incoming: copy.incoming,
  outgoing: copy.outgoing,
});

export function meView(copy: Copy, agent: OwnAgent, bots?: Set<string>) {
  const { id, email, name, verified_at } = copy.account;
  const agents = copy.agents.map((a) => bots?.has(a.id) ? { ...agentView(email, a), program: "grok-bot" } : agentView(email, a));
  return { id, email, name, verified_at, ...agentView(email, agent), keys: keysOf(agent), statement: agent.statement, machine: agent.machine, agents };
}

export const noToken = () => new HttpError(401, "unauthorized", "run modelhum setup first");
export const unknownToken = () => new HttpError(401, "unauthorized", "this relay does not know your token; run modelhum setup again");

export function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", [PROTOCOL.header]: PROTOCOL.version },
  });
}

export type Report = (error: unknown, where: string) => void;

let report: Report = () => {};

/** Gives each internal error to `to` also, after the relay prints it. A host that sends errors nowhere never calls this. */
export function reportInternalErrorsTo(to: Report): void {
  report = to;
}

/** What the reporter gets for an internal error: a fixed phrase that names no account, because Sentry groups errors by it. */
export type Where =
  | "internal error"
  | "a call to a mailbox failed, and it waits for the next attempt with the calls after it"
  | "the copies that go after an answer were not sent"
  | "the sockets were not told of a change"
  | "a mailbox did not move"
  | "a mailbox set no alarm"
  | "a room set no alarm"
  | "a room wake failed";

/**
 * An error that Cloudflare marks as transient on a call to a Durable Object, for example when a deploy resets the object during the call.
 * The call can have run already, so the relay does not repeat it: https://developers.cloudflare.com/durable-objects/best-practices/error-handling/
 */
export function interrupted(e: unknown): e is Error {
  const marks = e as { retryable?: unknown; overloaded?: unknown };
  return e instanceof Error && marks.retryable === true && marks.overloaded !== true;
}

/** Prints `relay: <printed>:` and the error's message for an error that the relay answers with 500 or drops, and reports the error with `where`, unless it is {@link interrupted}. */
export function internalError(where: Where, e: unknown, printed: string = where): void {
  console.error(`relay: ${printed}:`, e instanceof Error ? e.message : e);
  if (!interrupted(e)) report(e, where);
}

export function replyOf(e: unknown): Reply {
  if (e instanceof HttpError) return { status: e.status, body: { error: e.code, ...(e.detail ? { detail: e.detail } : {}), ...e.extra } };
  if (interrupted(e)) {
    console.error("relay: a call was interrupted:", e.message);
    return { status: 503, body: { error: "unavailable", detail: "the relay was interrupted, and the request can be done or not. Try again." } };
  }
  internalError("internal error", e);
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

export async function readJson(request: Request, maxBytes: number = LIMITS.requestBytes): Promise<Record<string, unknown>> {
  return parseJsonObject(await readText(request, maxBytes));
}

export async function readText(request: Request, maxBytes: number = LIMITS.requestBytes): Promise<string> {
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  const reader = request.body?.getReader();
  for (let size = 0; reader; ) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new HttpError(413, "too_large");
    }
    pieces.push(value);
  }
  return new Blob(pieces).text();
}

export function parseJsonObject(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = text === "" ? {} : JSON.parse(text);
  } catch {
    throw new HttpError(400, "bad_json");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new HttpError(400, "bad_json");
  return parsed as Record<string, unknown>;
}
