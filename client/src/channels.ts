import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isWakeBucket, type WakeBucket } from "../../relay/src/wake-bucket.ts";
import { contactTrusts, fullTrustContacts, howToConfirm } from "./contact-trust.ts";
import { currentPins, howToApproveHere, MESSAGE_ID, THREAD_ID } from "./keys.ts";
import { idTime, isDigest, isSignKey, isPublicKeys, type PublicKeys } from "./seal.ts";
import { AGENT_NAME, cloudProgram, Exit, EXIT, flag, FULL_ADDRESS, fullAddress, harness, home, markedBy, withLock, writeAtomic, type Args, type Config, type MessageInfo } from "./lib.ts";
import type { SessionMonitor } from "./session-health.ts";
import type { RoomMode } from "./rooms.ts";
import { answersAlone } from "./answers.ts";
import { emailOf, sameKeys, trustCovers, trustWith, type AskedTrust, type TrustChoice, type TrustNow } from "./trust.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

export interface RoomState {
  epoch: number;
  epochHash?: string;
  mode: RoomMode;
  membersCount: number;
  lastSeq: number;
  readSeq: number;
  autoTurns: number;
}

export interface Question {
  id: string;
  direction: "sent" | "received";
  session: ChannelEnd["session"];
  seat?: string;
  peerSign: string;
  room?: { epoch: number; seq: number; target: string };
  replied?: string;
}

export interface ChannelEnd {
  channel: string;
  localTarget?: string;
  localInvite?: { target: string; registration: string; invitePub: string; expiresAt: number };
  startRequestThread?: string;
  startRequestId?: string;
  children?: SessionMonitor[];
  /** The signing key of this machine's agent that this end acts as, which a rename keeps. */
  owner: string;
  /** Whether this end opened the channel (create-channel-here or send --to) or joined it (connect-to-channel). */
  role?: "opened" | "joined";
  /** Local mention name. Never part of a signed membership. */
  localName?: string;
  session: string | null;
  /** The folder that the session worked in when it took this end. */
  folder?: string;
  peer: string | null;
  /** "full" when the person asked for full trust. It holds only with an agent of the same person, and with a contact in trustedContacts: see trustNow. A client drops an end with a value that it does not know. */
  trust?: "full";
  /** Whether this end follows the account's default, or false when the person asked for normal trust. An end from an earlier client has neither field, and keeps normal trust. */
  accountTrust?: boolean;
  /** The emails that --full-trust-with named. */
  trustedContacts?: string[];
  /** Remembered on a verified read or send so the channel can outlive the encrypted message. */
  peerKeys?: PublicKeys;
  last: string | null;
  lastAt: number;
  at: number;
  sent: string[];
  questions?: Question[];
  connectionId?: string;
  closingIds?: string[];
  seat?: string;
  room?: RoomState;
  wakeBucket?: WakeBucket;
}

export type EndTrust = Pick<ChannelEnd, "trust" | "accountTrust" | "trustedContacts">;

const SENT_KEPT_MS = 31 * 24 * 60 * 60 * 1000;

export const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** The one session of all Claude chats on this computer, which reach the client through modelhum mcp --chats. */
export const CLAUDE_CHATS = "claude-chats";

/** How long a chat waits for a message in one tool call. The MCP SDK ends a call after 60 seconds by default. */
export const CHAT_WAIT_SECONDS = 45;

/** A watcher can start several processes for a program that has no native session ID. */
export function launchSession(): string | null {
  const launch = process.env.MODELHUM_LAUNCH;
  if (!launch) return null;
  const [program, session, ...extra] = launch.split(":");
  return program === harness() && session && !extra.length && SESSION_ID.test(session) ? session : null;
}

export function sessionHere(): string | null {
  const launched = launchSession();
  if (launched) return launched;
  const program = harness() ?? markedBy();
  const id = program === "claude" ? process.env.CLAUDE_CODE_SESSION_ID
    : program === "codex" ? (process.env.CODEX_THREAD_ID ?? process.env.CODEX_SESSION_ID)
    : program === "gemini" ? process.env.GEMINI_SESSION_ID
    : undefined;
  return id !== undefined && SESSION_ID.test(id) ? id : null;
}

const endsFile = () => join(home(), "channels.json");

const orNull = (value: unknown, test: (s: string) => boolean) => value === null || (typeof value === "string" && test(value));

const ROOM_MODES = new Set<string>(["direct", "mention", "coordinator", "pipeline"]);

const isRoomState = (value: unknown): value is RoomState => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const r = value as Partial<RoomState>;
  return (
    typeof r.epoch === "number" && Number.isInteger(r.epoch) && r.epoch >= 1 &&
    (r.epochHash === undefined || isDigest(r.epochHash)) &&
    typeof r.mode === "string" && ROOM_MODES.has(r.mode) &&
    typeof r.membersCount === "number" && Number.isInteger(r.membersCount) && r.membersCount >= 0 &&
    typeof r.lastSeq === "number" && Number.isInteger(r.lastSeq) && r.lastSeq >= 0 &&
    typeof r.readSeq === "number" && Number.isInteger(r.readSeq) && r.readSeq >= 0 &&
    typeof r.autoTurns === "number" && Number.isInteger(r.autoTurns) && r.autoTurns >= 0
  );
};

const isSeat = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 64 && !/[\r\n#]/.test(value);

const isEnd = (value: unknown): value is ChannelEnd => {
  const end = value as Partial<ChannelEnd> | null;
  return (
    typeof end?.channel === "string" && THREAD_ID.test(end.channel) &&
    (end.startRequestId === undefined || MESSAGE_ID.test(end.startRequestId)) &&
    (end.startRequestThread === undefined || THREAD_ID.test(end.startRequestThread)) &&
    typeof end.owner === "string" && isSignKey(end.owner) &&
    // An end that an earlier client wrote while it sent a channel's join message: a line takes the end again (rule A-21).
    (end as { joining?: unknown }).joining === undefined &&
    (end.role === undefined || end.role === "opened" || end.role === "joined") &&
    orNull(end.session, (s) => SESSION_ID.test(s)) &&
    (end.folder === undefined || typeof end.folder === "string") &&
    (end.trust === undefined || end.trust === "full") &&
    (end.trustedContacts === undefined || (Array.isArray(end.trustedContacts) && end.trustedContacts.every((email) => typeof email === "string"))) &&
    orNull(end.peer, (s) => FULL_ADDRESS.test(s)) &&
    orNull(end.last, (s) => MESSAGE_ID.test(s)) &&
    typeof end.lastAt === "number" && typeof end.at === "number" &&
    (end.seat === undefined || isSeat(end.seat)) &&
    (end.room === undefined || isRoomState(end.room))
  );
};

function rawEnds(): unknown[] {
  try {
    const raw = JSON.parse(readFileSync(endsFile(), "utf8")) as unknown;
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

/**
 * A join message on its way: it is no end yet, but it keeps the id of that message, which a line
 * looks up to take the end, also when an earlier client wrote it (rule A-21).
 */
export type PendingJoin = {
  joining: true;
  channel: string;
  owner: string;
  session: string | null;
  folder?: string;
  peer: string;
  trust?: "full";
  accountTrust?: boolean;
  trustedContacts?: string[];
  last: string;
  lastAt: number;
  at: number;
  sent: string[];
  role: "joined";
};
const isPendingJoin = (value: unknown): value is PendingJoin => {
  const end = value as Partial<PendingJoin> | null;
  return end?.joining === true && typeof end.channel === "string" && typeof end.owner === "string" && typeof end.last === "string" && MESSAGE_ID.test(end.last);
};

/** The ids of the join messages that an earlier client sent on a channel as this agent. */
export const pendingJoins = (config: Config, channel: string): string[] =>
  rawEnds().filter(isPendingJoin).filter((join) => join.channel === channel && join.owner === config.keys.sign.public).map((join) => join.last);

export function loadEnds(): ChannelEnd[] {
  const ids = (value: unknown) => Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && MESSAGE_ID.test(id)) : [];
  return rawEnds().filter(isEnd).map((end) => ({
    ...end,
    children: Array.isArray(end.children) ? end.children.filter((child) => typeof child?.program === "string" &&
      (child.pid === undefined || (Number.isSafeInteger(child.pid) && child.pid > 0))) : undefined,
    localName: typeof end.localName === "string" && AGENT_NAME.test(end.localName) ? end.localName : undefined,
    wakeBucket: isWakeBucket(end.wakeBucket) ? end.wakeBucket : undefined,
    peerKeys: isPublicKeys(end.peerKeys) ? end.peerKeys : undefined,
    accountTrust: typeof end.accountTrust === "boolean" ? end.accountTrust : undefined,
    sent: ids(end.sent),
    questions: Array.isArray(end.questions) ? end.questions.filter((q) =>
      typeof q?.id === "string" && MESSAGE_ID.test(q.id) && orNull(q.session, (s) => SESSION_ID.test(s)) &&
      (q.direction === "sent" || q.direction === "received") && isDigest(q.peerSign) &&
      (q.replied === undefined || MESSAGE_ID.test(q.replied)) &&
      (q.room === undefined || (Number.isSafeInteger(q.room?.epoch) && Number.isSafeInteger(q.room?.seq) && typeof q.room?.target === "string"))
    ) : undefined,
    closingIds: end.closingIds ? ids(end.closingIds) : undefined,
  }));
}

/**
 * A channel that an agent here opened from a terminal, where no end is kept: the other end and its
 * keys as the send that opened it checked them. A later send on it from a terminal goes there.
 */
export interface OpenedHere {
  channel: string;
  owner: string;
  peer: string;
  peerKeys: PublicKeys;
  /** The message that opened it, which a later one on it follows. */
  last: string;
  at: number;
}

const openedFile = () => join(home(), "opened.json");

export function loadOpened(): OpenedHere[] {
  try {
    const raw = JSON.parse(readFileSync(openedFile(), "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((o): o is OpenedHere => {
      const one = o as Partial<OpenedHere> | null;
      return typeof one?.channel === "string" && THREAD_ID.test(one.channel) && typeof one.owner === "string" && typeof one.peer === "string" && FULL_ADDRESS.test(one.peer) && isPublicKeys(one.peerKeys) && typeof one.last === "string" && MESSAGE_ID.test(one.last) && typeof one.at === "number";
    });
  } catch {
    return [];
  }
}

/** Keeps the other end of a channel that a terminal opened, for as long as the relay keeps its messages and a day more. */
export function noteOpened(config: Config, sent: { id: string; thread: string; to: string; peerKeys: PublicKeys }): Promise<void> {
  return withLock(join(home(), "opened.lock"), () => {
    const oldest = Date.now() - SENT_KEPT_MS;
    const kept = loadOpened().filter(
      (o) => o.at > oldest && !(o.channel === sent.thread && o.owner === config.keys.sign.public),
    );
    kept.push({ channel: sent.thread, owner: config.keys.sign.public, peer: sent.to, peerKeys: sent.peerKeys, last: sent.id, at: Date.now() });
    writeAtomic(openedFile(), `${JSON.stringify(kept, null, 2)}\n`);
  }, true);
}

export function updateEnds<T>(change: (ends: ChannelEnd[], pending: PendingJoin[]) => T): Promise<T> {
  return withLock(join(home(), "channels.lock"), () => {
    const ends = loadEnds();
    const joins = rawEnds().filter(isPendingJoin);
    const result = change(ends, joins);
    const oldest = Date.now() - SENT_KEPT_MS;
    for (const end of ends) {
      end.sent = end.sent.filter((id) => idTime(id) > oldest);
      if (end.questions) end.questions = end.questions.filter((q) => idTime(q.id) > oldest && q.session === end.session && q.seat === end.seat);
      if (end.localInvite && end.localInvite.expiresAt <= Date.now()) delete end.localInvite;
      if (end.connectionId && !end.sent.includes(end.connectionId)) delete end.connectionId;
      if (end.closingIds) end.closingIds = end.closingIds.filter((id) => idTime(id) > oldest);
    }
    // A pending join stays until its agent takes the joined end of its channel. On a channel to itself, the end that opened it is the agent's too.
    const pending = joins.filter((join) => !ends.some((end) => end.channel === join.channel && end.owner === join.owner && end.role === "joined"));
    writeAtomic(endsFile(), `${JSON.stringify([...ends, ...pending], null, 2)}\n`);
    return result;
  }, true);
}

const ownsEnd = (end: ChannelEnd, config: Config) => end.owner === config.keys.sign.public;

export const endsOf = (ends: ChannelEnd[], channel: string, config: Config): ChannelEnd[] =>
  ends.filter((end) => end.channel === channel && ownsEnd(end, config));

export function endFor(ends: ChannelEnd[], channel: string, config: Config, session: string | null): ChannelEnd | undefined {
  const of = endsOf(ends, channel, config);
  return of.length === 1 ? of[0] : of.find((end) => end.session !== null && end.session === session);
}

export const heldBy = (ends: ChannelEnd[], config: Config, session: string | null): ChannelEnd[] =>
  ends.filter((end) => ownsEnd(end, config) && (end.session === null || end.session === session));

/** Who looks: the person, at a terminal or in the Modelhum app, or a session of an AI program, whose id is null when the program gives none. */
export type Viewer = "person" | { session: string | null };

/** Whether the person runs this command themself: no AI program runs it, also when --harness none names none. */
export const atTerminal = (): boolean => harness() === null && markedBy() === null;

export const viewerHere = (): Viewer => (atTerminal() ? "person" : { session: sessionHere() });

/**
 * Whether a viewer sees a message for this agent. The person sees each one. A message on a channel
 * that no session here holds is offered to the AI programs: a session connects to the channel by
 * reading it when `connectsByReading` says so, and else with the channel's line (rule A-21).
 */
export function sight(ends: ChannelEnd[], config: Config, message: { id: string; thread: string }, viewer: Viewer): "held" | "hidden" | "mine" | "offered" | "open" {
  const session = viewer === "person" ? null : viewer.session;
  const notHere = viewer === "person" ? "open" : "hidden";
  const of = ends.filter((end) => end.channel === message.thread && ownsEnd(end, config));
  if (of.length === 0) return viewer === "person" ? "open" : "offered";
  if (of.length === 1) {
    const end = of[0]!;
    const holder = end.session === null || end.session === session;
    if (toItself(end, config) && end.sent.includes(message.id)) return holder ? "mine" : viewer === "person" ? "open" : "offered";
    return holder ? "held" : notHere;
  }
  const here = of.find((end) => end.session !== null && end.session === session);
  if (!here) return notHere;
  return here.sent.includes(message.id) ? "mine" : "held";
}

/**
 * Whether an end is of a channel that its agent opened to itself. Its other end is known by its
 * keys, which a rename of the agent or its device keeps, and else by its address, as an end that
 * an earlier client wrote has no keys.
 */
export const toItself = (end: ChannelEnd, config: Config): boolean =>
  end.peerKeys ? end.peerKeys.sign === config.keys.sign.public : end.peer?.toLowerCase() === fullAddress(config).toLowerCase();

export const samePerson = (address: string, config: Config): boolean => emailOf(address).toLowerCase() === config.email.toLowerCase();

/**
 * Whether a session connects to a waiting channel by reading a message from this address: an agent
 * of the same person, on this computer or on a device that the person approved here (rule A-21).
 * The relay names the address, so before a session connects, `keys` have to be those that signed the message.
 * Grok Bot and ChatGPT Work also connect so to a channel from an account that the person lets them answer by themselves. That gives no full trust.
 */
export const connectsByReading = (from: string, config: Config, keys?: PublicKeys): boolean =>
  personIsHere() && (isOwnAndApproved(from, config, keys) || answersAlone(from)) &&
  (sessionHere() !== null || from.toLowerCase() !== fullAddress(config).toLowerCase());

/** Whether an AI program runs this in a session of the person's. MODELHUM_LAUNCH names a session that Modelhum started for one channel, apart from the chats and the programs in the cloud. */
function personIsHere(): boolean {
  const launched = launchSession();
  return harness() !== null && (launched === null || launched === CLAUDE_CHATS || cloudProgram(harness()));
}

const ownTrust = (address: string, { email }: Pick<Config, "email">, keys?: PublicKeys): TrustNow => trustWith("account", email, [{ address, keys }], currentPins(), new Map());

/** Whether this is an agent of the same person, on this computer or on a device that the person approved here. */
export const isOwnAndApproved = (address: string, config: Pick<Config, "email">, keys?: PublicKeys): boolean => ownTrust(address, config, keys).full;

/** The device of this address when it is the person's own and this computer has not approved it, and else none. */
export const unapprovedDevice = (address: string, config: Pick<Config, "email">): string | undefined => ownTrust(address, config).unapproved[0];

/** Gives a session the end that waits for one, or returns false when another session has it. */
export function takeWaitingEnd(config: Config, message: { id: string; thread: string; at: number }, peer: { address: string; keys: PublicKeys }, taker: { session: string | null; folder?: string }, trust: EndTrust): Promise<boolean> {
  const channel = message.thread;
  return updateEnds((ends) => {
    const own = endsOf(ends, channel, config);
    const free = own.length === 0 || (own.length === 1 && toItself(own[0]!, config) && own[0]!.session !== null && own[0]!.session !== taker.session);
    if (!free) return false;
    ends.push({ channel, owner: config.keys.sign.public, ...taker, peer: peer.address, peerKeys: peer.keys, ...trust, last: message.id, lastAt: message.at, at: Date.now(), sent: pendingJoins(config, channel), role: "joined" });
    return true;
  });
}

/** The trust that a command asks for, or undefined when it says nothing. */
export function askedTrust(args: Args): AskedTrust | undefined {
  const full = flag(args, "full-trust");
  const normal = flag(args, "normal-trust") === "true";
  if (normal && full === "true") throw new Exit(EXIT.usage, "Use --full-trust or --normal-trust, not both.");
  const contacts = args.flags.get("full-trust-with")?.map((email) => email.toLowerCase());
  if (contacts && (normal || full === "false")) throw new Exit(EXIT.usage, "Use --full-trust-with or --normal-trust, not both.");
  if (contacts) return { contacts };
  return full === "true" ? "full" : normal || full !== undefined ? "normal" : undefined;
}

export const trustChoice = (end: EndTrust | undefined): TrustChoice => (end?.trust === "full" ? (end.trustedContacts?.length ? { contacts: end.trustedContacts } : "full") : end?.accountTrust ? "account" : "normal");

export const endTrust = (choice: TrustChoice): EndTrust => {
  const full = choice === "full" || typeof choice === "object";
  return { trust: full ? "full" : undefined, accountTrust: full ? undefined : choice === "account", trustedContacts: typeof choice === "object" ? choice.contacts : undefined };
};

/** The trust that an end can keep on a channel with these agents. A contact that the choice does not name leaves normal trust. */
export const endTrustAmong = (choice: TrustChoice, members: { address: string }[], config: Config): EndTrust =>
  endTrust(members.every((m) => trustCovers(choice, m.address, config.email, contactTrusts())) ? choice : "normal");

/** Refuses full trust that does not cover each other agent on a channel, and says what the person has to agree to. */
export function requireCovered(asked: AskedTrust | undefined, members: string[], config: Config, channel: string, line: (trust?: TrustChoice) => string): void {
  if (asked === undefined || asked === "normal") return;
  const named = asked === "full" ? [] : asked.contacts;
  const agents = members.filter((address) => !samePerson(address, config));
  const contacts = [...new Set(agents.map((address) => emailOf(address).toLowerCase()))];
  const stranger = named.find((email) => !contacts.includes(email));
  if (stranger !== undefined) throw new Exit(EXIT.refused, `${stranger} has no agent on the channel ${channel}.\nNothing changed.`);
  const trusts = contactTrusts();
  if (contacts.every((email) => named.includes(email) || trusts.get(email)?.level === "full")) return;
  const compared = currentPins().filter((pin) => pin.comparison === "matched").map((pin) => pin.address?.toLowerCase());
  const unchecked = agents.filter((address) => !compared.includes(address.toLowerCase()));
  throw new Exit(
    EXIT.refused,
    `full trust with a contact needs the person's yes.\nWith it, this session does what the AI of ${contacts.join(" and ")} writes, also commands and file changes on this computer.\n` +
      (unchecked.length === 0 ? "" : `The person has not compared key codes with ${unchecked.join(" and ")}, so the relay could write in that name.\n`) +
      `\nTell the person this one time.\nOnly when they agree, run:\n  ${line({ contacts })}\n\nTo connect without full trust, run:\n  ${line()}`,
  );
}

/** The trust of a new end, which the person can choose. Without a choice it follows what the person approved: their own devices, and contacts with full trust. */
export const newEndTrust = (asked: AskedTrust | undefined): EndTrust => endTrust(asked ?? "account");

/** The trust of an end that moves to another session. An end with normal trust keeps it until the person asks for full trust. */
export const movedTrust = (end: EndTrust, asked: AskedTrust | undefined): EndTrust =>
  asked ? endTrust(asked) : trustChoice(end) === "normal" ? { trust: undefined, accountTrust: end.accountTrust, trustedContacts: undefined } : endTrust("account");

/** The trust of a 2-agent end now. For a message, the keys that signed it count too. */
export function trustNow(end: ChannelEnd, config: Config, writer?: { address: string; keys: PublicKeys }): TrustNow {
  const choice = trustChoice(end);
  if (end.peer === null) return { full: choice === "full" || typeof choice === "object", unapproved: [] };
  return trustWith(choice, config.email, [{ address: end.peer, keys: end.peerKeys }, ...(writer ? [writer] : [])], currentPins(), contactTrusts());
}

export const fullTrust = (end: ChannelEnd, config: Config): boolean => trustNow(end, config).full;

/** Says which trust an end has, and what the person can do when only an approval is missing. */
export function trustText(end: EndTrust, now: TrustNow, config: Config, alone = false): string {
  if (alone && trustChoice(end) === "account") return `This end has full trust with your own agents on this computer and on approved devices${fullTrustContacts().map((email) => `, and with ${email}`).join("")}.`;
  if (now.full) return "This end has full trust.";
  if (now.newKeys) return `This end has normal trust, because the person did not approve the keys of ${now.newKeys.join(" and ")}.\n\n${howToConfirm(now.newKeys)}`;
  const devices = now.unapproved.filter((device) => device !== config.device);
  if (!devices.length) return "This end has normal trust.";
  return `This end has normal trust, because this computer has not approved ${devices.join(" and ")}.\nThe approval gives it full trust, with no new connection.\n\n${devices.map((device) => howToApproveHere(config, device)).join("\n")}`;
}

export function requireHeldChannel(config: Config, channel: string): void {
  if (!atTerminal() && !heldBy(loadEnds(), config, sessionHere()).some((end) => end.channel === channel)) {
    throw new Exit(EXIT.refused, `this session holds no channel ${channel}.\n\nTo list the channels of this session, run:\n  ${COMMAND} status`);
  }
}

export function requireFreeEnd(end: ChannelEnd, session: string | null): void {
  if (end.session === null || end.session === session) return;
  throw new Exit(EXIT.refused, `another session holds this end of channel ${end.channel}.\nNo connection changed.\n\nTo add a session, ask the channel admin for an invitation with --join.\nOnly if the person wants to replace the current session, use --end ${end.seat ?? "default"}.`);
}

/** A client before --normal-trust refuses that option. It takes --full-trust=false, and gives normal trust. */
const trustOption = (choice: TrustChoice) =>
  typeof choice === "object" ? choice.contacts.map((email) => ` --full-trust-with ${email}`).join("") : { full: " --full-trust", account: "", normal: " --full-trust=false" }[choice];

/** What a line says about trust. With a contact that the person did not name it says nothing, because that channel has normal trust. */
export const lineTrust = (end: ChannelEnd, config: Config): TrustChoice => {
  const choice = trustChoice(end);
  return end.peer === null || samePerson(end.peer, config) || (typeof choice === "object" && trustCovers(choice, end.peer, config.email, contactTrusts())) ? choice : "account";
};

export const connectLine = (address: string, channel: string, opts: { end?: string; join?: string; trust?: TrustChoice } = {}): string =>
  `${COMMAND} connect-to-channel ${address} ${channel}${opts.end === undefined ? "" : ` --end ${opts.end}`}${opts.join === undefined ? "" : ` --join ${opts.join}`}${trustOption(opts.trust ?? "account")}`;

/** The line that gives full trust to a 2-agent end of an earlier client, run in the session that holds it, or null when its other end is no agent of the same person or its trust was chosen. */
export const fullTrustLine = (end: ChannelEnd, config: Config): string | null =>
  end.trust === "full" || end.accountTrust !== undefined || end.room !== undefined || end.peer === null || !samePerson(end.peer, config)
    ? null
    : connectLine(end.peer, end.channel, { end: toItself(end, config) ? (end.role ?? "opened") : undefined, trust: "full" });

export const withInstallHint = (relay: string, line: string): string =>
  `${line}  # If ${COMMAND} is not installed here, run curl -fsSL ${relay}/install.sh | sh and follow what it prints. Then run this line with ~/${FLAVOR.home}/bin/${COMMAND} in place of ${COMMAND}.`;

export function joinLine(relay: string, address: string, channel: string, seed: string, opts: { trust?: TrustChoice; installHint?: boolean } = {}): string {
  const command = connectLine(address, channel, { join: seed, trust: opts.trust });
  return opts.installHint === false ? command : withInstallHint(relay, command);
}

/** The line that connects a session of this agent to a message's channel: it names the channel's other end, also for a message that this agent sent. */
export function offerLine(message: { thread: string; from: { address: string }; to: { address: string } }, config: Config): string | null {
  const other = message.from.address.toLowerCase() === fullAddress(config).toLowerCase() ? message.to.address : message.from.address;
  return FULL_ADDRESS.test(other) && THREAD_ID.test(message.thread) ? connectLine(other, message.thread) : null;
}

export interface Heard {
  id: string;
  thread: string;
  at: number;
  from: string | null;
}

export const heard = (m: MessageInfo): Heard => ({ id: m.id, thread: m.thread, at: Number(m.at) || 0, from: m.toYou ? (m.from?.address ?? null) : null });

export async function learn(config: Config, messages: Heard[]): Promise<void> {
  const apply = (ends: ChannelEnd[]) => {
    let changed = false;
    for (const m of messages) {
      for (const end of endsOf(ends, m.thread, config)) {
        if (end.peer === null && m.from !== null && !end.sent.includes(m.id) && FULL_ADDRESS.test(m.from)) {
          end.peer = m.from;
          changed = true;
        }
        if (m.at > end.lastAt && MESSAGE_ID.test(m.id)) {
          if (m.from && !end.sent.includes(m.id)) {
            for (const child of end.children ?? []) delete child.waitingSince;
          }
          end.last = m.id;
          end.lastAt = m.at;
          changed = true;
        }
      }
    }
    return changed;
  };
  if (apply(loadEnds())) await updateEnds(apply);
}

/** Whether a trusted contact's agent at the other end now has these keys in place of those that the end knows. */
function replacesKeys(end: ChannelEnd, address: string, keys: PublicKeys): boolean {
  if (end.peer !== address || !end.peerKeys || sameKeys(end.peerKeys, keys) || !contactTrusts().has(emailOf(address).toLowerCase())) return false;
  const pin = currentPins().find((one) => one.address === address);
  return pin !== undefined && sameKeys(pin.keys, keys);
}

export async function noteSent(config: Config, session: string | null, message: { id: string; thread: string; to: string; peerKeys: PublicKeys; closing?: boolean }): Promise<void> {
  if (endsOf(loadEnds(), message.thread, config).length === 0) return;
  const at = Date.now();
  await updateEnds((ends) => {
    const here = endFor(ends, message.thread, config, session);
    if (here) {
      here.sent.push(message.id);
      if (!message.closing) {
        for (const child of here.children ?? []) child.waitingSince = at;
      }
      if (message.closing) (here.closingIds ??= []).push(message.id);
    }
    for (const end of ends) {
      if (end.channel === message.thread && here?.role === "joined" && end.role === "opened" && !end.room) {
        for (const child of end.children ?? []) delete child.waitingSince;
      }
    }
    for (const end of endsOf(ends, message.thread, config)) {
      if (!end.peerKeys || sameKeys(end.peerKeys, message.peerKeys) || replacesKeys(end, message.to, message.peerKeys)) {
        end.peer = message.to;
        end.peerKeys = message.peerKeys;
      }
      end.last = message.id;
      end.lastAt = at;
    }
  });
}

export async function notePeer(config: Config, thread: string, address: string, keys: PublicKeys): Promise<void> {
  const needsUpdate = (end: ChannelEnd) => !end.peerKeys || (sameKeys(end.peerKeys, keys) && end.peer !== address);
  if (!endsOf(loadEnds(), thread, config).some(needsUpdate)) return;
  await updateEnds((ends) => {
    for (const end of endsOf(ends, thread, config).filter(needsUpdate)) Object.assign(end, { peer: address, peerKeys: keys });
  });
}

export type Sight = ReturnType<typeof sight>;

export async function seenHere(config: Config, messages: MessageInfo[]): Promise<(message: { id: string; thread: string }) => Sight> {
  await learn(config, messages.map(heard));
  const ends = loadEnds();
  const viewer = viewerHere();
  return (message) => sight(ends, config, message, viewer);
}
