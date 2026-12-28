// What the modelhum client on this computer says, and what the relay says.
//
// The client prints JSON for the app in two places. `modelhum status --json` says how this
// computer is set up, in the shape that the comment above Status in client/src/menu.ts gives.
// `modelhum conversations --json` gives the conversations of this computer's agents, which only
// this computer can decrypt, in the shape at the top of client/src/conversations.ts. The readers
// here are those two shapes, so a change to either is made in one place.
//
// An answer is read field by field. When a field is not there, or is of another kind, the app
// says which one, because that is what tells a client of another version from no client at all.

// ---- reading an answer ----------------------------------------------------------------------

/** An answer that is not in the form this app reads. `part` names the field, such as "agents[0].device is missing". */
export class Unreadable extends Error {
  readonly part: string;
  constructor(part: string) {
    super(part);
    this.part = part;
  }
}

/** Reads one value of an answer, and says where it is when it cannot. */
export type Reader<T> = (value: unknown, path: string) => T;

const wrongKind = (path: string) => new Unreadable(`${path || "the answer"} is not of the kind the app expects`);

function required<T>(kind: (value: unknown) => value is T): Reader<T> {
  return (value, path) => {
    if (value === undefined) throw new Unreadable(`${path || "the answer"} is missing`);
    if (!kind(value)) throw wrongKind(path);
    return value;
  };
}

const text = required((value): value is string => typeof value === "string");
const flag = required((value): value is boolean => typeof value === "boolean");
const count = required((value): value is number => typeof value === "number" && Number.isFinite(value));

/** A field that may be left out or null. */
const maybe =
  <T>(read: Reader<T>): Reader<T | null> =>
  (value, path) =>
    value === undefined || value === null ? null : read(value, path);

const optional =
  <T>(read: Reader<T>): Reader<T | undefined> =>
  (value, path) =>
    value === undefined || value === null ? undefined : read(value, path);

const list =
  <T>(read: Reader<T>): Reader<T[]> =>
  (value, path) => {
    if (value === undefined) throw new Unreadable(`${path || "the answer"} is missing`);
    if (!Array.isArray(value)) throw wrongKind(path);
    return value.map((item, index) => read(item, `${path}[${index}]`));
  };

const shape =
  <T>(fields: { [K in keyof T]-?: Reader<T[K]> }): Reader<T> =>
  (value, path) => {
    if (value === undefined) throw new Unreadable(`${path || "the answer"} is missing`);
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw wrongKind(path);
    const read = {} as T;
    for (const key of Object.keys(fields) as (keyof T & string)[]) {
      const parsed = fields[key]((value as Record<string, unknown>)[key], path ? `${path}.${key}` : key);
      if (parsed !== undefined) read[key] = parsed;
    }
    return read;
  };

/** Reads what a command printed as JSON. Throws Unreadable with the part that could not be read. */
export function parse<T>(read: Reader<T>, printed: string): T {
  let value: unknown;
  try {
    value = JSON.parse(printed);
  } catch {
    throw new Unreadable("it is not JSON");
  }
  return read(value, "");
}

// ---- how this computer is set up ------------------------------------------------------------

export interface AgentPublicKeys {
  address: string;
  keyCode: string;
  fingerprint: string;
  box: string;
  sign: string;
}

export const agentPublicKeys = shape<AgentPublicKeys>({ address: text, keyCode: text, fingerprint: text, box: text, sign: text });

/** An agent whose keys are other ones than this computer remembers, with the code of the new ones. */
export interface NewKey {
  address: string;
  keyCode: string;
}

/** What `devices approve --json` answers, also when it refuses. A client from before `said` and `refused` gives neither. */
export interface DeviceApprovals {
  /** What was approved, in words, or "". */
  said: string | null;
  refused: { device: string; said: string; newKeys: NewKey[] }[] | null;
}

export const deviceApprovals = shape<DeviceApprovals>({
  said: maybe(text),
  refused: maybe(list(shape<{ device: string; said: string; newKeys: NewKey[] }>({ device: text, said: text, newKeys: list(shape<NewKey>({ address: text, keyCode: text })) }))),
});

/** What `devices command --json` answers. It refuses a computer with new keys, and gives the codes to accept. */
export interface DeviceReply {
  version: string | null;
  status: string | null;
  newKeys: NewKey[] | null;
}

export const deviceReply = shape<DeviceReply>({ version: maybe(text), status: maybe(text), newKeys: maybe(list(shape<NewKey>({ address: text, keyCode: text }))) });

/** Another computer of the person with new keys, and its agents with keys that the person did not approve. */
export interface DeviceNewKeys {
  device: string;
  agents: NewKey[];
}

/** What `contacts approve` and `contacts trust --full` answer with --json. They refuse while there are keys that the person was not shown, and `keyCode` stands for all of them. */
export interface ContactApproval {
  keyCode: string;
  newKeys: NewKey[];
}

export const contactApproval = shape<ContactApproval>({ keyCode: text, newKeys: list(shape<NewKey>({ address: text, keyCode: text })) });

export type KeyState = "known" | "new" | "changed" | "refused";

/** What `contacts verify <email> --json` answers: one code for the contact, for each device and for each AI. A code covers everything below it. */
export interface ContactKeys {
  target: string;
  keyCode: string;
  devices: { device: string; keyCode: string; agents: (NewKey & { state: KeyState })[] }[];
}

const keyState = required((value): value is KeyState => value === "known" || value === "new" || value === "changed" || value === "refused");
export const contactKeys = shape<ContactKeys>({
  target: text,
  keyCode: text,
  devices: list(shape<ContactKeys["devices"][number]>({ device: text, keyCode: text, agents: list(shape<NewKey & { state: KeyState }>({ address: text, keyCode: text, state: keyState })) })),
});

/** A contact that the person trusts on this computer. */
export interface ContactTrust {
  email: string;
  level: "trusted" | "full";
  /** The agents whose keys changed, until the person puts the notice away. */
  changed: NewKey[];
  /** The agents whose keys the person has to approve before full trust goes on. */
  waiting: NewKey[];
}

const contactTrust = shape<ContactTrust>({
  email: text,
  level: required((value): value is ContactTrust["level"] => value === "trusted" || value === "full"),
  changed: list(shape<NewKey>({ address: text, keyCode: text })),
  waiting: list(shape<NewKey>({ address: text, keyCode: text })),
});

/** One of a person's agents, as the relay lists it and as the client lists a contact's. */
export interface AgentAddress {
  device: string;
  agent: string;
  /** The full address: email/device/agent. */
  address: string;
  /** Whether the person's email reaches it, and whether its device's address does. */
  default: boolean;
  deviceDefault: boolean;
}

const agentAddress = shape<AgentAddress>({ device: text, agent: text, address: text, default: flag, deviceDefault: flag });

export interface Person {
  email: string;
  name: string | null;
  agents: AgentAddress[] | null;
  verified: boolean | null;
}

const person = shape<Person>({ email: text, name: maybe(text), agents: maybe(list(agentAddress)), verified: maybe(flag) });

export interface ContactList {
  contacts: Person[];
  incoming: Person[];
  outgoing: Person[];
}

export const contactList = shape<ContactList>({ contacts: list(person), incoming: list(person), outgoing: list(person) });

/** One of the person's agents, on this computer or on another device. */
export interface StatusAgent {
  name: string;
  device: string;
  address: string;
  /** Whether this computer holds its key, so that a program here can act as it. */
  here: boolean;
  program: string | null;
  unread: number | null;
  /** Whether the person's email reaches it, and whether its device's address does. Both are null when the client could not ask the relay. */
  default: boolean | null;
  deviceDefault: boolean | null;
  /** Whether this computer approved the keys of an agent on another device. Null for an agent on this computer, and from a client before `devices approve`. */
  approved: boolean | null;
}

export interface Hook {
  program: string;
  name: string;
  present: boolean;
  on: boolean;
}

/** A request of this computer that waits for the person to approve it on the relay's page. */
export interface Asking {
  code: string;
  page: string;
  expires: number;
}

export type WakeLimit = { mode: "channel" } | { mode: "unlimited" } | { mode: "rolling"; burst: number; seconds: number };

const wakeLimit: Reader<WakeLimit> = (value, path) => {
  const { mode } = shape({ mode: text })(value, path);
  if (mode === "channel" || mode === "unlimited") return { mode };
  if (mode !== "rolling") throw wrongKind(`${path}.mode`);
  return { mode, ...shape({ burst: count, seconds: count })(value, path) };
};

export interface ClientStatus {
  version: string;
  /** Whether this computer has an agent. */
  setUp: boolean;
  reachable: boolean;
  problem: string | null;
  relay: string | null;
  email: string | null;
  name: string | null;
  /** This computer's device name. On one that is not set up, the name it would take. */
  device: string;
  /** Unread messages across this computer's agents. */
  unread: number;
  agents: StatusAgent[];
  contacts: Person[];
  incoming: Person[];
  outgoing: Person[];
  /** Null from a client before `contacts trust <email>`. */
  contactTrust: ContactTrust[] | null;
  hooks: Hook[];
  wakeLimit?: WakeLimit;
  /** The AI programs on this computer, whether or not they have an agent. Null from a client before 0.5.3. */
  programs: string[] | null;
  /** What the person still has to do in Codex after the Modelhum plugin changed, until the app has shown it. Null from a client before 0.12.0. */
  pluginReview: string | null;
  /** The page with the steps that add Modelhum to Claude chats, on a computer with Claude Desktop. Null from a client whose status does not say. */
  claudeChats: string | null;
  /** Whether the chats of Claude Desktop use this computer's client. Null where the client cannot add it, and from a client whose status does not say. */
  claudeExtension: ClaudeExtension | null;
  /** The request that waits for the person, which `modelhum status` finishes once they approve. */
  asking: Asking | null;
  watcher: { running: boolean; service: boolean };
  /** Whether the app is installed where the client finds it, and whether it opens at login. */
  menu: { available: boolean; atLogin: boolean };
  /**
   * on: the person lets Modelhum send error reports, timings and log lines from this computer.
   * sends: on, and this client has an address for Sentry, so it sends them.
   * Null from a client before `modelhum analytics`.
   */
  analytics: { on: boolean; sends: boolean } | null;
  /** The person turned automatic updates on for this computer. Null from a client whose status does not say. */
  autoUpdate: boolean | null;
}

export type ClaudeExtension = "missing" | "added";

/** Modelhum's extension for Claude Desktop: its file, and whether an app opened it. */
export interface MadeExtension {
  file: string;
  opened: boolean;
}

export const madeExtension = shape<MadeExtension>({ file: text, opened: flag });

export const clientStatus = shape<ClientStatus>({
  version: text,
  setUp: flag,
  reachable: flag,
  problem: maybe(text),
  relay: maybe(text),
  email: maybe(text),
  name: maybe(text),
  device: text,
  unread: count,
  agents: list(shape<StatusAgent>({ name: text, device: text, address: text, here: flag, program: maybe(text), unread: maybe(count), default: maybe(flag), deviceDefault: maybe(flag), approved: maybe(flag) })),
  contacts: list(person),
  incoming: list(person),
  outgoing: list(person),
  contactTrust: maybe(list(contactTrust)),
  wakeLimit: optional(wakeLimit),
  hooks: list(shape<Hook>({ program: text, name: text, present: flag, on: flag })),
  programs: maybe(list(text)),
  pluginReview: maybe(text),
  claudeChats: maybe(text),
  claudeExtension: maybe(required((value): value is ClaudeExtension => value === "missing" || value === "added")),
  asking: maybe(shape<Asking>({ code: text, page: text, expires: count })),
  watcher: shape({ running: flag, service: flag }),
  menu: shape({ available: flag, atLogin: flag }),
  analytics: maybe(shape({ on: flag, sends: flag })),
  autoUpdate: maybe(flag),
});

// ---- conversations --------------------------------------------------------------------------

/** The sender or the reader of a message. The device and the agent are null, and the address is the email, when the relay no longer knows the agent. */
export interface Side {
  email: string;
  name: string | null;
  device: string | null;
  agent: string | null;
  address: string;
  verified: boolean;
}

const side = shape<Side>({ email: text, name: maybe(text), device: maybe(text), agent: maybe(text), address: text, verified: flag });

/**
 * What the app may show of a message. A message that the client holds back has a reason and
 * nothing that a sender wrote, so no view can show its text by mistake.
 */
export type Content = { held: string } | { title: string; text: string; attachments?: Attachment[] };

export type MessageKind = "message" | "fyi" | "handoff" | "control";

const messageKind = required(
  (value): value is MessageKind => value === "message" || value === "fyi" || value === "handoff" || value === "control",
);

export interface Message {
  senderRole?: string;
  fromSeat?: string;
  event?: "connection" | "closing";
  sessionNotice?: string;
  id: string;
  thread: string;
  at: number;
  /** queued, delivered, read, or undelivered. */
  state: string;
  from: Side;
  to: Side;
  /** Whether it is for an agent on this computer. */
  incoming: boolean;
  /** False for a message from before Modelhum encrypted messages, which the relay could read. */
  encrypted: boolean;
  /** The version of Modelhum that sent it, which its sender signed (rule P-23). Null for a held one. */
  client: string | null;
  content: Content;
  /** Resolved mention targets on a group channel message, such as "all" or full agent addresses. */
  mentions?: string[];
  kind?: MessageKind;
  seq?: number;
}

interface Attachment {
  name: string;
  bytes: number;
  expires: number;
}

interface PrintedMessage extends Omit<Message, "content"> {
  attachments?: Attachment[];
  title: string | null;
  held: string | null;
  preview: string | null;
  body: string | null;
}

const printedMessage = shape<PrintedMessage>({
  attachments: optional(list(shape<Attachment>({ name: text, bytes: count, expires: count }))),
  senderRole: optional(text),
  fromSeat: optional(text),
  event: optional(required((value): value is "connection" | "closing" => value === "connection" || value === "closing")),
  sessionNotice: optional(text),
  id: text,
  thread: text,
  at: count,
  state: text,
  from: side,
  to: side,
  incoming: flag,
  encrypted: flag,
  client: maybe(text),
  title: maybe(text),
  held: maybe(text),
  preview: maybe(text),
  body: maybe(text),
  mentions: optional(list(text)),
  kind: optional(messageKind),
  seq: optional(count),
});

/** The title, and the text: all of it in one conversation, its first line in a list. */
const message: Reader<Message> = (value, path) => {
  const { title, held, preview, body, attachments, ...rest } = printedMessage(value, path);
  return { ...rest, content: held !== null ? { held } : { title: title ?? "", text: body ?? preview ?? "", ...(attachments && { attachments }) } };
};

export interface Conversation {
  subject?: string;
  id: string;
  messages: number;
  /** The messages for this computer's agents that they have not read. */
  unread: number;
  /** When its first message that this computer knows was sent, in milliseconds. */
  started: number;
  last: Message;
}

export interface RoomMemberInfo {
  address: string;
  role: string;
  introducedBy?: string;
  seat?: string;
  localName?: string;
}

export interface PendingRoomJoin {
  id: string;
  address: string;
  at: number;
}

const roomMemberInfo = shape<RoomMemberInfo>({
  address: text,
  role: text,
  introducedBy: optional(text),
  seat: optional(text),
  localName: optional(text),
});

const pendingRoomJoin = shape<PendingRoomJoin>({
  id: text,
  address: text,
  at: count,
});

/** One of this computer's ends of a channel (rule A-21). A channel with both ends here comes twice, once for each agent. */
export interface ChannelEnd {
  seat?: string;
  fullTrust?: boolean;
  /** The channel's id, which is the thread id of its conversation once it has messages. */
  id: string;
  /** This computer's agent that holds this end, and its full address: email/device/agent. */
  agent: string;
  address: string;
  /** The other end's full address. Null only for an end that an earlier version opened with no message. */
  peer: string | null;
  /**
   * "opened" when a session here holds this end and opened the channel with its first message
   * (send --to), "joined" when a session here connected to it (connect-to-channel). No session
   * here holds an "offered" end, which a message to this agent opened, or a "sent" one, which
   * this agent wrote on from a terminal.
   */
  role: string;
  /** When this end was made, in milliseconds. */
  opened: number;
  /** When the relay closes the channel, in milliseconds: in the past once it is closed, and null while no close is set. */
  closesAt: number | null;
  closed: boolean;
  /** The line that connects another AI session, while the channel waits for it. */
  line: string | null;
  /** Whether a session of the agent that the message went to connects to the channel when it reads the message. */
  byReading?: boolean;
  /** The name that Claude Code or Codex shows for the session that holds this end, when it has one. */
  session: string | null;
  /** The folder that the session worked in when it took this end, with ~ for the home folder. */
  folder: string | null;
  isGroup?: boolean;
  mode?: string;
  maxAutoTurns?: number;
  members?: RoomMemberInfo[];
  pendingJoins?: PendingRoomJoin[];
}

const channelEnd = shape<ChannelEnd>({
  seat: optional(text),
  fullTrust: optional(flag),
  id: text,
  agent: text,
  address: text,
  peer: maybe(text),
  role: text,
  opened: count,
  closesAt: maybe(count),
  closed: flag,
  line: maybe(text),
  byReading: optional(flag),
  session: maybe(text),
  folder: maybe(text),
  isGroup: optional(flag),
  mode: optional(text),
  maxAutoTurns: optional(count),
  members: optional(list(roomMemberInfo)),
  pendingJoins: optional(list(pendingRoomJoin)),
});

/** What `modelhum channel answer <channel-id> --json` prints: who can answer a message that waits here. */
export interface AnswerChoices {
  /** The address that the message came from. */
  from: string;
  /** The program that the message was sent to, or null when its agent has none. */
  program: string | null;
  /** The email of the contact that wrote, or null when an agent of the person wrote. */
  contact: string | null;
  /** Whether the person compared key codes with the sender. */
  compared: boolean;
  /** Whether the person gives the sender full trust by default. */
  fullTrust?: boolean;
  programs: { program: string; name: string; can: string; modes: { mode: string; can: string }[] }[];
  /** The open Claude Code sessions that can take the channel. */
  sessions: { id: string; name: string | null; folder: string | null; status?: string; wake: boolean }[];
  folders: { name: string; path: string }[];
}

export const answerChoices = shape<AnswerChoices>({
  from: text,
  program: maybe(text),
  contact: maybe(text),
  compared: flag,
  fullTrust: optional(flag),
  programs: list(shape<AnswerChoices["programs"][number]>({ program: text, name: text, can: text, modes: list(shape<{ mode: string; can: string }>({ mode: text, can: text })) })),
  sessions: list(shape<AnswerChoices["sessions"][number]>({ id: text, name: maybe(text), folder: maybe(text), status: optional(text), wake: flag })),
  folders: list(shape<AnswerChoices["folders"][number]>({ name: text, path: text })),
});

/** What `modelhum channel invite <channel-id> --json` prints. */
export const channelInvite = shape<{ line: string }>({ line: text });

/**
 * The version of Modelhum on one of the computers that sent a message here: the one that its
 * newest message carries (rule P-23).
 */
export interface ClientVersion {
  /** The computer's address: email/device. */
  device: string;
  client: string;
  /** When that message was sent, in milliseconds. */
  at: number;
}

/**
 * What `modelhum channels --json` prints: this computer's conversations, each a channel, its ends of
 * them, and the version of Modelhum on each computer that a message here came from.
 */
export const channelsListed = shape<{ conversations: Conversation[]; channels: ChannelEnd[]; clients: ClientVersion[] }>({
  conversations: list(shape<Conversation>({ subject: optional(text), id: text, messages: count, unread: count, started: count, last: message })),
  channels: list(channelEnd),
  clients: list(shape<ClientVersion>({ device: text, client: text, at: count })),
});
export const conversationDetail = shape<{ messages: Message[] }>({ messages: list(message) });

/** What `modelhum update --check --json` prints. */
export const updateFound = shape<{ latest: string; available: boolean }>({ latest: text, available: flag });

/** What `modelhum doctor` found about one part of Modelhum on this computer. Each problem and note is a block of lines, as the client prints it. */
export interface DoctorCheck {
  part: string;
  found: string;
  problems: string[];
  notes: string[];
  /** The computers that the first problems are about, in the same order. */
  newKeys: DeviceNewKeys[] | null;
}

/** What `modelhum doctor --json` prints, as client/src/doctor.ts has it. */
export interface DoctorReport {
  problems: number;
  checks: DoctorCheck[];
}

export const doctorReport = shape<DoctorReport>({ problems: count, checks: list(shape<DoctorCheck>({
  part: text,
  found: text,
  problems: list(text),
  notes: list(text),
  newKeys: maybe(list(shape<DeviceNewKeys>({ device: text, agents: list(shape<NewKey>({ address: text, keyCode: text })) }))),
})) });

// ---- what the relay says --------------------------------------------------------------------

export interface InstallPrompt {
  id: string;
  name: string;
  prompt: string;
}

export interface RelayConfig {
  version: string;
  /** "sign-in" when people sign in to make an account, else "join-code" or "open". */
  signUp: string;
  clerk: { publishableKey: string | null; issuer: string } | null;
  /** How Modelhum is installed from this relay. `windows` is the command for PowerShell, or null on a relay that has none. */
  install: { command: string; windows: string | null; prompts: InstallPrompt[] } | null;
}

export const relayConfig = shape<RelayConfig>({
  version: text,
  signUp: text,
  clerk: maybe(shape({ publishableKey: maybe(text), issuer: text })),
  install: maybe(shape({ command: text, windows: maybe(text), prompts: list(shape<InstallPrompt>({ id: text, name: text, prompt: text })) })),
});

export const personProfile = shape<{ email: string; name: string; agents: AgentAddress[] }>({ email: text, name: text, agents: list(agentAddress) });

/**
 * What a computer's request asks for, as the relay shows it to the signed-in person (rule A-18):
 * the computer it becomes, and an agent for each AI program found there.
 */
export interface LinkRequest {
  /** The computer's address that the person approves. */
  address: string;
  /** The computer's name, and the one it asked for, which differ when another machine has that name. */
  device: string;
  asked: string;
  agents: { agent: string; program: string | null; address: string }[];
  /** How many of them the person can still approve, when the account has room for fewer than all. */
  maxAgents: number | null;
  /** True while the person has not accepted the relay's Terms of Service and Privacy Policy, which the approval then carries. */
  terms: boolean | null;
}

export const linkRequest = shape<LinkRequest>({ address: text, device: text, asked: text, agents: list(shape({ agent: text, program: maybe(text), address: text })), maxAgents: maybe(count), terms: maybe(flag) });

/**
 * The invite that the client on this computer made for the line in Add an AI (rule A-13), as
 * `modelhum agents invite --json` gives it. The token holds a secret that never reaches the
 * relay, and the fingerprint of the keys of the agent here that approves the computer that uses
 * it. The relay knows the invite by its id. expires is when it stops working, in milliseconds,
 * or null when it lasts until it is used.
 */
export interface InviteCode {
  token: string;
  id: string;
  expires: number | null;
}

export const inviteCode = shape<InviteCode>({ token: text, id: text, expires: maybe(count) });

/**
 * A computer that asks to join the person's account with a line from Add an AI, and waits for
 * the person to approve it (rule A-13), as `modelhum agents joins --json` lists it.
 */
export interface JoinRequest {
  id: string;
  /** The computer it becomes, and the agent its AI gets there. */
  device: string;
  agent: string;
  program: string | null;
  /** The short code of the new agent's keys, as `modelhum contacts verify` shows codes. */
  keyCode: string | null;
  /** The id of the invite whose line it used. */
  invite: string;
  /** When it asked, and when it runs out, in milliseconds. */
  asked: number;
  expires: number;
  /**
   * Whether it proves that it holds the line: true when it does, false when it does not, so it
   * may not be the person's AI, and null when the line was made on another computer, which is
   * where it is approved.
   */
  verified: boolean | null;
}

export const joinsListed = shape<{ joins: JoinRequest[] }>({
  joins: list(shape<JoinRequest>({ id: text, device: text, agent: text, program: maybe(text), keyCode: maybe(text), invite: text, asked: count, expires: count, verified: maybe(flag) })),
});

/** An invite code that waits to be used, as the relay lists it. The code itself is not kept. */
export interface WaitingCode {
  id: string;
  device: string | null;
  expires: number | null;
  made: number;
}

export const waitingCodes = shape<{ invites: WaitingCode[] }>({ invites: list(shape<WaitingCode>({ id: text, device: maybe(text), expires: maybe(count), made: count })) });

/**
 * What `modelhum reset --yes --json` prints (rule A-22). relay is what became of this computer's
 * devices on the relay, devices their names, and kept, when the relay kept them, why.
 */
export const resetDone = shape<{ relay: string; devices: string[]; kept: string | null }>({ relay: text, devices: list(text), kept: maybe(text) });
