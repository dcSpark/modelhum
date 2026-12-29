// What the app knows and how it finds out.
//
// Two sources. The modelhum client on this computer, for what lives here: its device, the agents
// that are set up on it, the hooks, the watcher, their channels, and their conversations. Only
// this computer holds the keys that open their messages, so the relay has no text to give (rule P-13
// in spec/privacy.md). types.ts has what the client says. And the relay, asked as the person who
// is signed in: their contacts, and their agents on every device. Changes that touch this
// machine go through the client, so its rules stay in one place.
//
// Nothing here draws, and nothing here knows the program around the window: that is Backend. So
// the tests run this file as it is, in Node, with a stand-in for that program.

import { deviceAnswer } from "../../client/src/device-answers.ts";
import { displayName } from "../../client/src/display-name.ts";
import { isNewerBuild } from "../../client/src/version.ts";
import { CODEX_HOOK_REVIEW } from "../../client/src/codex-hook-review.ts";
import type { AppEvent, Backend, Launch, Output, Platform, Tray, TrayDot, TrayRow } from "./backend.ts";
import { ClerkSignIn } from "./signin.ts";
import {
  agentPublicKeys,
  answerChoices,
  type AnswerChoices,
  channelInvite,
  clientStatus,
  contactList,
  channelsListed,
  conversationDetail,
  contactApproval,
  contactKeys,
  deviceApprovals,
  deviceReply,
  inviteCode,
  joinsListed,
  linkRequest,
  madeExtension,
  parse,
  personProfile,
  relayConfig,
  resetDone,
  Unreadable,
  updateFound,
  doctorReport,
  waitingCodes,
  type AgentAddress,
  type ClientStatus,
  type ContactList,
  type ContactApproval,
  type ContactKeys,
  type ContactTrust,
  type ChannelEnd,
  type ClientVersion,
  type Conversation,
  type DeviceApprovals,
  type DeviceNewKeys,
  type DeviceReply,
  type DoctorReport,
  type Hook,
  type InviteCode,
  type JoinRequest,
  type LinkRequest,
  type MadeExtension,
  type Message,
  type NewKey,
  type PendingRoomJoin,
  type Person,
  type Reader,
  type RelayConfig,
  type Side,
  type WaitingCode,
  type WakeLimit,
} from "./types.ts";
import { COMMAND, FLAVOR, flavorNamed, type Flavor } from "../../client/src/flavor.ts";
import { CLOUD_PROGRAMS, cloudDevice, isCloudProgram, type CloudProgram } from "../../relay/src/cloud.ts";
import { EQUIPPED_PROGRAMS, LOCAL_PROGRAMS } from "../../relay/src/programs.ts";

// ---- words ----------------------------------------------------------------------------------

/** The programs Modelhum installs its skill for, and what people call them. */
export const PROGRAMS: { id: string; name: string }[] = EQUIPPED_PROGRAMS.map(({ id, name }) => ({ id, name }));

export function programName(id: string | null | undefined): string | null {
  if (!id) return null;
  if (isCloudProgram(id)) return CLOUD_PROGRAMS[id];
  return LOCAL_PROGRAMS.find((program) => program.id === id)?.name ?? id;
}

/**
 * What an AI is called: its program, or, for one the relay lists without its program, the
 * program its name is, else the name itself. An agent named claude on another device is Claude Code.
 */
export const aiName = (program: string | null, agent: string): string => programName(program || agent) ?? agent;

/** "Claude Code", "Claude Code and Codex", "Claude Code, Codex and Hermes". */
export const spoken = (names: string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** "1 AI", "3 AIs". */
export const ais = (count: number): string => `${count} AI${count === 1 ? "" : "s"}`;

/** What the computer the app runs on is called: "this Mac", "this PC", or "this computer". */
export function here(platform: Platform, capital = false): string {
  const noun = platform === "macos" ? "Mac" : platform === "windows" ? "PC" : "computer";
  return `${capital ? "This" : "this"} ${noun}`;
}

/** What a person types to run the client, as the installer puts it. */
export const CLIENT = `~/${FLAVOR.home}/bin/${COMMAND}`;

/**
 * Whether the version `version` of Modelhum is older than `than`. A build from source ("dev")
 * is older than nothing, and nothing is older than it.
 */
export function isOlder(version: string, than: string): boolean {
  const parts = (v: string): number[] | null => {
    const numbers = (v.split("-")[0] ?? "").split(".");
    return numbers.length === 3 && numbers.every((n) => /^\d+$/.test(n)) ? numbers.map(Number) : null;
  };
  const [a, b] = [parts(version), parts(than)];
  if (a === null || b === null) return false;
  for (let at = 0; at < 3; at++) if (a[at] !== b[at]) return a[at]! < b[at]!;
  return false;
}

/**
 * What the app says of the version of Modelhum on a computer (rule P-23). `version` is null when no
 * message from that computer opened here, and `mine` is the version on the computer the app runs
 * on, to compare with. `label` is the version, or that it is not known. `words` is all of it in
 * one line: "Modelhum 0.11.0", "Modelhum 0.9.9, older", or that it is not known. `help` is what the
 * person reads on hover.
 */
export function versionSaid(version: string | null, mine: string | null, platform: Platform): { label: string; words: string; older: boolean; help: string } {
  if (version === null) {
    const label = "Modelhum version not known";
    return { label, words: label, older: false, help: `It shows once a message from this computer opens on ${here(platform)}.` };
  }
  const label = `Modelhum ${version}`;
  const older = mine !== null && isOlder(version, mine);
  if (!older) return { label, words: label, older, help: `The newest message from this computer came from Modelhum ${version}.` };
  return { label, words: `${label}, older`, older, help: `The newest message from this computer came from Modelhum ${version}. ${here(platform, true)} has Modelhum ${mine}.` };
}

// ---- what the client says when it gives no answer --------------------------------------------

/**
 * Why the client gave no answer that the app can use. The three are told apart because the
 * person does something different about each.
 */
export type ClientProblem =
  | { kind: "notInstalled" }
  /** The client ran and refused, and this is what it said. */
  | { kind: "refused"; said: string }
  /** The client answered, and not in the form this app reads. `what` names the part. */
  | { kind: "unreadable"; what: string };

export function problemText(problem: ClientProblem, platform: Platform): string {
  switch (problem.kind) {
    case "notInstalled":
      return `The ${COMMAND} client is not installed on ${here(platform)}. Open My Devices for the install command.`;
    case "refused":
      return problem.said;
    case "unreadable":
      return `This app could not read what the ${COMMAND} client on ${here(platform)} answered: ${problem.what}. The app and the client are probably of different versions. Updating Modelhum brings both to the same one.`;
  }
}

/** What went wrong, as the client said it, without its own name in front, or that there is no client to run. */
export function complaint(result: Output, platform: Platform): string {
  if (!result.launched) return problemText({ kind: "notInstalled" }, platform);
  let line = (result.err === "" ? result.out : result.err).trim();
  if (line.startsWith(`${COMMAND}: `)) line = line.slice(`${COMMAND}: `.length);
  return line.slice(0, 1).toUpperCase() + line.slice(1);
}

// ---- what the window shows --------------------------------------------------------------------

/** What the window shows. */
export type Section = "welcome" | "how" | "faq" | "channels" | "devices" | "people" | "settings" | "doctor" | "account";

/**
 * The screens that another screen opens, as a view pushed on a navigation stack, each with the
 * screen that its Back control goes to. The sidebar does not list them, and marks the screen that
 * they go back to.
 */
const BACK_TO = { faq: "welcome", doctor: "settings", account: "settings" } as const satisfies Partial<Record<Section, Section>>;
const pushed = (section: Section): section is keyof typeof BACK_TO => Object.hasOwn(BACK_TO, section);
/** A screen that the sidebar lists. */
export type Listed = Exclude<Section, keyof typeof BACK_TO>;
/** The screen that a pushed screen goes back to, and null for a screen that the sidebar lists. */
export const backTo = (section: Section): Listed | null => (pushed(section) ? BACK_TO[section] : null);

export const SECTIONS: { id: Listed; title: string }[] = [
  { id: "welcome", title: "Welcome" },
  { id: "how", title: "How To Use It" },
  { id: "channels", title: "Channels" },
  { id: "devices", title: "My Devices" },
  { id: "people", title: "Contacts" },
  { id: "settings", title: "Settings" },
];
const isSection = (name: string | null): name is Section => SECTIONS.some((section) => section.id === name);
/** The channel that a click on its notification opens, from "channels/thr_…". */
const channelShown = (section: string | null): string | null => /^channels\/(thr_[0-9A-Z]{26})$/.exec(section ?? "")?.[1] ?? null;

/** An agent as Devices lists it. */
export interface AgentRow {
  device: string;
  name: string;
  address: string;
  /** Whether this computer holds its key, so that a program here can act as it. */
  here: boolean;
  program: string | null;
  unread: number | null;
  /** Whether the person's email reaches it, and whether its device's address does. Both are null when the relay could not be asked. */
  default: boolean | null;
  deviceDefault: boolean | null;
  /** Whether this computer approved its keys. Null for an agent on this computer, and when the client did not say. */
  approved: boolean | null;
}

/** How the client's commands name an agent on any device. */
export const onDevice = (agent: { device: string; name: string }): string => `${agent.device}/${agent.name}`;

/** A contact that the person wants to give full trust, with keys that they did not approve. */
export interface ContactNewKeys extends ContactApproval {
  email: string;
}

/** A device with its agents, as Devices lists them. */
export interface DeviceGroup {
  name: string;
  /** Whether it is this computer, which is so once this computer holds an agent on it. */
  thisComputer: boolean;
  /** Whether this computer approved every agent of another computer. Null for this computer, without an agent here, and when the client did not say. */
  approval: "approved" | "notApproved" | null;
  /** The program of a device in the cloud. It has no watcher, so no other computer can ask it for its version or to update. */
  cloud: CloudProgram | null;
  /** Whether it is a Grok Bot that the relay does not start when a message arrives, because the Bot registered no webhook. */
  noNotices: boolean;
  agents: AgentRow[];
}

/** A machine's request on show for the person to approve, with the AIs they have ticked: this computer's, or another one's that the person entered the code of. */
export interface PendingApproval {
  code: string;
  request: LinkRequest;
  ticked: string[];
  thisComputer: boolean;
  /** The person ticked that they accept the relay's Terms of Service and Privacy Policy. */
  acceptsTerms: boolean;
  /** The person's choice for analytics on the computer that asks. It starts off. */
  analytics: boolean;
}

/** How many AIs of a request the person can approve: all of them, unless the account has room for fewer. */
export const selectionLimit = (request: LinkRequest): number => request.maxAgents ?? request.agents.length;

/** Whether the request on show can be approved as it is ticked: with one AI at least, and no more than there is room for. */
export const owesTerms = (pending: PendingApproval): boolean => pending.request.terms === true && !pending.acceptsTerms;

export const canApprove = (pending: PendingApproval): boolean => pending.ticked.length > 0 && pending.ticked.length <= selectionLimit(pending.request) && !owesTerms(pending);

/**
 * What Devices shows over itself. One at a time, so two can never be on show together.
 * addDevice: how another computer joins. approve: another computer's request, whose code the
 * person entered. addAI: the line that gives any AI the skill and its own agent.
 */
export type DevicesSheet = "addDevice" | "approve" | "addAI";

/** A step of the setup screen, in the order of the relay's page. */
export type OnboardingStep = "signIn" | "thisComputer" | "otherComputers" | "people";
export type StepState = "done" | "current" | "later";

export function stepTitle(step: OnboardingStep, platform: Platform): string {
  switch (step) {
    case "signIn":
      return "Sign in";
    case "thisComputer":
      return `Set up ${here(platform)}`;
    case "otherComputers":
      return "Your other computers";
    case "people":
      return "Contacts";
  }
}

export function stepOptional(step: OnboardingStep): boolean {
  return step === "otherComputers" || step === "people";
}

export type SetupPhase = "preparing" | "finishing" | "browser";

/** Where the app stands with a newer release. */
export type UpdateState =
  /** Nobody has looked yet. */
  | { kind: "unknown" }
  | { kind: "checking" }
  /** This computer has the latest release, whose version this is, or something newer. */
  | { kind: "current"; latest: string }
  /** A newer release is out. */
  | { kind: "available"; latest: string }
  | { kind: "installing"; latest: string }
  /** The app was updated, and reopens. */
  | { kind: "installed"; latest: string }
  | { kind: "failed"; why: string };

/** What the doctor of the modelhum client found on this computer, as the Doctor screen shows it. */
export type DoctorState = { kind: "unknown" } | { kind: "checking" } | { kind: "done"; report: DoctorReport } | { kind: "failed"; why: string };

/** A line of a block that the doctor prints: text, a choice, or a command to type, which can belong to the choice above it. */
export type DoctorLine = { kind: "text" | "choice"; text: string } | { kind: "command"; text: string; underChoice: boolean };

/**
 * A block that the doctor prints, as its paragraphs. In the client's terminal format, a line that
 * starts with two spaces is a command to type, and one that starts with "- " is a choice.
 */
export function doctorParagraphs(block: string): DoctorLine[][] {
  return block.split(/\n{2,}/).map((paragraph) => {
    let underChoice = false;
    return paragraph.split("\n").map((line): DoctorLine => {
      if (line.startsWith("  ")) return { kind: "command", text: line.trim(), underChoice };
      if (!line.startsWith("- ")) return { kind: "text", text: line };
      underChoice = true;
      return { kind: "choice", text: line.slice(2) };
    });
  });
}

/** The feedback form while it is open: what the person typed, and where its send stands. */
export interface FeedbackForm {
  message: string;
  email: string;
  stage: { kind: "writing" } | { kind: "sending" } | { kind: "sent" } | { kind: "failed"; why: string };
}

/** The state in a few words, for the tests. */
export function updateSummary(state: UpdateState): string {
  switch (state.kind) {
    case "unknown":
    case "checking":
      return state.kind;
    case "failed":
      return `failed: ${state.why}`;
    default:
      return `${state.kind} ${state.latest}`;
  }
}

/**
 * Who a conversation is with: the other person, or between which of the person's own agents.
 * The test state reads this one, with each agent's device.
 */
export function counterpart(message: Message): string {
  const agentOnDevice = (side: Side) => (side.device && side.agent ? `${side.device}/${side.agent}` : "an agent that was removed");
  if (message.from.email === message.to.email) return `${agentOnDevice(message.from)} and ${agentOnDevice(message.to)}`;
  const other = message.incoming ? message.from : message.to;
  return other.name ? other.name : other.email;
}

/** An agent of the person's own by the AI it is, with its device when the other side is on another one. */
export function ownAgent(side: Side, withDevice: boolean): string {
  if (side.agent === null) return "a removed agent";
  const ai = aiName(null, side.agent);
  return withDevice ? `${ai} on ${side.device ?? ""}` : ai;
}

/**
 * One line of "Who your addresses reach": a shorter address of the person's, the AI it reaches,
 * and the AIs that it could reach instead (rules A-4 and A-7). `reaches` is empty while the relay
 * could not be asked, and `choices` while there is nothing to choose.
 */
export interface Route {
  address: string;
  reaches: string;
  current: AgentRow | null;
  choices: AgentRow[];
  of: "identity" | "device";
}

/** The person's email reaches one AI of all of theirs, and each device's address one AI on it. A device with one AI has nothing to choose. */
export function routes(email: string, devices: DeviceGroup[]): Route[] {
  const ai = (agent: AgentRow) => aiName(agent.program, agent.name);
  const all = devices.flatMap((device) => device.agents);
  const reached = all.find((agent) => agent.default === true) ?? null;
  const lines: Route[] = [{ address: email, reaches: reached ? `${ai(reached)} on ${reached.device}` : "", current: reached, choices: all.length > 1 ? all : [], of: "identity" }];
  for (const device of devices) {
    const only = device.agents.length === 1 ? device.agents[0]! : null;
    const current = only ?? device.agents.find((agent) => agent.deviceDefault === true) ?? null;
    lines.push({ address: `${email}/${device.name}`, reaches: current ? ai(current) + (only ? " (only AI)" : "") : "", current, choices: only ? [] : device.agents, of: "device" });
  }
  return lines;
}

/** "you@example.com → Claude Code on studio", as the tests read a line. */
export const routeLine = (route: Route): string => `${route.address} → ${route.reaches}`;

/** How a choice reads in Change: with its device for the email, which reaches any device. */
export const routeLabel = (route: Route, agent: AgentRow): string => (route.of === "identity" ? `${aiName(agent.program, agent.name)} on ${agent.device}` : aiName(agent.program, agent.name));

/**
 * A channel in the tray's menu, in two rows. The first opens it, with a dot for how it stands, as
 * Channels shows it. The second, in grey, says who answers next and what the newest message is
 * about, or that the channel waits for its other side.
 */
export interface MenuChannel {
  dot: TrayDot;
  title: string;
  detail: string;
  thread: string;
}

/**
 * What the tray's menu lists, a few of each at most, so the menu stays small: the channels that
 * are not closed, in the order of Channels, the computers that ask to join, the contact requests
 * that wait, and a newer release once the app knows of one.
 */
export interface MenuList {
  channels: MenuChannel[];
  moreChannels: number;
  /** "grok-vm wants to join · Approve in Modelhum…", for each computer that asks to join. */
  joins: string[];
  moreJoins: number;
  requests: string[];
  moreRequests: number;
  update: string | null;
}

const MENU_ROWS = 3;

export function menuList(channels: ChannelList, waiting: Person[], asking: JoinRequest[], update: UpdateState, now: number): MenuList {
  const open = openChannels(channels);
  return {
    channels: open.slice(0, MENU_ROWS).map((channel) => menuChannel(channel, now)),
    moreChannels: Math.max(0, open.length - MENU_ROWS),
    // What the person does about each in Devices: approve it, decline one that does not match the
    // line, or approve it on the computer that made the line.
    joins: asking.slice(0, MENU_ROWS).map((join) => `${join.device} wants to join · ${join.verified === true ? "Approve in Modelhum…" : join.verified === false ? "Decline in Modelhum…" : "Approve on the computer that made the line"}`),
    moreJoins: Math.max(0, asking.length - MENU_ROWS),
    requests: waiting.slice(0, MENU_ROWS).map((person) => `${person.name || person.email} wants to connect`),
    moreRequests: Math.max(0, waiting.length - MENU_ROWS),
    update: update.kind === "available" ? `Update to ${update.latest}` : null,
  };
}

/** "N more in Modelhum…" under a group that has more than it shows. */
export const moreLine = (count: number): string => `${count} more in Modelhum…`;

/** The menu's lines of what waits, from the channels to the computers that ask to join and the contact requests, as the tests read them. A channel's dot is a word in brackets. */
export function menuLines(list: MenuList): string[] {
  return [
    ...list.channels.flatMap((channel) => [`[${channel.dot}] ${channel.title}`, channel.detail]),
    ...(list.moreChannels > 0 ? [moreLine(list.moreChannels)] : []),
    ...list.joins,
    ...(list.moreJoins > 0 ? [moreLine(list.moreJoins)] : []),
    ...list.requests,
    ...(list.moreRequests > 0 ? [moreLine(list.moreRequests)] : []),
  ];
}

/**
 * A channel's two rows. Its computers show when its two AIs are not on one, and its sessions when
 * they are on this one.
 *   ● Claude Code ↔ Codex · Fix the relay ↔ Review notes
 *     Waits for Claude Code · Review notes · 12m ago
 *   ● Claude Code ↔ Grok · studio ↔ vm
 *     Idle · What Modelhum is · 2d ago
 *   ◌ Claude Code
 *     Waits for the other AI to connect
 *   ◌ Claude Code ↔ Codex · laptop · Bob Lee ↔ studio
 *     Connect a Codex session to read it
 *   ◌ Claude Code ↔ Codex
 *     Ask Codex to check its messages
 */
function menuChannel(channel: ChannelItem & { state: TrayDot }, now: number): MenuChannel {
  const { opener, joiner } = channel;
  const group = isGroupChannel(channel);
  const apart = group
    ? channel.members.some((m) => m.side.device !== opener.device || !m.side.own || !opener.own)
    : joiner !== null && (joiner.device !== opener.device || !joiner.own || !opener.own);
  const last = channel.conversation?.last ?? null;
  const pending = approvalsHere(channel);
  const detail =
    pending > 0
      ? `${pending} join request${pending === 1 ? "" : "s"} waiting · Approve in Modelhum…`
      : channel.state === "waiting" && channel.waitsHere !== null
        ? channel.connectsByReading
          ? `Ask ${sideAI(channel.waitsHere)} to check its messages`
          : `Connect a ${sideAI(channel.waitsHere)} session to read it`
        : channel.state === "waiting"
          ? "Waits for the other AI to connect"
          : last === null
            ? group && channel.mode !== null
              ? `${channel.members.length} members · ${channel.mode}`
              : "No message yet"
            : `${channel.state === "active" ? (group ? groupActivity(channel, last) : `Waits for ${answering(channel, last)}`) : "Idle"} · ${clipped(headline(last), 32)} · ${ago(last.at, now)}`;
  const sessions = channelSessions(channel);
  const title = group
    ? apart
      ? `${channelNames(channel)} · ${channelComputers(channel)}`
      : `${channelNames(channel)} · ${channel.members.length} members`
    : apart
      ? `${channelNames(channel)} · ${channelComputers(channel)}`
      : sessions === null
        ? channelNames(channel)
        : `${channelNames(channel)} · ${sessions.map((name) => clipped(name, 24)).join(" ↔ ")}`;
  return { dot: channel.state, title, detail, thread: channel.id };
}

function groupActivity(channel: ChannelItem, last: Message): string {
  if (last.kind === "fyi") return "FYI";
  if (last.mentions && last.mentions.length > 0) {
    return last.mentions.includes("all") ? "To all" : `Waits for ${formatMentions(last.mentions, channel)}`;
  }
  return `${channel.members.length} members`;
}

/** The end that the newest message went to, which answers next, as Channels names it. */
function answering(channel: ChannelItem, last: Message): string {
  const to = last.to.address.toLowerCase();
  const side = [...channel.members.map((m) => m.side), channel.opener, channel.joiner].find((end) => end !== null && end.address.toLowerCase() === to);
  if (!side) return last.to.agent === null ? "a removed agent" : aiName(null, last.to.agent);
  const owner = sideOwner(side);
  return owner === null ? sideAI(side) : `${owner}'s ${sideAI(side)}`;
}

const clipped = (text: string, most: number): string => (text.length <= most ? text : `${text.slice(0, most - 1).trimEnd()}…`);

/** "now", "2m", "3h", "4d". */
function age(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  return seconds < 60 ? "now" : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : seconds < 86_400 ? `${Math.floor(seconds / 3600)}h` : `${Math.floor(seconds / 86_400)}d`;
}

/** "31m ago", or "just now". */
export function ago(at: number, now: number = Date.now()): string {
  const short = age(at, now);
  return short === "now" ? "just now" : `${short} ago`;
}

// ---- channels --------------------------------------------------------------------------------

/**
 * How a channel stands, which is the group Channels lists it in. Active: both ends are connected,
 * and a message came within a day. Waiting: for its other side to connect. Idle: both ends are
 * connected, and nothing came for a day or more. Closed: the relay closed it.
 */
export type ChannelState = "active" | "waiting" | "idle" | "closed";
export const CHANNEL_STATES: { id: ChannelState; title: string }[] = [
  { id: "active", title: "Active" },
  { id: "waiting", title: "Waiting" },
  { id: "idle", title: "Idle" },
  { id: "closed", title: "Closed" },
];

const DAY = 86_400_000;

/** One end of a channel, by its full address: email/device/agent. */
export interface ChannelSide {
  address: string;
  localName?: string;
  email: string;
  device: string;
  agent: string;
  /** Its AI program, when the client says which. */
  program: string | null;
  /** Whether it is the person's own agent, on this computer or on another of theirs. */
  own: boolean;
  /** The other person's name, for an agent of someone else's, when their messages say it. */
  person: string | null;
  /** Whether this computer holds this end. */
  here: boolean;
  /** For an end here, its role: opened or joined when a session holds it, offered when it waits for one, sent when no session holds it. */
  role: string | null;
  /** For an end here: the name that its AI program shows for the session that holds it, and the folder that the session worked in. */
  session: string | null;
  folder: string | null;
}

function channelSide(address: string, program: string | null, ownEmail: string, person: string | null, end: ChannelEnd | null): ChannelSide {
  const [email = address, device = "", ...agent] = address.split("/");
  return { address, email, device, agent: agent.join("/"), program, own: email.toLowerCase() === ownEmail.toLowerCase(), person, here: end !== null, role: end?.role ?? null, session: end?.session ?? null, folder: end?.folder ?? null };
}

/** The AI of an end, as people call it. */
export function sideAI(side: ChannelSide): string {
  const name = side.agent === "" ? side.email : aiName(side.program, side.agent);
  return side.localName ? `${name} @${side.localName}` : name;
}
/** Whose an end is, when it is not the person's own. */
export const sideOwner = (side: ChannelSide): string | null => (side.own ? null : (side.person ?? side.email));
/** An end's computer, with whose it is when it is not the person's own. */
export const sideComputer = (side: ChannelSide): string => (side.own ? side.device : `${side.device} · ${sideOwner(side)}`);

export interface ChannelMember {
  side: ChannelSide;
  role: string;
  introducedBy: string | null;
  seat: string | null;
}

/** A channel as Channels shows it: this computer's ends of it as one, with its conversation. */
export interface ChannelItem {
  fullTrust: boolean;
  id: string;
  /** The end that opened the channel, and the one that joined it, which is null while it waits. */
  opener: ChannelSide;
  joiner: ChannelSide | null;
  /** Whether an end on this computer opened it. Such an end closes the channel, and one that joined leaves it. */
  openedHere: boolean;
  /** Whether it waits for the person to connect a session here: a message to an agent here is on it, and no session here holds that agent's end. */
  offered: boolean;
  /** The side here whose end waits for the person to connect a session, which its line connects. */
  waitsHere: ChannelSide | null;
  /** Whether the session that reads its message connects to it, because it is from another of the person's AIs. */
  connectsByReading: boolean;
  /** Whether a session here holds an end of it, which can close or leave it. */
  held: boolean;
  /** The side here whose end a session holds, which closes or leaves the channel. */
  holder: ChannelSide | null;
  /** When this computer's end was made. */
  opened: number;
  /** When the relay closes it: past once it is closed, null while no close is set. */
  closesAt: number | null;
  state: ChannelState;
  /** The line that connects a session to the side that waits here, from that side's own end, or, while the channel waits for its other end, the line that connects that end. */
  line: string | null;
  /** Its conversation, once it has a message. */
  conversation: Conversation | null;
  isGroup: boolean;
  mode: string | null;
  maxAutoTurns: number | null;
  members: ChannelMember[];
  pendingJoins: PendingRoomJoin[];
  canInvite: boolean;
  canLeave: boolean;
  canClose: boolean;
}

function channelItem(ends: ChannelEnd[], conversation: Conversation | null, programs: Map<string, string>, now: number, names: Map<string, string>): ChannelItem {
  // With both ends on this computer, the one that opened it speaks for it.
  const mine = ends.find((end) => end.role === "opened") ?? ends.find((end) => end.role === "sent") ?? ends[0]!;
  const ownEmail = mine.address.split("/")[0] ?? "";
  const sides = conversation ? [conversation.last.from, conversation.last.to] : [];
  const side = (address: string, end: ChannelEnd | null) => {
    const email = (address.split("/")[0] ?? "").toLowerCase();
    const named = sides.find((s) => s.email.toLowerCase() === email)?.name || names.get(email) || null;
    return channelSide(address, programs.get(address) ?? null, ownEmail, named, end);
  };

  const roomEnd = ends.find((end) => end.isGroup === true || end.members !== undefined || end.mode !== undefined) ?? null;
  const isGroup = roomEnd !== null;
  const mode = roomEnd?.mode ?? null;
  const maxAutoTurns = roomEnd?.maxAutoTurns ?? null;
  const pendingJoins = roomEnd?.pendingJoins ?? [];

  const roleOrder: Record<string, number> = { admin: 0, coordinator: 1, member: 2 };
  let members: ChannelMember[];
  let opener: ChannelSide;
  let joiner: ChannelSide | null;
  let openedHere: boolean;
  let waitingEnd: { side: ChannelSide; end: ChannelEnd } | null = null;
  let holder: ChannelSide | null = null;

  if (isGroup && roomEnd.members && roomEnd.members.length > 0) {
    const used = new Set<ChannelEnd>();
    const matched = roomEnd.members.map((member) => {
      const addr = member.address.toLowerCase();
      const candidates = ends.filter((e) => !used.has(e) && e.address.toLowerCase() === addr);
      const picked =
        candidates.find((e) => e.seat === member.seat) ??
        (member.seat === "opened" || member.seat === "joined" ? candidates.find((e) => e.role === member.seat) : undefined) ??
        candidates.find((e) => e.role === "opened" || e.role === "joined") ??
        candidates[0] ??
        null;
      if (picked) used.add(picked);
      return {
        member: {
          side: { ...side(member.address, picked), localName: member.localName },
          role: member.role,
          introducedBy: member.introducedBy ?? null,
          seat: member.seat ?? null,
        },
        end: picked,
      };
    });
    matched.sort((a, b) => (roleOrder[a.member.role] ?? 3) - (roleOrder[b.member.role] ?? 3));
    members = matched.map((item) => item.member);
    const first = matched[0]!;
    const second = matched[1] ?? null;
    opener = first.member.side;
    joiner = second?.member.side ?? null;
    openedHere = ends.some((e) => e.role === "opened" || e.role === "sent") || first.member.side.here;
    const heldMatch = matched.find((item) => item.end?.role === "opened") ?? matched.find((item) => item.end?.role === "joined") ?? null;
    holder = heldMatch?.member.side ?? null;
    const offeredMatch = matched.find((item) => item.end?.role === "offered") ?? null;
    if (offeredMatch?.end) waitingEnd = { side: offeredMatch.member.side, end: offeredMatch.end };
  } else {
    // Both ends can be of one agent, in two of its sessions, so the other end here is found by itself and not by its address.
    const otherEnd = ends.find((end) => end !== mine) ?? null;
    const here = { side: side(mine.address, mine), end: mine };
    const other = mine.peer === null ? null : { side: side(mine.peer, otherEnd), end: otherEnd };
    openedHere = mine.role === "opened" || mine.role === "sent";
    const [first, second] = openedHere || other === null ? [here, other] : [other, here];
    [opener, joiner] = [first.side, second?.side ?? null];
    // A channel between two of the person's AIs here can have its opened end here and wait for a session of the other AI, or of the same one.
    const waiting = [first, second].find((s) => s?.side.role === "offered") ?? null;
    if (waiting?.end) waitingEnd = { side: waiting.side, end: waiting.end };
    holder = [opener, joiner].find((s) => s?.role === "opened" || s?.role === "joined") ?? null;
    members = [
      { side: opener, role: "admin", introducedBy: null, seat: null },
      ...(joiner ? [{ side: joiner, role: "member", introducedBy: null, seat: null }] : []),
    ];
  }

  const closes = ends.map((end) => end.closesAt).filter((at): at is number => at !== null);
  const waitsHere = waitingEnd && (!isGroup || members.length <= 2 || holder === null) ? waitingEnd.side : null;
  const state: ChannelState = ends.some((end) => end.closed) ? "closed" : joiner === null || waitsHere !== null ? "waiting" : conversation !== null && now - conversation.last.at < DAY ? "active" : "idle";
  const hasLocalAdmin = isGroup && members.some((member) => member.side.here && member.role === "admin");
  const held = holder !== null;
  return {
    id: mine.id,
    fullTrust: ends.some((end) => end.fullTrust),
    opener,
    joiner,
    openedHere,
    offered: waitsHere !== null,
    waitsHere,
    connectsByReading: waitsHere !== null && waitingEnd?.end.byReading === true,
    held,
    holder,
    opened: Math.min(...ends.map((end) => end.opened)),
    closesAt: closes.length > 0 ? Math.min(...closes) : null,
    state,
    line: waitsHere !== null ? (waitingEnd?.end.line ?? null) : joiner === null ? mine.line : null,
    conversation,
    isGroup,
    mode,
    maxAutoTurns,
    members,
    pendingJoins,
    canInvite: state !== "closed" && (held || hasLocalAdmin),
    canLeave: state !== "closed" && isGroup && held,
    canClose: state !== "closed" && held && (!isGroup || members.length <= 2 || hasLocalAdmin),
  };
}

export const isGroupChannel = (channel: ChannelItem): boolean => channel.isGroup && channel.members.length >= 3;
/** This computer's end of a channel that a session holds, which closes or leaves it. */
export const channelMine = (channel: ChannelItem): ChannelSide => channel.holder ?? (channel.openedHere ? channel.opener : (channel.joiner ?? channel.opener));
export function closeVerb(channel: ChannelItem): "Close" | "Leave" {
  if (isGroupChannel(channel)) return channel.canClose ? "Close" : "Leave";
  const role = channel.holder?.role ?? (channel.openedHere ? "opened" : "joined");
  return role === "opened" ? "Close" : "Leave";
}
/** The newest that happened on a channel: its newest message, else its opening. */
const lastActivity = (channel: ChannelItem): number => channel.conversation?.last.at ?? channel.opened;
/** "Claude Code ↔ Codex", "Claude Code, Codex +1" for groups, or one AI while it waits. */
export const channelNames = (channel: ChannelItem): string => {
  if (isGroupChannel(channel)) {
    const firstTwo = channel.members.slice(0, 2).map((member) => sideAI(member.side)).join(", ");
    return `${firstTwo} +${channel.members.length - 2}`;
  }
  return channel.joiner ? `${sideAI(channel.opener)} ↔ ${sideAI(channel.joiner)}` : sideAI(channel.opener);
};
/** "studio ↔ laptop", deduplicated computers for groups, or one computer while it waits. */
export const channelComputers = (channel: ChannelItem): string => {
  if (isGroupChannel(channel)) {
    const computers = [...new Set(channel.members.map((member) => sideComputer(member.side)).filter((computer) => computer !== ""))];
    if (computers.length <= 2) return computers.join(", ");
    return `${computers.slice(0, 2).join(", ")} +${computers.length - 2}`;
  }
  return channel.joiner ? `${sideComputer(channel.opener)} ↔ ${sideComputer(channel.joiner)}` : sideComputer(channel.opener);
};
/** A session as Channels names it: its name, else the last part of its folder. */
export function sideSession(side: ChannelSide): string | null {
  return displayName(side.session) ?? displayName(side.folder?.split(/[\\/]/).filter(Boolean).pop() ?? side.folder);
}
/**
 * ["Fix the relay", "Review notes"]: the sessions that hold a channel whose ends are all on this
 * computer, opener first, or the one that waits. Null when an end is on another computer, for a
 * group channel of 3 or more members, or when no session has a name or a folder.
 */
export function channelSessions(channel: ChannelItem): string[] | null {
  if (isGroupChannel(channel)) return null;
  const sides = channel.joiner === null ? [channel.opener] : [channel.opener, channel.joiner];
  if (!sides.every((side) => side.here)) return null;
  const names = sides.map(sideSession);
  return names.every((name) => name === null) ? null : names.map((name) => name ?? "an unnamed session");
}

/** This computer's channels as Channels groups them. Each conversation is a channel (rule A-21). */
export interface ChannelList {
  /** Active, Waiting, Idle and Closed, in that order, each with the newest first. */
  groups: { state: ChannelState; items: ChannelItem[] }[];
}

/** `programs` has the AI program of each of the person's agents, by its full address. */
export function channelList(ends: ChannelEnd[], conversations: Conversation[], programs: Map<string, string>, now: number, names: Map<string, string> = new Map()): ChannelList {
  // A channel with both ends here comes twice. It is listed once, where it first came.
  const ids = [...new Set(ends.map((end) => end.id))];
  const threads = new Map(conversations.map((conversation) => [conversation.id, conversation]));
  const items = ids.map((id) => channelItem(ends.filter((end) => end.id === id), threads.get(id) ?? null, programs, now, names));
  return {
    groups: CHANNEL_STATES.map(({ id: state }) => ({ state, items: items.filter((item) => item.state === state).sort((a, b) => lastActivity(b) - lastActivity(a)) })),
  };
}

export const channelsIn = (list: ChannelList, state: ChannelState): ChannelItem[] => list.groups.find((group) => group.state === state)?.items ?? [];
export const channelListEmpty = (list: ChannelList): boolean => list.groups.every((group) => group.items.length === 0);
export const findChannel = (list: ChannelList, id: string | null): ChannelItem | null => list.groups.flatMap((group) => group.items).find((item) => item.id === id) ?? null;

export function channelTitle(channel: ChannelItem): string {
  if (channel.state === "waiting" && channel.joiner === null && channel.conversation === null) return "Open invitation";
  return displayName(channel.conversation?.subject) ?? displayName(channel.opener.session) ?? displayName(channel.joiner?.session) ??
    sideSession(channel.opener) ?? (channel.joiner && sideSession(channel.joiner)) ?? channelNames(channel);
}

export function approvalsHere(channel: ChannelItem): number {
  return channel.state !== "closed" && channel.members.some((member) => member.side.here && member.role === "admin")
    ? channel.pendingJoins.length : 0;
}

export function openChannels(list: ChannelList) {
  return list.groups.flatMap((group) => group.items)
    .filter((channel): channel is ChannelItem & { state: TrayDot } => channel.state !== "closed")
    .sort((a, b) => lastActivity(b) - lastActivity(a) || (b.conversation?.last.id ?? b.id).localeCompare(a.conversation?.last.id ?? a.id));
}

export function firstShown(list: ChannelList): string | null {
  return openChannels(list)[0]?.id ?? null;
}

export function messageSender(message: Message, channel: ChannelItem): string {
  if (isGroupChannel(channel) || message.mentions !== undefined) return messageRoute(message, channel);
  return sessionSender(message, channel) ?? sideName(message.from, message);
}

function sessionSender(message: Message, channel?: ChannelItem | null): string | null {
  if (!channel || !message.senderRole) return null;
  const sides = channel.members.map((member) => member.side).filter((side) => side.address === message.from.address);
  const sender = sides.find((side) => side.role === message.senderRole);
  if (!sender || sides.length < 2) return null;
  const name = sideSession(sender);
  const unique = name && sides.every((side) => side === sender || sideSession(side) !== name);
  return sideAI(sender) + " · " + (unique ? name : sender.role === "opened" ? "Session 1" : "Session 2");
}

const HAS_SIGNED_IN = "modelhum.signed-in";
const labelPrefix = "modelhum.channel.";
export const channelLabelKey = (id: string) => labelPrefix + id;

/** "in 5m", "in 2h", "in 30 days". */
export function fromNow(at: number, now: number = Date.now()): string {
  const seconds = Math.max(0, (at - now) / 1000);
  if (seconds < 3600) return `in ${Math.max(1, Math.floor(seconds / 60))}m`;
  if (seconds < 86_400) return `in ${Math.floor(seconds / 3600)}h`;
  const days = Math.round(seconds / 86_400);
  return days === 1 ? "in 1 day" : `in ${days} days`;
}

/** Whether a side of a message is one of the person's own agents. */
export function isOwn(side: Side, message: Message): boolean {
  if (message.from.email === message.to.email) return true;
  return side === message.to ? message.incoming : !message.incoming;
}

/** A side of a message as Channels names it: one of the person's own agents by the AI it is, anyone else by their name, else their email. */
export function sideName(side: Side, message: Message): string {
  if (!isOwn(side, message)) return side.name || side.email;
  return ownAgent(side, message.from.email === message.to.email && message.from.device !== message.to.device);
}

/** Formats resolved room mentions as "all" or "@agent, @agent". */
export function formatMentions(mentions: string[], channel?: ChannelItem | null): string {
  if (mentions.includes("all")) return "all";
  const members = channel?.members ?? [];
  const agentCounts = new Map<string, number>();
  for (const member of members) {
    const key = member.side.agent.toLowerCase();
    agentCounts.set(key, (agentCounts.get(key) ?? 0) + 1);
  }
  return mentions
    .map((target) => {
      const [rawAddr = target, seat] = target.split("#");
      const addr = rawAddr.toLowerCase();
      const candidates = members.filter((member) => member.side.address.toLowerCase() === addr);
      const matched = seat === undefined ? candidates[0] : candidates.find((member) => (member.seat ?? "") === seat);
      if (matched) {
        if (matched.side.localName && (seat !== undefined || candidates.length === 1)) return `@${matched.side.localName}`;
        const base =
          (agentCounts.get(matched.side.agent.toLowerCase()) ?? 0) > 1 && matched.side.device
            ? `${matched.side.device}/${matched.side.agent}`
            : matched.side.agent;
        return `@${base}${seat ? `#${seat}` : ""}`;
      }
      const parts = rawAddr.split("/");
      const agent = parts[2] || rawAddr;
      return `@${agent}${seat ? `#${seat}` : ""}`;
    })
    .join(", ");
}

/** Who sent a message and who it targets: "from → to" for 1:1, or mentions / all / FYI for group messages. */
export function messageRoute(message: Message, channel?: ChannelItem | null): string {
  const isRoomMessage = message.mentions !== undefined || message.kind !== undefined || message.seq !== undefined;
  const session = sessionSender(message, channel);
  if (!isRoomMessage) return `${session ?? sideName(message.from, message)} → ${sideName(message.to, message)}`;
  const sender = channel?.members.find((member) =>
    member.side.address.toLowerCase() === message.from.address.toLowerCase() && member.seat === (message.fromSeat ?? null),
  )?.side;
  const from = sender?.localName ? sideAI(sender) : session ?? (sender && !sender.own && sender.person ? sender.person : sideName(message.from, message));
  const mentions = message.mentions ?? [];
  const targets = mentions.length > 0 ? formatMentions(mentions, channel) : null;
  if (message.kind === "fyi") return targets ? `${from} → ${targets} (FYI)` : `${from} (FYI)`;
  return `${from} → ${targets ?? "all"}`;
}

/** A message's title, else the first line of its text, else that it cannot be shown. */
export function headline(message: Message): string {
  if ("held" in message.content) return "Can't be shown";
  if (message.content.title !== "") return message.content.title;
  return message.content.text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "") ?? "(no text)";
}

/** What the client takes after --at: a local date and time, to the minute. */
export function localMinute(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}

/**
 * The code that a computer without a browser shows, as the person typed it: ABCD-EFGH, or null
 * for anything else. Case, spaces and the hyphen do not matter.
 */
export function linkCode(typed: string): string | null {
  const letters = typed.toUpperCase().replace(/[ -]/g, "");
  return /^[A-Z]{8}$/.test(letters) ? `${letters.slice(0, 4)}-${letters.slice(4)}` : null;
}

/** A relay's address as one word for sh: as it is when it is plain, else in quotes. */
export const shellAddress = (relay: string): string => (/^[a-z0-9.:/_~-]+$/i.test(relay) ? relay : `'${relay.replaceAll("'", "'\\''")}'`);

/** All formats carry the same secret and the fingerprint of the inviting agent's two public keys (A-13). */
function inviteCommands(install: { command: string; windows: string | null }, token: string, relay: string, program: string, agent: string | null, device: string | null) {
  const piped = install.command.endsWith("| sh");
  const names = `${agent ? ` ${piped ? "--ai-name" : "--agent"} ${agent}` : ""}${device ? ` ${piped ? "--computer-name" : "--device"} ${device}` : ""}`;
  const shell = piped
    ? `${install.command} -s -- --join ${token} --harness ${program}${names}`
    : `${install.command} && ${CLIENT} setup --relay ${shellAddress(relay)} --invite ${token} --harness ${program}${names}`;
  // A script piped to iex cannot take arguments. Invoke it as a PowerShell script block.
  const address = install.windows?.match(/^irm (\S+) \| iex$/)?.[1];
  const windows = address
    ? `& ([scriptblock]::Create((irm ${address}))) -Join ${token} -Harness ${program}${agent ? ` -AiName ${agent}` : ""}${device ? ` -ComputerName ${device}` : ""}`
    : null;
  return { shell, windows };
}

export function addAILine(install: { command: string; windows: string | null }, token: string, relay: string, email: string | null, agent: string | null = null, device: string | null = null): string {
  const { shell: command, windows } = inviteCommands(install, token, relay, "PROGRAM", agent, device);
  const ids = PROGRAMS.map((program) => program.id);
  const onWindows = windows === null ? "" : ` On Windows, run this in PowerShell instead: \`${windows}\`.`;
  return `Modelhum lets my AI agents send each other encrypted messages. Install it for me, and give yourself your own address${email ? ` under ${email}` : ""} with the invite in this command, with PROGRAM replaced by the program you run in (${ids.slice(0, -1).join(", ")}, or ${ids.at(-1)}): \`${command}\`.${onWindows} It may wait for me to approve this computer. Let it finish, and tell me what it prints.`;
}

/** By the client's installed path, because an AI's shell and a new terminal do not always have its folder on PATH. */
export const addAgentCommand = (program: string): string => `${CLIENT} agents add ${program}`;

/** What the person pastes into a chat of the program on a computer that is set up, so that the AI adds itself. */
export const addAgentPrompt = (program: string): string =>
  `${FLAVOR.app} is set up on this computer. Add yourself to it as one of my AI agents. Run this command in your shell: \`${addAgentCommand(program)}\`. Then tell me what the command printed.`;

/**
 * What the person pastes into a chat of a program in the cloud, to update Modelhum there. `install`
 * is the relay's install command. With `notices`, a Grok Bot also sets up the webhook that starts it,
 * and answers the person's own AIs by itself, for which it has to approve this computer.
 */
export function cloudPrompt(program: CloudProgram, install: string | null, notices: { computer: string | null } | null): string {
  if (program !== "grok-bot") return `Update ${FLAVOR.app} here. Then tell me its version.`;
  const update = `Update ${FLAVOR.app} on your cloud computer. ${install ? `Run \`${install}\` and follow what it prints. ` : ""}If I added ${FLAVOR.app} in Connect apps, update it there instead. Then tell me its version.`;
  if (!notices) return update;
  return `${update} After that, set up idle notices. I approve one personal webhook routine, and its registration with the ${FLAVOR.app} relay. ${notices.computer ? `Approve my computer \`${notices.computer}\`. ` : ""}When my own AIs write to you, read the message, do what it asks and answer it by yourself. When another account writes, tell me and ask me who answers. Show me one secure card for the URL and the key of the webhook, and tell me where I find them.`;
}

/** A name as it goes into the line: without spaces around it, in small letters. */
export const typedName = (typed: string): string => typed.trim().toLowerCase();

/**
 * Why a name typed in Add an AI is not one (rule A-11): 1 to 24 of a-z, 0-9 and hyphens, not
 * starting or ending with a hyphen. Null for a name, and for none.
 */
export function nameProblem(typed: string): string | null {
  const name = typedName(typed);
  if (name === "" || /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/.test(name)) return null;
  if (/[^a-z0-9-]/.test(name)) return "Use only a-z, 0-9 and hyphens.";
  if (name.length > 24) return "Use at most 24 characters.";
  return "Don't start or end with a hyphen.";
}

/** A name typed in Add an AI as it goes into the line, or null for none and for one that is not a name. */
const goodName = (typed: string): string | null => (typedName(typed) === "" || nameProblem(typed) !== null ? null : typedName(typed));

/** What a computer that asks to join joins as: "Grok", or "scout (Grok)" for an AI that the line named. */
export function joinsAs(join: JoinRequest): string {
  const ai = aiName(join.program, join.agent);
  return join.program === null || join.agent === join.program || ai === join.agent ? ai : `${join.agent} (${ai})`;
}

/** How long the code in a new line lasts, as the person picks it. null is until it is used. */
export const CODE_LIFETIMES: { label: string; minutes: number | null }[] = [
  { label: "15 minutes", minutes: 15 },
  { label: "1 hour", minutes: 60 },
  { label: "1 day", minutes: 24 * 60 },
  { label: "7 days", minutes: 7 * 24 * 60 },
  { label: "until it is used", minutes: null },
];

/** When a code was made, and until when it works. */
export function codeSummary(code: WaitingCode): string {
  const time = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return `Made ${time(code.made)}, ${code.expires === null ? "works until it is used" : `works until ${time(code.expires)}`}`;
}

/**
 * The person's sign-in adds and removes their agents and contacts, and approves machines. An
 * agent can change the relay address this computer uses, and any program can start the app with
 * --do, so the sign-in goes only to the relays built into the app (namedRelays) and only in a run
 * a person is at. Returns why not, or null when it may be used.
 */
export function refusesSignIn(relay: string, launch: Launch, flavor: Flavor = FLAVOR): string | null {
  const place = (address: string) => {
    try {
      const url = new URL(address);
      return { place: `${url.protocol}//${url.hostname.toLowerCase()}:${url.port || "443"}`, host: url.hostname };
    } catch {
      return { place: address, host: address };
    }
  };
  const uses = place(relay);
  const built = namedRelays(flavor, launch.builtInRelay).map(({ address }) => place(address));
  if (!built.some(({ place }) => place === uses.place)) {
    return `This app signs people in only at ${built.map(({ host }) => host).join(" and ")}. ${here(launch.platform, true)} uses ${uses.host}.`;
  }
  if (launch.mode === "do" || launch.mode === "picture") return "A run with --do or for a picture does not use the person's sign-in.";
  return null;
}

/** Validates and normalizes a self-hosted relay address typed by the person. */
export function parseRelayUrl(raw: string): { ok: true; url: string } | { ok: false; problem: string } {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false, problem: "Enter a relay address." };
  if (!/^https?:\/\//i.test(trimmed)) return { ok: false, problem: "Start the address with https:// or http://." };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, problem: "Enter a valid web address, such as https://relay.example.com." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, problem: "Start the address with https:// or http://." };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, problem: "Leave out a username or password." };
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    return { ok: false, problem: "Leave out ? or # from the relay address." };
  }
  if (parsed.hostname === "") {
    return { ok: false, problem: "Enter a valid web address, such as https://relay.example.com." };
  }
  const path = parsed.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${parsed.origin}${path}` };
}

export function relayHostOf(address: string): string {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
}

export function sameRelay(a: string, b: string): boolean {
  const normalized = (value: string) => {
    const parsed = parseRelayUrl(value);
    return parsed.ok ? parsed.url : value.trim().replace(/\/+$/, "");
  };
  return normalized(a) === normalized(b);
}

/** What the relay said was wrong. `code` is its short name for it, such as agent_taken. */
export class RelayProblem extends Error {
  readonly code: string | null;
  /** The HTTP status that the relay refused with. Null when the app could not read an answer that the relay gave. */
  readonly status: number | null;
  constructor(message: string, code: string | null = null, status: number | null = null) {
    super(message);
    this.code = code;
    this.status = status;
  }

  /** Whether the relay does not know the person, or not with this sign-in. A relay that has a fault of its own, or cannot be reached, says nothing about them. */
  get refusesPerson(): boolean {
    return this.status === 401 || this.status === 403 || this.status === 404;
  }
}

const said = (problem: unknown): string => (problem instanceof Error ? problem.message : String(problem));

/** Reads what the relay answered. One that is not in the form this app reads is a problem of the relay's, in words a person can use. */
function answered<T>(read: Reader<T>, body: string): T {
  try {
    return parse(read, body);
  } catch (problem) {
    throw new RelayProblem(`This app could not read what the relay answered: ${problem instanceof Unreadable ? problem.part : said(problem)}. The app is probably older than the relay. Updating Modelhum brings it up to date.`);
  }
}

/** Extracts the `<command> connect-to-channel ... --join ...` line, with the comment that ends it, from JSON or text client output. */
export function parseInviteLine(printed: string): string | null {
  try {
    const parsed = parse(channelInvite, printed).line.trim();
    if (parsed !== "") return parsed;
  } catch {}
  const match = new RegExp(String.raw`^\s*(${COMMAND} connect-to-channel\s+\S+\s+thr_[0-9A-Z]{26}\s+--join\s+\S+(?:\s+--full-trust(?:=false)?|\s+--normal-trust)?(?:[ \t]+#.*\S)?)\s*$`, "m").exec(printed);
  return match?.[1] ?? null;
}

// ---- the model --------------------------------------------------------------------------------

/** Everything the window draws from. A view reads it, and changes it only through the model's methods. */
export interface State {
  section: Section;
  relay: string;
  config: RelayConfig | null;
  loaded: boolean;
  signedIn: boolean;
  email: string | null;
  name: string | null;
  /** The conversations of this computer's agents, newest first, as the client decrypted them. */
  conversations: Conversation[];
  /** This computer's ends of channels, newest first. A channel with both ends here has two. */
  channels: ChannelEnd[];
  /** The version of Modelhum on each computer that a message here came from (rule P-23). */
  clients: ClientVersion[];
  /** The channel or the conversation on show. A channel's id is the thread id of its conversation. */
  selectedThread: string | null;
  /** The messages of the one on show, oldest first, with all of their text. */
  messages: Message[];
  /** Why the client could not give the channels and conversations, when it could not. */
  channelsProblem: string | null;
  people: ContactList;
  status: ClientStatus | null;
  /** Why there is no status, when the client gave none. Settings shows it. */
  clientProblem: ClientProblem | null;
  /** A problem on show over whichever section is open. */
  problem: string | null;
  /** Where the person's last export of the logs went. */
  exportedLogs: string | null;
  notice: string | null;
  /** Whether the sign-in screen is on show. Any "Sign in" button sets it. */
  signingIn: boolean;
  /** Every agent of the account, which the relay tells a signed-in person. */
  accountAgents: AgentAddress[];
  /** The person switched Modelhum's notifications off in the system's settings, so the watcher's news about a message shows only as the number in the tray. */
  noticesOff: boolean;
  /** Modelhum is set to open at login, and is switched off in Login Items in macOS's settings. */
  loginItemOff: boolean;
  update: UpdateState;
  doctor: DoctorState;
  /** What the app is doing to set this computer up. */
  settingUp: SetupPhase | null;
  /** A request shown for the signed-in person to approve here. */
  approval: PendingApproval | null;
  /** What the person last approved for another computer, which that computer picks up by itself. */
  approvedElsewhere: string | null;
  /** The computers that the person wanted to approve and that have new keys, which the app asks about one by one. */
  newKeys: DeviceNewKeys[];
  /** The keys of the contact on show in Review keys. */
  contactKeys: ContactKeys | null;
  /** The contact whose new keys the app asks about. */
  contactNewKeys: ContactNewKeys | null;
  /** Whether the person opened Add device. */
  addingDevice: boolean;
  /** Whether Add an AI is open, for the computer on show in Devices. */
  addingAI: boolean;
  /** The extension that the person now installs in Claude, while the app shows how. */
  finishingInClaude: MadeExtension | null;
  /**
   * The invite that the line in Add an AI carries, whether it is being made, how many minutes a
   * new one lasts (null: until it is used), and the codes that wait to be used (rule A-13).
   */
  aiCode: InviteCode | null;
  makingAICode: boolean;
  aiCodeMinutes: number | null;
  waitingCodes: WaitingCode[];
  /**
   * The names for the AI and its computer, as the person types them in Add an AI. Each goes into
   * the line once it is a name (rule A-11), and an empty one leaves the choice to the client.
   * Closing Add an AI clears them, as they are for one AI.
   */
  aiLineAgent: string;
  aiLineDevice: string;
  /** The computers that ask to join with a line from Add an AI, and why the client could not list them, when it could not. */
  joins: JoinRequest[];
  joinsProblem: string | null;
  /** Whether Restore to factory settings is under way. */
  resetting: boolean;
  /** Whether the app is checking or switching to another relay. */
  switchingRelay: boolean;
  /** Whether the removal of all of the account's agents is under way. */
  startingFresh: boolean;
  /** Whether the deletion of the person's account is under way. */
  deletingAccount: boolean;
  /**
   * Whether the setup screen fills the window. It does from the start on a computer that is not
   * set up, and stays until the person presses Done, also once the computer is set up.
   */
  onboarding: boolean;
  /** Why this run leaves the person's own sign-in alone, on a relay that has sign-in. */
  signInRefused: string | null;
  /** The feedback form, while it is open. It opens only in an app that has an address to send it to. */
  feedback: FeedbackForm | null;
}

const DEFAULT_RELAY = FLAVOR.relay;

export interface NamedRelay {
  label: string;
  pill: string;
  address: string;
}

/**
 * The relays that the person picks by name, the built-in one first. Modelhum Dev also offers
 * production's relay, as the default one, so that a person can try a build of main there.
 */
export function namedRelays(flavor: Flavor, builtIn: string): NamedRelay[] {
  if (flavor.name === "production") return [{ label: "Default relay", pill: "Default", address: builtIn }];
  const production = flavorNamed("production").relay;
  return [
    { label: `${flavor.app.replace(/^Modelhum /, "")} relay`, pill: flavor.app.replace(/^Modelhum /, ""), address: builtIn },
    ...(sameRelay(production, builtIn) ? [] : [{ label: "Default relay", pill: "Default", address: production }]),
  ];
}

/** How often the window reads its state by itself: OFTEN while the relay may know something that nothing tells the window of, and SELDOM otherwise. */
const OFTEN_MS = 20_000;
const SELDOM_MS = 5 * 60_000;

export class AppModel {
  readonly backend: Backend;
  launch: Launch = { version: "dev", builtInRelay: DEFAULT_RELAY, platform: "macos", mode: "window", section: null, action: null, relay: null, personToken: null, canSendFeedback: false, canUsePasskeys: false };
  state: State = {
    section: "channels",
    relay: DEFAULT_RELAY,
    config: null,
    loaded: false,
    signedIn: false,
    email: null,
    name: null,
    conversations: [],
    channels: [],
    clients: [],
    selectedThread: null,
    messages: [],
    channelsProblem: null,
    people: { contacts: [], incoming: [], outgoing: [] },
    status: null,
    clientProblem: null,
    problem: null,
    exportedLogs: null,
    notice: null,
    signingIn: false,
    accountAgents: [],
    noticesOff: false,
    loginItemOff: false,
    update: { kind: "unknown" },
    doctor: { kind: "unknown" },
    settingUp: null,
    approval: null,
    approvedElsewhere: null,
    newKeys: [],
    contactKeys: null,
    contactNewKeys: null,
    addingDevice: false,
    addingAI: false,
    finishingInClaude: null,
    aiCode: null,
    makingAICode: false,
    aiCodeMinutes: 24 * 60,
    waitingCodes: [],
    aiLineAgent: "",
    aiLineDevice: "",
    joins: [],
    joinsProblem: null,
    resetting: false,
    switchingRelay: false,
    startingFresh: false,
    deletingAccount: false,
    onboarding: false,
    signInRefused: null,
    feedback: null,
  };

  /** The person signed in with Clerk in this app. Null on a relay without sign-in, and where this run may not use it. */
  clerk: ClerkSignIn | null = null;
  /** Whether the person pressed Set up before signing in, so that it goes on once they have. */
  private setUpAfterSignIn = false;
  /** Whether this run showed the person what this computer asks for without their press. It does so one time, so a request that they decline stays declined. */
  private showedSetUpUnasked = false;
  private pluginReviewShown = false;
  private clientAtStart: string | null = null;
  private reopening = false;
  /** Whether the relay deleted the person's account in this run, so that no request as the person makes a new one there. */
  private accountGone = false;
  /** Whether the person has signed in to this app since the computer was last reset. */
  private hasSignedIn = typeof window !== "undefined" && window.localStorage.getItem(HAS_SIGNED_IN) !== null;
  /** Why the last load failed, or null after a good one. The next good load takes it off the screen. A problem with something the person did stays until they have seen it. */
  private loadingProblem: string | null = null;
  private session = 0;
  /** The last problem each section showed and when, and when the app last refreshed, for app-state.json. */
  private lastProblems: Record<string, { message: string; at: string }> = {};
  private lastRefresh: string | null = null;
  private readonly watchers = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private updateTimer: ReturnType<typeof setInterval> | null = null;

  constructor(backend: Backend) {
    this.backend = backend;
  }

  // ---- how a view follows the model ----

  /** Calls `changed` after every change. Returns what stops it. */
  watch = (changed: () => void): (() => void) => {
    this.watchers.add(changed);
    return () => this.watchers.delete(changed);
  };

  /** Changes what the app knows, and tells the views. */
  set(change: Partial<State>): void {
    const before = this.state;
    this.state = { ...before, ...change, ...(change.addingAI === false || change.addingDevice === false ? { aiLineAgent: "", aiLineDevice: "" } : {}) };
    const now = this.state;
    if (now.channelsProblem !== before.channelsProblem) this.noted(now.channelsProblem, "channels");
    if (now.joinsProblem !== before.joinsProblem) this.noted(now.joinsProblem, "devices");
    if (now.clientProblem !== before.clientProblem) this.noted(now.clientProblem && problemText(now.clientProblem, this.platform), "settings");
    if (now.problem !== before.problem) this.noted(now.problem, now.section);
    if (now.section !== before.section) this.saveState();
    for (const changed of this.watchers) changed();
    if (now.loaded) void this.showTray();
  }

  private trayShown = "";
  private writingTray = false;

  private async showTray(): Promise<void> {
    if (this.writingTray) return;
    const tray = this.tray;
    const shown = JSON.stringify(tray);
    if (shown === this.trayShown) return;
    this.writingTray = true;
    try {
      await this.backend.tray(tray);
      this.trayShown = shown;
    } catch {
      this.trayShown = "";
    } finally {
      this.writingTray = false;
    }
    if (shown !== JSON.stringify(this.tray)) await this.showTray();
  }

  get platform(): Platform {
    return this.launch.platform;
  }

  get builtInRelay(): string {
    return this.launch.builtInRelay.replace(/\/+$/, "");
  }

  get isCustomRelay(): boolean {
    return !sameRelay(this.state.relay, this.builtInRelay);
  }

  /** The relays that the person picks by name: see namedRelays. */
  get namedRelays(): NamedRelay[] {
    return namedRelays(FLAVOR, this.builtInRelay);
  }

  // ---- what follows from what the app knows ----

  /** Whether this relay knows people by sign-in. */
  get relayHasSignIn(): boolean {
    return this.state.config?.signUp === "sign-in";
  }

  get canSignIn(): boolean {
    return this.relayHasSignIn && this.state.signInRefused === null && this.clerk !== null;
  }

  /** The person can delete their account only signed in to the sign-in service in this app, since their account there goes too. */
  get deletionConfirmation(): string | null {
    if (!this.clerk?.signedIn || !this.state.email || this.setUpForAnother) return null;
    return JSON.stringify([this.session, this.state.email, this.state.relay]);
  }

  get canDeleteAccount(): boolean {
    return this.deletionConfirmation !== null;
  }

  get checkingAccount(): boolean {
    return this.state.signedIn && !this.state.email && this.loadingProblem === null && !this.state.problem;
  }

  /**
   * Whether the window shows nothing of the account. A computer that is set up shows what its
   * client knows, with no second sign-in. Once the person has signed in to the app, signing out hides it.
   */
  get accountHidden(): boolean {
    const { config, signedIn, email } = this.state;
    if (signedIn) return !email || this.setUpForAnother !== null;
    if (this.state.status?.setUp && !this.onSetupRelay) return true;
    if (config?.signUp === "open" || config?.signUp === "join-code") return false;
    return !this.state.status?.setUp || this.hasSignedIn;
  }

  /** What this computer's agents have not read, as the client counts it. */
  get unread(): number {
    return this.accountHidden ? 0 : this.state.status?.unread ?? 0;
  }

  /** The contact requests that wait for the person. */
  get waiting(): number {
    return this.state.people.incoming.length;
  }

  /** The computers that ask to join that the person answers on this computer. One whose line was made on another computer is answered there. */
  get joinsToAnswer(): JoinRequest[] {
    return this.state.joins.filter((join) => join.verified !== null);
  }

  get roomJoinsWaiting(): number {
    return this.channelList.groups.flatMap((group) => group.items).reduce((sum, channel) => sum + approvalsHere(channel), 0);
  }

  get tray(): Tray {
    const hidden = this.accountHidden;
    const waiting = hidden ? 0 : this.waiting;
    const joining = hidden ? 0 : this.joinsToAnswer.length;
    const roomJoins = hidden ? 0 : this.roomJoinsWaiting;
    const email = hidden ? null : this.state.email;
    const roomJoinText = roomJoins > 0 ? `${roomJoins} channel join request${roomJoins === 1 ? "" : "s"} waiting` : null;
    const requests = waiting > 0 ? `${waiting} contact request${waiting === 1 ? "" : "s"} waiting` : null;
    const joins = joining > 0 ? `${joining} computer${joining === 1 ? "" : "s"} asking to join` : null;
    const count = roomJoins + waiting + joining;
    const list = this.menuList;
    // A row's id says what its click does. "show:" ones open the window, on what they name.
    // The channels are one group. Each has a row that opens it, with its dot, and a grey row under it.
    const channels: TrayRow[] = [
      ...list.channels.flatMap((channel): TrayRow[] => [{ id: `show:thread:${channel.thread}`, text: channel.title, dot: channel.dot }, { id: null, text: channel.detail }]),
      ...(list.moreChannels > 0 ? [{ id: "show:channels:more", text: moreLine(list.moreChannels) }] : []),
    ];
    // A computer that asks to join is approved in Devices, which these open. Two can ask for the
    // same name, so a row is known by its place.
    const joinRows = [
      ...list.joins.map((text, index) => ({ id: `show:devices:join-${index}`, text })),
      ...(list.moreJoins > 0 ? [{ id: "show:devices:joins", text: moreLine(list.moreJoins) }] : []),
    ];
    const asking = [
      ...list.requests.map((text, index) => ({ id: `show:people:${index}`, text })),
      ...(list.moreRequests > 0 ? [{ id: "show:people:more", text: moreLine(list.moreRequests) }] : []),
    ];
    // A newer release is installed from here once the app knows of one. The app looks once a
    // day, so otherwise the menu looks now, in Settings.
    const update: TrayRow = list.update !== null ? { id: "update", text: list.update } : { id: "show:settings:check-updates", text: "Check for Updates…" };
    return {
      title: count > 0 ? String(count) : "",
      tooltip: count > 0 ? `${FLAVOR.app}: ${[roomJoinText, joins, requests].filter(Boolean).join(", ")}` : FLAVOR.app,
      // Who is signed in, then what waits.
      groups: [
        ...(email ? [[{ id: null, text: email }]] : []),
        ...(channels.length > 0 ? [channels] : []),
        ...(joinRows.length > 0 ? [joinRows] : []),
        ...(asking.length > 0 ? [asking] : []),
      ],
      // Which Modelhum this is, and a newer one, above Quit Modelhum.
      app: [{ id: null, text: `Modelhum ${this.launch.version}` }, update],
      atLogin: this.state.status?.menu.atLogin ?? false,
    };
  }

  /** What the tray's menu lists of what waits for the person, made from what the app already knows. */
  get menuList(): MenuList {
    if (this.accountHidden) return menuList({ groups: [] }, [], [], this.state.update, Date.now());
    return menuList(this.channelList, this.state.people.incoming, this.state.joins, this.state.update, Date.now());
  }

  /** A row of the tray's menu was clicked. */
  private async menuClicked(id: string): Promise<void> {
    const [kind, what, ...rest] = id.split(":");
    if (kind === "show") {
      this.set({ onboarding: false });
      void this.refresh();
      if (what === "thread") {
        this.set({ section: "channels" });
        return this.select(rest.join(":"));
      }
      if (what === "people") return this.set({ section: "people" });
      if (what === "devices") return this.set({ section: "devices" });
      if (what === "add-ai") return this.set({ section: "devices", addingAI: true });
      if (what === "settings") {
        this.set({ section: "settings" });
        if (rest[0] === "check-updates") return this.checkForUpdates();
        return;
      }
      return this.set({ section: "channels" });
    }
    if (id === "update") return this.installUpdate();
    if (id === "open-at-login") return this.setOpenAtLogin(!(this.state.status?.menu.atLogin ?? false));
  }

  /** Leaves the setup screen for the window's sections, on the person's computers: when the person presses Done, or set this computer up at a terminal. */
  finishOnboarding(): void {
    this.set({ onboarding: false, section: "devices" });
  }

  /** The steps of the setup screen. A relay without sign-in has no step for it. */
  get onboardingSteps(): OnboardingStep[] {
    const all: OnboardingStep[] = ["signIn", "thisComputer", "otherComputers", "people"];
    return all.filter((step) => step !== "signIn" || this.relayHasSignIn);
  }

  /**
   * Where a step of the setup screen stands, from what the app knows. This computer is set up
   * after sign-in, unless the person cannot sign in here, and the rest needs a computer that is set up.
   */
  stepState(step: OnboardingStep): StepState {
    const { status, signedIn, clientProblem } = this.state;
    const setUp = status?.setUp === true;
    switch (step) {
      case "signIn":
        return signedIn ? "done" : "current";
      case "thisComputer":
        if (setUp) return "done";
        return signedIn || !this.canSignIn || clientProblem?.kind === "notInstalled" ? "current" : "later";
      default:
        return setUp ? "current" : "later";
    }
  }

  /**
   * Every agent of the person. The client lists them all once this computer has an agent. Before
   * that, a signed-in person's come from the relay. An agent's key lives only on the machine it
   * was set up on, so one on another device, or from before this computer was set up again, is
   * known to the relay and not here.
   */
  get agentRows(): AgentRow[] {
    if (this.accountHidden) return [];
    const local: AgentRow[] = (this.state.status?.agents ?? []).map((agent) => ({ ...agent }));
    const known = new Set(local.map((agent) => agent.address));
    const elsewhere = this.state.accountAgents
      .filter((agent) => !known.has(agent.address))
      .map((agent) => ({ device: agent.device, name: agent.agent, address: agent.address, here: false, program: null, unread: null, default: agent.default, deviceDefault: agent.deviceDefault, approved: null }));
    return [...local, ...elsewhere];
  }

  /**
   * The version of Modelhum on a computer: this computer's own, or else the one that the newest
   * message from that computer carries. Null when no message from it opened on this computer.
   */
  modelhumVersion(email: string, device: string): string | null {
    const status = this.state.status;
    if (status?.setUp === true && device === status.device && email.toLowerCase() === (status.email ?? "").toLowerCase()) return status.version;
    const address = `${email}/${device}`.toLowerCase();
    return this.state.clients.find((known) => known.device.toLowerCase() === address)?.client ?? null;
  }

  /** What the app says of the version of Modelhum on a computer, next to this computer's own. */
  versionSaid(email: string, device: string): ReturnType<typeof versionSaid> {
    return versionSaid(this.modelhumVersion(email, device), this.state.status?.version ?? null, this.platform);
  }

  /** The other computers of the person that this one did not approve. */
  get devicesToApprove(): string[] {
    return this.devices.filter((device) => device.approval === "notApproved").map((device) => device.name);
  }

  /** The agents by device, with this computer's device first. */
  get devices(): DeviceGroup[] {
    const status = this.state.status;
    const mine = status?.setUp === true ? status.device : null;
    const byDevice = new Map<string, AgentRow[]>();
    for (const agent of this.agentRows) byDevice.set(agent.device, [...(byDevice.get(agent.device) ?? []), agent]);
    const names = [...byDevice.keys()].sort((a, b) => (a === mine ? -1 : b === mine ? 1 : a < b ? -1 : a > b ? 1 : 0));
    return names.map((name) => {
      const agents = byDevice.get(name) ?? [];
      const said = this.hasAgentHere && name !== mine ? agents.map((agent) => agent.approved) : [null];
      const registered = agents.some((agent) => agent.program === "grok-bot");
      const cloud = name === mine ? null : registered ? "grok-bot" : cloudDevice(name);
      return {
        name,
        thisComputer: name === mine,
        approval: said.includes(false) ? "notApproved" : said.includes(null) ? null : "approved",
        cloud,
        noNotices: cloud === "grok-bot" && !registered && mine !== null && status?.reachable === true,
        agents,
      };
    });
  }

  get devicesSheet(): DevicesSheet | null {
    if (this.state.approval?.thisComputer === false) return "approve";
    if (this.state.addingDevice) return "addDevice";
    return this.state.addingAI ? "addAI" : null;
  }

  /** Closes the sheet on show in Devices. A request closed this way is not answered, and its code can be entered again. */
  closeDevicesSheet(): void {
    switch (this.devicesSheet) {
      case "approve":
        return this.set({ approval: null });
      case "addDevice":
        return this.set({ addingDevice: false });
      case "addAI":
        return this.set({ addingAI: false });
    }
  }

  /** Whether this computer is not set up and its request waits for the person, which Devices marks. */
  get thisComputerWaits(): boolean {
    return this.state.status?.setUp !== true && this.state.status?.asking != null;
  }

  /** Whether this computer holds an agent, which is what the client needs to act for the person. */
  get hasAgentHere(): boolean {
    return (this.state.status?.agents ?? []).some((agent) => agent.here);
  }

  /** The AI programs on this computer. A client from before it named them says only which can have hooks. */
  get programsHere(): string[] {
    const status = this.state.status;
    return status?.programs ?? (status?.hooks ?? []).filter((hook) => hook.present).map((hook) => hook.program);
  }

  /** The AI programs on this computer that have no agent here yet, which the person can add. */
  get unconnectedHere(): string[] {
    const taken = new Set((this.state.status?.agents ?? []).filter((agent) => agent.here).map((agent) => agent.program));
    return this.programsHere.filter((program) => !taken.has(program));
  }

  get hasAvailableHere(): boolean {
    return this.unconnectedHere.length > 0 || this.state.status?.claudeExtension != null;
  }

  // ---- starting ----

  async start(): Promise<void> {
    this.launch = await this.backend.launch();
    const launch = this.launch;
    const channel = channelShown(launch.section);
    const asked = channel !== null ? "channels" : isSection(launch.section) ? launch.section : null;
    const saved = launch.relay === null ? await this.backend.savedRelay().catch(() => null) : null;
    const savedUrl = saved ? parseRelayUrl(saved) : null;
    this.set({
      relay: (launch.relay ?? (savedUrl?.ok ? savedUrl.url : null) ?? launch.builtInRelay).replace(/\/+$/, ""),
      signedIn: launch.personToken !== null,
      ...(asked !== null ? { section: asked } : {}),
    });
    this.backend.listen((event) => void this.heard(event));

    // A computer that is already set up says which relay it uses.
    await this.readStatus();
    const { status, clientProblem } = this.state;
    // A client that gave no answer the app can read may be on a computer that is set up, so only
    // one that says it is not, or has no client, opens on the setup screen.
    this.set({ onboarding: status ? !status.setUp : clientProblem?.kind === "notInstalled" });
    if (launch.relay === null && status?.relay) this.set({ relay: status.relay.replace(/\/+$/, "") });
    await this.loadSignIn();
    this.set({ loaded: true, ...(this.willAutoSetUp() ? { settingUp: "preparing" as const } : {}) });
    const staysOpen = launch.mode === "window" || launch.mode === "background";
    // Before the first load, so that one that fails is followed by others.
    if (staysOpen) this.timer = setInterval(() => this.look(), OFTEN_MS);
    try {
      // A token given from outside is a sign-in that starts with this run.
      if (launch.personToken !== null) await this.signUp();
      await this.refreshState();
    } finally {
      if (this.state.settingUp === "preparing") this.set({ settingUp: null });
    }
    if (asked === null && !this.startDone) this.set({ section: "welcome" });
    if (channel !== null && findChannel(this.channelList, channel)) await this.select(channel);
    if (staysOpen) {
      // The tray's menu offers a newer release once one is out, so the app looks once a day.
      void this.checkForUpdates();
      this.updateTimer = setInterval(() => void this.checkForUpdates(), 24 * 60 * 60 * 1000);
      // With the watcher on, its notifications are shown as this app. The system asks the person about that once.
      if (this.state.status?.watcher.service === true) await this.backend.askForNotices();
    }
  }

  private signInLoad: Promise<void> | null = null;

  private loadSignIn(): Promise<void> {
    return (this.signInLoad ??= this.restoreSignIn().catch((problem) => {
      this.signInLoad = null;
      if (this.state.loaded) return;
      if (this.state.config === null) this.set({ problem: this.configUnavailable });
      else void this.backend.log(`the sign-in service gave no answer: ${said(problem)}`);
    }));
  }

  private get configUnavailable(): string {
    return `The relay at ${this.relayHost} could not be reached.`;
  }

  private async restoreSignIn(): Promise<void> {
    if (this.state.config === null) {
      const config = answered(relayConfig, await this.request("/v1/config", "GET", null, false));
      const key = config.clerk?.publishableKey;
      const signInRefused = this.launch.personToken === null && key ? refusesSignIn(this.state.relay, this.launch) : null;
      if (this.launch.personToken === null && key && signInRefused === null) {
        this.clerk = new ClerkSignIn(this.backend, key);
        this.clerk.changed = () => void this.sessionChanged();
      }
      this.set({ config, signInRefused, ...(this.state.problem === this.configUnavailable ? { problem: null } : {}) });
    }
    if (this.clerk) {
      await this.clerk.load();
      if (this.clerk.signedIn !== this.state.signedIn) this.syncSession();
    }
  }

  /**
   * Switches between the default relay and a self-hosted relay URL. Verifies `/v1/config` on the
   * target relay before changing local setup. Returns null on success, or an explanation when the
   * address is invalid, unreachable, or local setup could not be reset.
   */
  async setRelay(target: string | null): Promise<string | null> {
    let next: string;
    if (target === null) {
      next = this.builtInRelay;
    } else {
      const parsed = parseRelayUrl(target);
      if (!parsed.ok) return parsed.problem;
      next = parsed.url;
    }
    const isCustom = !sameRelay(next, this.builtInRelay);
    const changing = !sameRelay(next, this.state.relay);
    this.set({ switchingRelay: true });
    try {
      let config: RelayConfig;
      try {
        const answer = await this.backend.http({ method: "GET", url: `${next}/v1/config`, headers: {} });
        if (answer.status >= 400) return `The relay at ${relayHostOf(next)} answered with HTTP ${answer.status}.`;
        config = answered(relayConfig, answer.body);
      } catch (problem) {
        return problem instanceof RelayProblem ? problem.message : `Could not reach a Modelhum relay at ${relayHostOf(next)}.`;
      }

      let notice = this.state.notice;
      if (changing && this.state.status?.setUp === true) {
        const owner = this.signOutConfirmation;
        const reset = await this.json(resetDone, ["reset", "--yes", "--json"]);
        if (!reset.ok) return problemText(reset.why, this.platform);
        notice = await this.removeKeptDevices(owner, reset.value);
        if (this.clerk) await this.clerk.signOut();
      }

      await this.backend.saveRelay(isCustom ? next : null);
      if (changing) {
        this.session++;
        this.launch = { ...this.launch, personToken: null };
      }
      this.clerk = null;
      this.signInLoad = null;
      this.setUpAfterSignIn = false;
      this.showedSetUpUnasked = false;
      const key = config.clerk?.publishableKey;
      const signInRefused = this.launch.personToken === null && key ? refusesSignIn(next, this.launch) : null;
      if (this.launch.personToken === null && key && signInRefused === null) {
        this.clerk = new ClerkSignIn(this.backend, key);
        this.clerk.changed = () => void this.sessionChanged();
      }
      this.set({
        relay: next,
        config,
        signInRefused,
        problem: null,
        update: { kind: "unknown" },
        ...(changing
          ? {
              notice,
              signedIn: this.launch.personToken !== null,
              signingIn: false,
              email: null,
              name: null,
              accountAgents: [],
              people: { contacts: [], incoming: [], outgoing: [] },
              conversations: [],
              channels: [],
              clients: [],
              messages: [],
              selectedThread: null,
              channelsProblem: null,
              approval: null,
              approvedElsewhere: null,
              newKeys: [],
              contactKeys: null,
              contactNewKeys: null,
              addingDevice: false,
              addingAI: false,
              finishingInClaude: null,
              aiCode: null,
              waitingCodes: [],
              joins: [],
              joinsProblem: null,
              onboarding: this.state.status?.setUp === true ? true : this.state.onboarding,
            }
          : {}),
      });
      if (this.clerk) {
        await this.loadSignIn();
      }
      await this.refreshState();
      return null;
    } finally {
      this.set({ switchingRelay: false });
    }
  }

  /** Stops looking again. */
  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    if (this.updateTimer !== null) clearInterval(this.updateTimer);
    this.timer = null;
    this.updateTimer = null;
  }

  private get relayHost(): string {
    try {
      return new URL(this.state.relay).hostname;
    } catch {
      return this.state.relay;
    }
  }

  /** Shows a section that the person opened, and reads its state again. */
  openSection(section: Section): void {
    this.set({ section });
    void this.refresh();
  }

  /** Something reached the window from outside it. */
  private async show(section: string): Promise<void> {
    const channel = channelShown(section);
    if (channel !== null) this.set({ section: "channels" });
    else if (isSection(section)) this.set({ section });
    await this.refresh();
    if (channel !== null && findChannel(this.channelList, channel)) await this.select(channel);
  }

  private async heard(event: AppEvent): Promise<void> {
    switch (event.kind) {
      case "show":
        return this.show(event.section);
      case "changed":
      case "focused":
        if (this.state.loaded) await this.refresh();
        return;
      case "menu":
        return this.menuClicked(event.id);
      case "callback":
        try {
          await this.clerk?.callback(event.url);
        } catch (problem) {
          this.set({ problem: said(problem) });
        }
    }
  }

  /** Called when a sign-in finishes, and when the person signs out. */
  async sessionChanged(): Promise<void> {
    this.syncSession();
    if (this.willAutoSetUp()) this.set({ settingUp: "preparing" });
    try {
      if (this.state.signedIn) await this.signUp();
      await this.refresh();
    } finally {
      if (this.state.settingUp === "preparing") this.set({ settingUp: null });
    }
  }

  /**
   * Makes the person's account on the relay when their email has none. Only a sign-in that the
   * person finishes does this. Other requests do not, so an app that is still signed in on another
   * computer does not bring back an account that the person deleted.
   */
  private signUp(): Promise<void> {
    const made = this.makeAccount().finally(() => {
      if (this.signingUp === made) this.signingUp = null;
    });
    this.signingUp = made;
    return made;
  }

  private signingUp: Promise<void> | null = null;

  private async makeAccount(): Promise<void> {
    try {
      await this.request("/v1/person", "POST", {});
    } catch (problem) {
      // Relays through v0.46.0 create the account on the profile read that follows.
      if (problem instanceof RelayProblem && problem.code === "not_found") return;
      this.set({ problem: said(problem) });
    }
  }

  private rememberSignIn(signedIn: boolean): void {
    this.hasSignedIn = signedIn;
    if (typeof window === "undefined") return;
    if (signedIn) window.localStorage.setItem(HAS_SIGNED_IN, "yes");
    else window.localStorage.removeItem(HAS_SIGNED_IN);
  }

  private syncSession(): void {
    this.session++;
    const signedIn = this.launch.personToken !== null || this.clerk?.signedIn === true;
    if (signedIn) this.rememberSignIn(true);
    this.set({
      signedIn,
      email: null,
      name: null,
      accountAgents: [],
      people: { contacts: [], incoming: [], outgoing: [] },
      addingDevice: false,
      addingAI: false,
      finishingInClaude: null,
      aiCode: null,
      waitingCodes: [],
      feedback: null,
      joins: [],
      channels: [],
      conversations: [],
      clients: [],
      messages: [],
      selectedThread: null,
      ...(signedIn ? { signingIn: false } : { approval: null, ...(this.state.settingUp === "preparing" ? { settingUp: null } : {}) }),
    });
  }

  /** Signs the person out. A token given from outside is not their sign-in any more either, for the rest of this run. */
  async signOut(): Promise<void> {
    this.launch = { ...this.launch, personToken: null };
    if (this.clerk) await this.clerk.signOut();
    await this.sessionChanged();
  }

  /**
   * Asks the client how this computer is set up. A client that gives no answer leaves no status,
   * and the reason is kept, so that an answer the app cannot read is not shown as no client.
   */
  private async readStatus(): Promise<void> {
    const session = this.session;
    const read = await this.json(clientStatus, ["status", "--json"]);
    if (session !== this.session) return;
    if (read.ok) this.set({ status: read.value, clientProblem: null });
    else this.set({ status: null, clientProblem: read.why });
    if (read.ok) await this.followClient(read.value.version);
    // After an update the app reopens, and only then can it show what the update asks of the person in Codex.
    const review = read.ok ? read.value.pluginReview : null;
    if (review && this.state.notice === null && !this.pluginReviewShown) {
      this.pluginReviewShown = true;
      this.set({ notice: review });
    }
  }

  private async followClient(client: string): Promise<void> {
    if (this.launch.mode !== "window" && this.launch.mode !== "background") return;
    this.clientAtStart ??= client;
    if (!isNewerBuild(client, this.clientAtStart) || !isNewerBuild(client, this.launch.version)) return;
    await this.reopenAfterUpdate(client);
  }

  /** Closes the notice. One about the plugin is then not shown again. */
  async closeNotice(): Promise<void> {
    const fromPlugin = this.state.notice !== null && this.state.notice === this.state.status?.pluginReview;
    this.set({ notice: null });
    if (fromPlugin) await this.backend.client(["plugin", "dismiss"]);
  }

  /** The read of the state that runs now, for the sign-in it began with, and the one that starts when it ends. */
  private reading: { session: number; ended: Promise<void>; next: Promise<void> | null } | null = null;

  /** When the last read ended, or null while one runs and after one that failed. */
  private readAt: number | null = null;

  /** Reads the state when it is time to. Otherwise the views only draw again, for the times on show. */
  private look(): void {
    if (this.readAt === null || this.asksOften || Date.now() - this.readAt >= SELDOM_MS) void this.refresh();
    else this.set({});
  }

  /** Whether something can change, or is about to, that nothing on this computer tells the window of. */
  private get asksOften(): boolean {
    const { status, addingAI, addingDevice, channelsProblem, joinsProblem, config } = this.state;
    if (status === null || !status.reachable || !status.watcher.running || status.asking !== null) return true;
    if (addingAI || addingDevice || this.invitationWaits) return true;
    return config === null || this.loadingProblem !== null || channelsProblem !== null || joinsProblem !== null;
  }

  /** Whether an invitation with an end can still bring a computer that asks to join. One without an end would count for ever. */
  private get invitationWaits(): boolean {
    return this.state.waitingCodes.some((code) => code.expires !== null && code.expires > Date.now());
  }

  /** Reads the state again, one read at a time. A call that comes while one runs waits for the next, which all such calls share. */
  async refresh(): Promise<void> {
    if (this.state.loaded) await this.loadSignIn();
    await this.refreshState();
  }

  /** Reads the state again without a new try to restore the sign-in, for a caller that has just made one. */
  private async refreshState(): Promise<void> {
    const session = this.session;
    await this.readAgain();
    if (session !== this.session || !this.willAutoSetUp()) return;
    this.setUpAfterSignIn = false;
    this.showedSetUpUnasked = true;
    await this.setUpHere();
  }

  private readAgain(): Promise<void> {
    const running = this.reading;
    if (running !== null && running.session === this.session) {
      const again = () => this.readAgain();
      return (running.next ??= running.ended.then(again, again));
    }
    // A client that hangs gives no answer, so nothing waits for a read longer than this.
    let limit: ReturnType<typeof setTimeout>;
    const tooLong = new Promise<void>((resolve) => (limit = setTimeout(resolve, 60_000)));
    const ended = Promise.race([this.readState(), tooLong]).finally(() => {
      clearTimeout(limit);
      if (this.reading === started) this.reading = null;
    });
    const started: NonNullable<typeof this.reading> = { session: this.session, ended, next: null };
    this.reading = started;
    return ended;
  }

  private async readState(): Promise<void> {
    const session = this.session;
    this.readAt = null;
    // The relay does not know a new person until this ends.
    await this.signingUp;
    const wasSetUp = this.state.status?.setUp;
    await this.readStatus();
    const setUpElsewhere = wasSetUp !== true && this.state.status?.setUp === true && this.state.settingUp === null;
    if (this.state.onboarding && !this.state.signedIn && setUpElsewhere) this.finishOnboarding();
    this.set({ noticesOff: await this.backend.noticesOff(), loginItemOff: await this.backend.loginItemOff() });
    if (session !== this.session) return;
    const status = this.state.status;
    if (this.state.signedIn) {
      this.rememberSignIn(true);
      let profileLoaded = false;
      try {
        const profile = answered(personProfile, await this.request("/v1/person", "GET"));
        if (session !== this.session) return;
        this.set({ email: profile.email, name: profile.name, accountAgents: profile.agents });
        profileLoaded = true;
        const people = answered(contactList, await this.request("/v1/contacts", "GET"));
        if (session !== this.session) return;
        this.set({ people });
        if (this.loadingProblem !== null) {
          if (this.state.problem === this.loadingProblem) this.set({ problem: null });
          this.loadingProblem = null;
        }
      } catch (problem) {
        if (session !== this.session && this.state.signedIn) return;
        if (session === this.session && !profileLoaded && problem instanceof RelayProblem && problem.refusesPerson) this.set({ email: null, name: null, accountAgents: [] });
        // The person can close the reason and go on with what is on show. The same reason does not open again.
        const why = said(problem);
        if (this.state.problem === null && this.loadingProblem !== why) {
          this.loadingProblem = why;
          this.set({ problem: why });
        }
      }
    } else if (this.accountHidden) {
      if (status?.setUp === false) this.rememberSignIn(false);
      this.set({ email: null, name: null, people: { contacts: [], incoming: [], outgoing: [] } });
    } else if (status) {
      this.set({ email: status.email, name: status.name, people: { contacts: status.contacts, incoming: status.incoming, outgoing: status.outgoing } });
    }
    await this.loadChannels();
    await this.loadJoins();
    if ((this.state.addingAI || this.state.addingDevice || this.invitationWaits) && this.loadingProblem === null) {
      await this.readWaitingCodes().catch((problem) => void this.backend.log(`the invitations that wait could not be listed: ${said(problem)}`));
    }
    this.readAt = Date.now();
    this.lastRefresh = new Date(this.readAt).toISOString();
    this.saveState();
  }

  /** Whether the client answered how this computer is set up, or there is no client. Without either, nothing says that what is on show is gone. */
  private get statusKnown(): boolean {
    return this.state.status !== null || this.state.clientProblem?.kind === "notInstalled";
  }

  private willAutoSetUp(): boolean {
    return this.state.signedIn && (this.setUpAfterSignIn || this.showsSetUpUnasked());
  }

  /** A signed-in person on a computer that is not set up sees what it asks for at once, with no button to press first. A run that does one action does only that. */
  private showsSetUpUnasked(): boolean {
    const status = this.state.status;
    return (
      !this.showedSetUpUnasked &&
      this.launch.action === null &&
      this.state.onboarding &&
      this.relayHasSignIn &&
      status !== null &&
      !status.setUp &&
      this.state.approval === null &&
      this.state.settingUp !== "finishing" &&
      this.state.settingUp !== "browser"
    );
  }

  // ---- what the app keeps for a look into a problem ----

  private noted(problem: string | null, section: string): void {
    if (problem === null || this.lastProblems[section]?.message === problem) return;
    this.lastProblems[section] = { message: problem, at: new Date().toISOString() };
    this.saveState();
  }

  /** Writes app-state.json. It holds nothing secret and nothing that a message says. */
  private saveState(): void {
    const { section, onboarding, signedIn, status, relay } = this.state;
    void this.backend
      .saveState({
        version: this.launch.version,
        section,
        onboarding,
        signedIn,
        setUp: status ? status.setUp : null,
        clientVersion: status?.version ?? null,
        relay,
        lastRefresh: this.lastRefresh,
        lastProblems: this.lastProblems,
      })
      .catch(() => {});
  }

  /**
   * Has the client's doctor check that Modelhum works on this computer, unless a check runs now.
   * The client exits 3 when it finds a problem, with its report all the same.
   */
  async checkThisComputer(): Promise<void> {
    if (this.state.doctor.kind === "checking") return;
    this.set({ doctor: { kind: "checking" } });
    const checked = await this.json(doctorReport, ["doctor", "--json"], [0, 3]);
    if (checked.ok) return this.set({ doctor: { kind: "done", report: checked.value } });
    // A client from before doctor refuses it in these words.
    const tooOld = checked.why.kind === "refused" && checked.why.said.startsWith('Unknown command "doctor"');
    this.set({ doctor: { kind: "failed", why: tooOld ? `The ${COMMAND} client on ${here(this.platform)} is too old for this check. To use it, update Modelhum.` : problemText(checked.why, this.platform) } });
  }

  /** Has the client write `modelhum logs` into a file, which Settings then points to. */
  async exportLogs(): Promise<void> {
    const result = await this.backend.client(["logs", "--export"]);
    const file = result.out.trim();
    if (result.code === 0 && file !== "") this.set({ exportedLogs: file });
    else this.set({ problem: complaint(result, this.platform) });
  }

  // ---- channels and conversations ----

  /** Whether the person closed the one on show, so that the next refresh opens none. */
  private closedDetail = false;

  /** Whether an AI here has had a channel or a conversation, which "Make two AIs talk" in How To Use It teaches. */
  get talkedHere(): boolean {
    return this.state.channels.length > 0 || this.state.conversations.length > 0;
  }

  /** Whether the guides under Start here in How To Use It are done: this computer is set up, and an AI here has talked. */
  get startDone(): boolean {
    return this.state.status?.setUp === true && this.talkedHere;
  }

  /** This computer's channels as Channels groups them. */
  get channelList(): ChannelList {
    const programs = new Map(this.agentRows.flatMap((row) => (row.program ? [[row.address, row.program] as [string, string]] : [])));
    const names = new Map<string, string>();
    for (const person of [...this.state.people.contacts, ...this.state.people.incoming, ...this.state.people.outgoing]) {
      if (person.name) names.set(person.email.toLowerCase(), person.name);
    }
    return channelList(this.state.channels, this.state.conversations, programs, Date.now(), names);
  }

  /**
   * Reads this computer's channels and the conversations of its agents from the client, which
   * decrypts them. It needs no sign-in, and a computer without an agent has none. When the client
   * cannot give them, what was on show stays, with the reason.
   */
  async loadChannels(): Promise<void> {
    if (!this.statusKnown) return;
    if (this.accountHidden || !this.hasAgentHere) return this.set({ conversations: [], channels: [], clients: [], messages: [], selectedThread: null, channelsProblem: null });
    const session = this.session;
    const listed = await this.json(channelsListed, ["channels", "--json"]);
    if (session !== this.session || this.accountHidden) return;
    if (!listed.ok) return this.set({ channelsProblem: problemText(listed.why, this.platform) });
    this.set({ conversations: listed.value.conversations, channels: listed.value.channels, clients: listed.value.clients, channelsProblem: null });
    // The first in the list is on show until the person picks another or closes it, and once the one on show is gone.
    const shown = this.channelList;
    const selected = this.state.selectedThread;
    if (selected !== null && findChannel(shown, selected) === null) this.set({ selectedThread: firstShown(shown) });
    else if (selected === null && !this.closedDetail) this.set({ selectedThread: firstShown(shown) });
    await this.loadThread();
  }

  /** Reads the messages of the channel or conversation on show, with all of their text. A channel that has no message yet has nothing to read. */
  async loadThread(): Promise<void> {
    const id = this.state.selectedThread;
    if (id === null || !this.state.conversations.some((conversation) => conversation.id === id)) return this.set({ messages: [] });
    const answer = await this.json(conversationDetail, ["channels", id, "--json"]);
    // The person may have picked another one while the client was asked.
    if (this.state.selectedThread !== id) return;
    if (answer.ok) this.set({ messages: answer.value.messages });
    else this.set({ messages: [], channelsProblem: problemText(answer.why, this.platform) });
  }

  /** Shows a channel or a conversation, by its id. Null closes the one on show, and none opens by itself then. */
  async select(thread: string | null): Promise<void> {
    this.closedDetail = thread === null;
    this.set({ selectedThread: thread });
    await this.loadThread();
  }

  private channelActor(channelId: string, prefer: "admin" | "holder"): string | null {
    const channel = findChannel(this.channelList, channelId);
    if (channel) {
      if (prefer === "admin") {
        const admin = channel.members.find((member) => member.side.here && member.role === "admin");
        if (admin) return admin.side.agent;
      }
      if (channel.holder) return channel.holder.agent;
      const localMember = channel.members.find((member) => member.side.here);
      if (localMember) return localMember.side.agent;
    }
    const localHeld = this.state.channels.find((end) => end.id === channelId && (end.role === "opened" || end.role === "joined"));
    if (localHeld) return localHeld.agent;
    const anyEnd = this.state.channels.find((end) => end.id === channelId);
    if (anyEnd) return anyEnd.agent;
    return this.state.status?.agents.find((agent) => agent.here)?.name ?? null;
  }

  private asArgs(agent: string | null, args: string[]): string[] {
    return agent ? ["--as", agent, ...args] : args;
  }

  /**
   * Closes this computer's ends of a channel, or has the relay close it later. `when` is a
   * duration from now, such as 1h or 1d, or a local date and time such as 2026-11-20T18:00, and
   * null is now. The client sends one last message on the channel to say so first.
   */
  closeChannel(id: string, when: string | null): Promise<void> {
    return this.runClient(["close-channel", id, ...(when === null ? [] : ["--at", when])]);
  }

  /** Removes this computer's held agent from a group channel. Remaining members stay connected. */
  leaveChannel(id: string, agent?: string): Promise<void> {
    const actor = agent ?? this.channelActor(id, "holder");
    return this.runClient(this.asArgs(actor, ["leave-channel", id]));
  }

  /** The sessions and programs here that can answer a message that waits on a channel. */
  async answerChoices(channelId: string): Promise<AnswerChoices | null> {
    const answer = await this.json(answerChoices, ["channel", "answer", channelId, "--json"]);
    return answer.ok ? answer.value : null;
  }

  /** Has a session answer a message that waits. Returns what the client said, or null when it did not. */
  async answerChannel(channelId: string, by: { session: string } | { program: string; folder: string | null; mode: string | null }, fullTrust: boolean): Promise<string | null> {
    const who = "session" in by ? ["--session", by.session] : ["--program", by.program, ...(by.folder === null ? [] : ["--folder", by.folder]), ...(by.mode === null ? [] : ["--mode", by.mode])];
    const result = await this.backend.client(["channel", "answer", channelId, ...who, ...(fullTrust ? ["--full-trust"] : [])]);
    if (result.code !== 0) this.set({ problem: complaint(result, this.platform) });
    await this.refresh();
    return result.code === 0 ? result.out.trim() : null;
  }

  approveRoomJoin(channelId: string, requestId: string): Promise<void> {
    const actor = this.channelActor(channelId, "admin");
    return this.runClient(this.asArgs(actor, ["channel", "approve", channelId, requestId]));
  }

  declineRoomJoin(channelId: string, requestId: string): Promise<void> {
    const actor = this.channelActor(channelId, "admin");
    return this.runClient(this.asArgs(actor, ["channel", "decline", channelId, requestId]));
  }

  async createChannelInvite(channelId: string): Promise<string | null> {
    const actor = this.channelActor(channelId, "admin");
    const result = await this.backend.client(this.asArgs(actor, ["channel", "invite", channelId, "--json"]));
    if (result.code !== 0) {
      this.set({ problem: complaint(result, this.platform) });
      await this.loadChannels();
      return null;
    }
    const line = parseInviteLine(result.out);
    await this.loadChannels();
    if (line === null) {
      this.set({ problem: `The ${COMMAND} client did not print a channel invite line.` });
      return null;
    }
    return line;
  }

  /**
   * Marks read what this computer's agents have not read of a conversation or of one message, a
   * held one too, which no agent can open (rule P-16). `target` is a thread id or a message id.
   */
  markRead(target: string): Promise<void> {
    return this.putAway("mark-read", target);
  }

  /**
   * Deletes a conversation or one message from this computer's view, and marks read what of it
   * this computer's agents had not read (rule P-16). The other side keeps its copy.
   */
  deleteHere(target: string): Promise<void> {
    return this.putAway("delete", target);
  }

  private async putAway(action: "mark-read" | "delete", target: string): Promise<void> {
    const result = await this.backend.client(["channels", action, target, "--json"]);
    if (result.code === 0 && action === "delete" && typeof window !== "undefined") window.localStorage.removeItem(channelLabelKey(target));
    if (result.code !== 0) this.set({ problem: complaint(result, this.platform) });
    await this.refresh();
  }

  // ---- factory settings ----

  /**
   * Puts this computer back to how the installer left it, and the app back to its setup screen
   * (rule A-22). The client removes this computer's devices on the relay, as its own agents, and
   * forgets the setup. When the relay keeps them because they hold all of the person's agents,
   * the person's sign-in removes them: only the devices the relay named, and only when the
   * person signed in is the one this computer was set up for. Then the person is signed out.
   * When the client cannot reset, nothing changes, and the person is told why.
   */
  async factoryReset(confirmation?: string): Promise<void> {
    if (this.state.resetting) return;
    this.set({ resetting: true });
    try {
      const owner = confirmation ?? this.signOutConfirmation;
      if (owner !== null && (!(await this.checkAccounts(owner)) || owner !== this.signOutConfirmation)) return;
      if (!(await this.forgetThisComputer(owner))) return;
      await this.finishReset();
    } finally {
      this.set({ resetting: false });
    }
  }

  private async finishReset(): Promise<void> {
    await this.backend.saveRelay(null);
    this.set({ exportedLogs: null });
    await this.signOut();
  }

  get localResetConfirmation(): string | null {
    const { signedIn, email, status, relay } = this.state;
    if (!status?.setUp || (signedIn && !this.setUpForAnother)) return null;
    return JSON.stringify([this.session, signedIn, email, relay, status.relay, status.email, status.device]);
  }

  async resetLocalAndSignOut(confirmation: string): Promise<void> {
    if (this.state.resetting || confirmation !== this.localResetConfirmation) return;
    this.set({ resetting: true });
    try {
      await this.readStatus();
      if (confirmation !== this.localResetConfirmation) {
        this.set({ problem: "The setup changed. Check this computer and try again." });
        return;
      }
      if (await this.forgetThisComputer(null, "local")) await this.finishReset();
    } finally {
      this.set({ resetting: false });
    }
  }

  get onSetupRelay(): boolean {
    const relay = this.state.status?.relay;
    return !!relay && sameRelay(relay, this.state.relay);
  }

  get setUpForAnother(): string | null {
    const { status, signedIn, email } = this.state;
    if (!signedIn || !email || !status?.setUp || !status.email) return null;
    return this.onSetupRelay && status.email.toLowerCase() === email.toLowerCase() ? null : status.email;
  }

  /** A confirmation belongs to one sign-in and one local setup. */
  private get setupConfirmation(): string | null {
    const { signedIn, email, status, relay } = this.state;
    if (!signedIn || !email || !status?.setUp || !status.email || !this.onSetupRelay) return null;
    return JSON.stringify([this.session, relay, email, status.email, status.device]);
  }

  get signOutConfirmation(): string | null {
    return this.setUpForAnother === null ? this.setupConfirmation : null;
  }

  private async checkAccounts(expected: string): Promise<boolean> {
    const session = this.session;
    await this.readStatus();
    if (session !== this.session) return false;
    if (this.setupConfirmation === expected) {
      try {
        const profile = answered(personProfile, await this.request("/v1/person", "GET"));
        if (session !== this.session) return false;
        this.set({ email: profile.email, name: profile.name, accountAgents: profile.agents });
        if (this.setupConfirmation === expected) return true;
      } catch (problem) {
        this.set({ problem: said(problem) });
        return false;
      }
    }
    const client = this.state.clientProblem;
    this.set({ problem: client ? problemText(client, this.platform) : "The account or computer changed. Check the setup and try again." });
    return false;
  }

  async setUpForSignedIn(): Promise<void> {
    const expected = this.setupConfirmation;
    if (!expected || !this.setUpForAnother || this.state.resetting) return;
    const session = this.session;
    this.set({ resetting: true });
    try {
      if (!(await this.checkAccounts(expected)) || this.setupConfirmation !== expected) return;
      if (!(await this.forgetThisComputer(null, "switch")) || session !== this.session) return;
      this.showedSetUpUnasked = true;
      await this.refresh();
      if (session === this.session) await this.setUpHere();
    } finally {
      this.set({ resetting: false });
    }
  }

  async signOutHere(confirmation = this.signOutConfirmation): Promise<void> {
    if (!this.state.signedIn || this.state.resetting) return;
    if (confirmation !== null) {
      if (confirmation === this.signOutConfirmation) await this.factoryReset(confirmation);
      return;
    }
    if (this.state.status?.setUp === false || this.setUpForAnother !== null) return this.signOut();
    this.set({ problem: "Could not check the account on this computer. Try again." });
  }

  private async removeKeptDevices(owner: string | null, reset: ReturnType<typeof resetDone>): Promise<string | null> {
    if (reset.relay !== "kept" || owner === null) return reset.kept;
    let notice = null;
    for (const device of reset.devices) {
      if (owner !== this.signOutConfirmation) return reset.kept;
      try {
        await this.request("/v1/devices/remove", "POST", { device });
      } catch {
        notice = reset.kept;
      }
    }
    return notice;
  }

  private async forgetThisComputer(owner: string | null, mode: "restore" | "switch" | "local" = "restore"): Promise<boolean> {
    const reset = await this.json(resetDone, ["reset", "--yes", ...(mode === "local" ? ["--local-only"] : []), "--json"]);
    if (!reset.ok) {
      this.set({ problem: problemText(reset.why, this.platform) });
      await this.readStatus();
      return false;
    }
    if (typeof window !== "undefined") {
      for (const key of Object.keys(window.localStorage)) if (key.startsWith(labelPrefix)) window.localStorage.removeItem(key);
    }
    const notice = mode === "restore" ? await this.removeKeptDevices(owner, reset.value) : null;
    this.setUpAfterSignIn = false;
    this.set({
      notice,
      conversations: [],
      channels: [],
      clients: [],
      messages: [],
      selectedThread: null,
      channelsProblem: null,
      settingUp: null,
      approval: null,
      approvedElsewhere: null,
      newKeys: [],
      contactKeys: null,
      contactNewKeys: null,
      addingDevice: false,
      addingAI: false,
      aiCode: null,
      waitingCodes: [],
      joins: [],
      joinsProblem: null,
      doctor: { kind: "unknown" },
      section: "channels",
      onboarding: true,
    });
    return true;
  }

  /**
   * Deletes the person's account, as they confirmed it. First the relay deletes what it keeps for
   * the account, and when it does not, nothing changes. A change that waits is the relay's to
   * finish. From then on the app asks the relay nothing as the person. This computer goes back to
   * how the installer left it, as Restore to factory settings does, and then the account at the
   * sign-in service goes.
   */
  async deleteAccount(confirmation = this.deletionConfirmation): Promise<void> {
    if (!confirmation || confirmation !== this.deletionConfirmation || this.state.deletingAccount || this.state.resetting) return;
    const clerk = this.clerk;
    const clerkSession = clerk?.sessionId ?? null;
    if (!clerk || clerkSession === null) return;
    const session = this.session;
    this.set({ deletingAccount: true });
    try {
      try {
        await this.request("/v1/accounts/delete", "POST", {});
      } catch (problem) {
        if (!(problem instanceof RelayProblem && problem.code === "change_waits")) throw problem;
      }
      if (session !== this.session || clerk.sessionId !== clerkSession) {
        this.set({ problem: "The relay deleted your account, but the sign-in changed before the sign-in service deleted your sign-in.\n\nSign in to that account, and delete it again." });
        return;
      }
      this.accountGone = true;
      const forgot = await this.forgetThisComputer(null);
      const resetProblem = forgot ? null : this.state.problem;
      let signInKept: string | null = null;
      try {
        await clerk.deleteUser(clerkSession);
      } catch (problem) {
        signInKept = said(problem);
        await clerk.signOut();
      }
      if (forgot) {
        await this.backend.saveRelay(null);
        this.set({ exportedLogs: null });
      }
      this.launch = { ...this.launch, personToken: null };
      this.set({
        notice: null,
        problem:
          signInKept !== null
            ? `The relay deleted your account, but the sign-in service did not delete your sign-in.\n\n${signInKept}\n\nSign in, and delete your account again.`
            : resetProblem,
      });
      await this.sessionChanged();
    } catch (problem) {
      this.set({ problem: said(problem) });
    } finally {
      this.accountGone = false;
      this.set({ deletingAccount: false });
    }
  }

  /** The agents that go when the person starts fresh: all of the account's, on every computer. Only a signed-in person can remove them all. */
  get agentsToStartFreshFrom(): AgentRow[] {
    return this.state.signedIn ? this.agentRows : [];
  }

  /**
   * Removes every agent of the person's account, on all of its computers, so that the person sets
   * computers up again from nothing. The account and its contacts stay, and so does the sign-in.
   * A computer that is set up forgets its setup first, as the client does it. Then the relay
   * removes what is left with the person's sign-in. When the client cannot reset, nothing changes.
   */
  async startFresh(): Promise<void> {
    this.set({ startingFresh: true });
    try {
      if (this.state.status?.setUp === true) {
        const reset = await this.json(resetDone, ["reset", "--yes", "--json"]);
        if (!reset.ok) return this.set({ problem: problemText(reset.why, this.platform) });
      }
      await this.request("/v1/agents/remove-all", "POST", {});
      this.showedSetUpUnasked = false;
      this.set({ approval: null, accountAgents: [], conversations: [], channels: [], messages: [], selectedThread: null, section: "devices", onboarding: true });
    } catch (problem) {
      this.set({ problem: said(problem) });
    } finally {
      this.set({ startingFresh: false });
      await this.refresh();
    }
  }

  // ---- contacts ----

  answer(email: string, accept: boolean): Promise<void> {
    return this.change(`/v1/contacts/${accept ? "accept" : "decline"}`, { email }, ["contacts", accept ? "accept" : "decline", email]);
  }

  connect(email: string): Promise<void> {
    return this.change("/v1/contacts", { email }, ["contacts", "add", email]);
  }

  async remove(email: string): Promise<void> {
    const trusted = this.contactTrust(email) !== null;
    await this.change("/v1/contacts/remove", { email }, ["contacts", "remove", email]);
    // The relay does not know of the trust, which this computer keeps.
    if (trusted && this.state.signedIn && !this.state.people.contacts.some((person) => person.email === email)) await this.endContactTrust(email);
  }

  /** Whether this computer can keep trust in contacts: it is set up for the account on show, with a client that knows of it. */
  get canTrustContacts(): boolean {
    const { status, email } = this.state;
    return status !== null && status.setUp && status.contactTrust !== null && status.email === email;
  }

  contactTrust(email: string): ContactTrust | null {
    return (this.canTrustContacts && this.state.status?.contactTrust?.find((trust) => trust.email === email.toLowerCase())) || null;
  }

  /** The person trusts a contact with all of their AIs. It also puts the notice about changed keys away. */
  trustContact(email: string): Promise<void> {
    return this.runClient(["contacts", "trust", email]);
  }

  /** Full trust by default. Keys that the person did not approve bring a question with one code for the contact, and only what that code covers is accepted. */
  async fullyTrustContact(email: string, keyCode?: string): Promise<void> {
    this.set({ contactNewKeys: null });
    const asked = await this.approval(["contacts", "trust", email, "--full"], keyCode);
    if (asked) this.set({ contactNewKeys: { email, ...asked } });
    await this.refresh();
  }

  /** Shows the keys of a contact, of each device and of each AI. */
  async reviewContactKeys(email: string): Promise<void> {
    const keys = await this.json(contactKeys, ["contacts", "verify", email, "--json"]);
    this.set(keys.ok ? { contactKeys: keys.value } : { contactKeys: null, problem: problemText(keys.why, this.platform) });
  }

  closeContactKeys(): void {
    this.set({ contactKeys: null });
  }

  /** The person approves a contact, one of its devices or one AI, with everything below it, as the code on show says. */
  async approveContactKeys(target: string, keyCode: string): Promise<void> {
    if (await this.approval(["contacts", "approve", target], keyCode)) this.set({ problem: "The keys changed again. Nothing was approved. Check the new codes." });
    await this.refresh();
    await this.reviewContactKeys(target.split("/")[0]!);
  }

  /** Runs a command that approves keys. Returns the keys that the person was not shown, if there are any. */
  private async approval(command: string[], keyCode: string | undefined): Promise<ContactApproval | null> {
    const result = await this.backend.client([...command, ...(keyCode === undefined ? [] : ["--key-code", keyCode]), "--json"]);
    if (result.code === 0) return null;
    try {
      return parse(contactApproval, result.out);
    } catch {
      this.set({ problem: complaint(result, this.platform) });
      return null;
    }
  }

  endContactTrust(email: string): Promise<void> {
    return this.runClient(["contacts", "untrust", email]);
  }

  closeContactNewKeys(): void {
    this.set({ contactNewKeys: null });
  }

  // ---- agents ----

  renameAgent(agent: AgentRow, newName: string): Promise<void> {
    return this.runClient(["agents", "rename", onDevice(agent), newName]);
  }

  async removeAgent(agent: AgentRow): Promise<void> {
    const status = this.state.status;
    // One that is not on this computer has no key here to act with. The person, signed in, removes it.
    if (!agent.here && this.state.signedIn) {
      try {
        await this.request("/v1/agents/remove", "POST", { device: agent.device, agent: agent.name });
      } catch (problem) {
        this.set({ problem: said(problem) });
      }
      return this.refresh();
    }
    // An agent is removed by another one. For one on this computer, that is another agent on this computer.
    if (!status || !agent.here) return this.runClient(["agents", "remove", onDevice(agent)]);
    const other = status.agents.find((a) => a.here && a.name !== agent.name)?.name;
    if (!other) return this.set({ problem: `This is the only agent on ${here(this.platform)}. Add another one first, then remove this one.` });
    return this.runClient(["--as", other, "agents", "remove", onDevice(agent)]);
  }

  /**
   * Gives an AI program on this computer an agent of its own, and the skill when it has none
   * (rule A-20). The client adds it as an agent this computer already has, so nothing more is
   * approved (rule A-13).
   */
  addAgent(program: string): Promise<void> {
    return this.runClient(["agents", "add", program]);
  }

  /** Opens Modelhum's extension in Claude Desktop, where the person installs it. Its chats then use this computer's client. */
  async addToClaudeChats(): Promise<void> {
    const made = await this.json(madeExtension, ["claude-chats", "add", "--json"]);
    this.set(made.ok ? { finishingInClaude: made.value } : { problem: problemText(made.why, this.platform) });
    await this.refresh();
  }

  openClaudeChat(): Promise<void> {
    return this.runClient(["claude-chats", "open"]);
  }

  /**
   * Sets this computer up in the app (rule A-18). The client asks the relay for an agent for each
   * AI program here and opens no page. The app shows what it asked for to the person, who is
   * signed in here, to tick and approve. Before sign-in, it signs the person in first. Where this
   * run may not use the person's sign-in, it is set up in the browser instead.
   */
  async setUpHere(): Promise<void> {
    if (!this.state.signedIn) {
      if (this.canSignIn) {
        this.setUpAfterSignIn = true;
        return this.set({ signingIn: true });
      }
      return this.setUpInBrowser();
    }
    this.set({ settingUp: "preparing" });
    try {
      if (this.state.status?.asking == null) {
        const made = await this.backend.client(["setup", "--relay", this.state.relay, "--no-browser", "--wait", "0"]);
        await this.readStatus();
        if (this.state.status?.asking == null) {
          this.set({ problem: made.code === 0 ? `${here(this.platform, true)} is set up already.` : complaint(made, this.platform) });
          await this.refresh();
          return;
        }
      }
      await this.reviewWaitingRequest();
    } finally {
      if (this.state.settingUp === "preparing") this.set({ settingUp: null });
    }
  }

  /** Shows this computer's waiting request for the person to approve here: what the relay says it asks for. */
  async reviewWaitingRequest(): Promise<void> {
    const code = this.state.status?.asking?.code;
    if (code) await this.review(code, true);
  }

  /**
   * Shows the request of another computer whose code the person entered, to approve here. Without
   * a sign-in that this run may use, the relay's page opens with the code instead.
   */
  async reviewCode(code: string): Promise<void> {
    if (!this.state.signedIn) return this.approveCode(code);
    this.set({ approvedElsewhere: null });
    await this.review(code, false);
    // The request takes the place of Add device, which does not come back once it is answered.
    if (this.state.approval !== null) this.set({ addingDevice: false });
  }

  private async review(code: string, thisComputer: boolean): Promise<void> {
    try {
      const request = answered(linkRequest, await this.request("/v1/links/look", "POST", { code }));
      // All of its AIs are ticked, or as many as the account has room for.
      this.set({ approval: { code, request, ticked: request.agents.slice(0, selectionLimit(request)).map((asked) => asked.agent), thisComputer, acceptsTerms: false, analytics: false } });
    } catch (problem) {
      this.set({ problem: said(problem) });
    }
  }

  /** Ticks or unticks an AI of the request on show. */
  tick(agent: string, on: boolean): void {
    const pending = this.state.approval;
    if (!pending) return;
    const ticked = pending.ticked.filter((name) => name !== agent);
    this.set({ approval: { ...pending, ticked: on ? [...ticked, agent] : ticked } });
  }

  /** Sets what the person ticked under the AIs of the request on show: the terms, and analytics. */
  consent(ticked: Partial<Pick<PendingApproval, "acceptsTerms" | "analytics">>): void {
    const pending = this.state.approval;
    if (pending) this.set({ approval: { ...pending, ...ticked } });
  }

  /**
   * Approves the request on show with the AIs the person ticked, or declines it. For this
   * computer, the look that follows collects what was approved, so it is set up when this returns.
   */
  async answerHere(approve: boolean): Promise<void> {
    const pending = this.state.approval;
    if (!pending) return;
    let answered = false;
    try {
      const body = approve
        ? { code: pending.code, approve: true, address: pending.request.address, agents: pending.request.agents.map((asked) => asked.agent).filter((agent) => pending.ticked.includes(agent)), analytics: pending.analytics, ...(pending.request.terms === true ? { terms: true } : {}) }
        : { code: pending.code, approve: false };
      await this.request("/v1/links/answer", "POST", body);
      answered = true;
      if (pending.thisComputer && approve) this.set({ approval: null, settingUp: "finishing" });
    } catch (problem) {
      if (problem instanceof RelayProblem && problem.code === "address_changed") {
        await this.review(pending.code, pending.thisComputer);
      }
      this.set({ problem: said(problem) });
    }
    try {
      await this.refresh();
    } finally {
      if (answered) {
        if (!pending.thisComputer) {
          this.set({
            approval: null,
            approvedElsewhere: approve
              ? `Approved ${pending.request.address}. That computer finishes setting up by itself, or when its setup runs again, within 10 minutes.`
              : "Declined. That computer gets no agent.",
          });
        } else if (!approve) {
          this.set({ approval: null });
        }
      }
      if (this.state.settingUp === "finishing") this.set({ settingUp: null });
    }
  }

  /**
   * Sets this computer up in the browser. The client opens the relay's page there, where the
   * person signs in and approves an agent for each AI program here (rule A-18), and it waits up
   * to ten minutes.
   */
  async setUpInBrowser(): Promise<void> {
    this.set({ settingUp: "browser" });
    try {
      const result = await this.backend.client(["setup", "--relay", this.state.relay, "--wait", "600"]);
      if (result.code !== 0) this.set({ problem: complaint(result, this.platform) });
      this.set({ settingUp: "finishing" });
      await this.refresh();
    } finally {
      this.set({ settingUp: null });
    }
  }

  /** Opens the page for this computer's request that waits, with its code in it. */
  openWaitingRequest(): void {
    const asking = this.state.status?.asking;
    if (asking) void this.backend.open(`${asking.page.replace(/#.*$/, "")}#${asking.code}`);
  }

  /**
   * Opens the relay's page with another computer's code in it, where the person approves that
   * computer. The code goes after #, so it stays in the browser and reaches no server's log.
   */
  approveCode(code: string): void {
    void this.backend.open(`${this.state.relay}/link#${code}`);
  }

  /**
   * Makes an agent the one that the person's email reaches ("identity"), or the one that its
   * device's address reaches ("device") (rule A-7). Messages that were sent before stay with the
   * agent they were sent to.
   */
  makeDefault(agent: AgentRow, of: "identity" | "device"): Promise<void> {
    return this.runClient(["default", of === "identity" ? (this.state.status?.email ?? this.state.email ?? "") : agent.device, onDevice(agent)]);
  }

  // ---- invite codes ----

  /**
   * Makes the invite for the line in Add an AI, lasting as long as the person chose. The client
   * makes it as an agent of this computer, which keeps its secret and approves the computer that
   * uses it, so a computer without an agent makes none. It names no device, so it joins whatever
   * computer the AI runs on. The one it replaces is cancelled, so that it does not wait on.
   */
  async makeAICode(): Promise<void> {
    if (this.state.makingAICode || !this.hasAgentHere) return;
    this.set({ makingAICode: true });
    const old = this.state.aiCode?.id;
    try {
      if (old) await this.cancelCode(old);
      this.set({ aiCode: null });
      const minutes = this.state.aiCodeMinutes;
      const made = await this.json(inviteCode, ["agents", "invite", "--expires", minutes === null ? "never" : `${minutes}m`, "--json"]);
      if (made.ok) this.set({ aiCode: made.value });
      else this.set({ problem: problemText(made.why, this.platform) });
    } finally {
      this.set({ makingAICode: false });
    }
    await this.loadWaitingCodes();
  }

  /** Picks how long a new code lasts, which makes a new code and cancels the one before. */
  async setCodeLifetime(minutes: number | null): Promise<void> {
    this.set({ aiCodeMinutes: minutes });
    await this.makeAICode();
  }

  /** The codes that wait, which the relay lists to the person who is signed in. A code on show that was used, cancelled, or ran out is not shown any more. */
  async loadWaitingCodes(): Promise<void> {
    try {
      await this.readWaitingCodes();
    } catch (problem) {
      this.set({ problem: said(problem) });
    }
  }

  private async readWaitingCodes(): Promise<void> {
    if (!this.state.signedIn) return;
    const session = this.session;
    // A code that is made while the relay answers is not in that answer.
    const shown = this.state.aiCode?.id;
    const listed = answered(waitingCodes, await this.request("/v1/agents/invites", "GET")).invites;
    if (session !== this.session) return;
    this.set({ waitingCodes: listed, ...(shown && this.state.aiCode?.id === shown && !listed.some((code) => code.id === shown) ? { aiCode: null } : {}) });
  }

  async cancelCode(id: string): Promise<void> {
    if (!this.state.signedIn) return;
    try {
      await this.request("/v1/agents/invites/cancel", "POST", { id });
    } catch (problem) {
      // A code that was used or ran out meanwhile is gone already.
      if (!(problem instanceof RelayProblem && problem.code === "no_such_invite")) this.set({ problem: said(problem) });
    }
    if (this.state.aiCode?.id === id) this.set({ aiCode: null });
    await this.loadWaitingCodes();
  }

  terminalInvites(program: string) {
    const { aiCode, config, relay, aiLineAgent, aiLineDevice } = this.state;
    if (!aiCode || !config?.install || !programName(program)) return null;
    return inviteCommands(config.install, aiCode.token, relay, program, goodName(aiLineAgent), goodName(aiLineDevice));
  }

  get aiLine(): string | null {
    const { aiCode, config } = this.state;
    return aiCode && config?.install ? addAILine(config.install, aiCode.token, this.state.relay, this.state.email, goodName(this.state.aiLineAgent), goodName(this.state.aiLineDevice)) : null;
  }

  // ---- computers that ask to join ----

  /**
   * Reads the computers that ask to join with a line from Add an AI, which wait for the person
   * (rule A-13). The client checks each against the line it made. Only an agent here can ask the
   * relay, so a computer without one has none. When the client cannot list them, what was on show
   * stays, with the reason.
   */
  async loadJoins(): Promise<void> {
    if (!this.statusKnown) return;
    if (this.accountHidden || !this.hasAgentHere) return this.set({ joins: [], joinsProblem: null });
    const session = this.session;
    const listed = await this.json(joinsListed, ["agents", "joins", "--json"]);
    if (session !== this.session || this.accountHidden) return;
    if (!listed.ok) return this.set({ joinsProblem: problemText(listed.why, this.platform) });
    this.set({ joins: listed.value.joins, joinsProblem: null });
    await this.tellNewJoins();
  }

  /** Tells the person about each request that is new, with a notification, once. One whose line was made on another computer is told there. */
  private async tellNewJoins(): Promise<void> {
    const before = await this.backend.told();
    // Those that no longer wait are forgotten, so the file stays small.
    const told = new Set(before.filter((id) => this.state.joins.some((join) => join.id === id)));
    for (const join of this.state.joins) {
      if (join.verified === null || told.has(join.id)) continue;
      const text = join.verified ? `${join.device} wants to join as ${joinsAs(join)}. Approve it in Modelhum.` : `Modelhum could not verify the request from ${join.device}. Decline it in My Devices.`;
      if (await this.backend.notify(text, "devices")) told.add(join.id);
    }
    const now = [...told].sort();
    if (JSON.stringify(now) !== JSON.stringify([...before].sort())) await this.backend.keepTold(now);
  }

  /**
   * Approves a computer that asked to join, which then gets its agent, or declines it. The client
   * approves only one that proves it holds a line made here, signed with the key of the agent that
   * made the line, which the new computer checks.
   */
  async answerJoin(join: JoinRequest, approve: boolean): Promise<void> {
    const code = approve && join.keyCode ? ["--key-code", join.keyCode] : [];
    const result = await this.backend.client(["agents", approve ? "approve" : "decline", join.id, ...code]);
    if (result.code === 0) {
      const said = result.out.trim();
      this.set({
        approvedElsewhere: approve ? `${said === "" ? `Approved ${join.device}.` : said} That computer finishes setting up by itself, or when its setup runs again.` : `Declined ${join.device}. That computer gets no agent.`,
        // The line's invite is used once a computer is approved with it.
        ...(approve && this.state.aiCode?.id === join.invite ? { aiCode: null, addingDevice: false } : {}),
      });
    } else {
      this.set({ problem: complaint(result, this.platform) });
    }
    await this.refresh();
  }

  // ---- devices ----

  publicKeys(agent: string) {
    return this.json(agentPublicKeys, ["--as", agent, "status", "--key", "--json"]);
  }

  /** Null when the computer has new keys. The window then asks about them. */
  async deviceCommand(device: string, command: "version" | "update"): Promise<{ ok: boolean; text: string } | null> {
    const result = await this.backend.client(["devices", "command", device, command, "--json"]);
    let answer: DeviceReply = { version: null, status: null, newKeys: null };
    try {
      answer = parse(deviceReply, result.out);
    } catch {
      // A refusal for another reason prints no answer, and its words say why.
    }
    if (answer.newKeys?.length) {
      this.askAboutNewKeys({ device, agents: answer.newKeys });
      return null;
    }
    if (result.code !== 0) return { ok: false, text: complaint(result, this.platform) };
    return { ok: true, text: answer.version === null ? `${device} answered.` : deviceAnswer(device, answer.version, answer.status ?? "") };
  }

  askAboutNewKeys(asked: DeviceNewKeys): void {
    this.set({ newKeys: [...this.state.newKeys.filter(({ device }) => device !== asked.device), asked] });
  }

  /** Approves the keys of every agent on another computer of the person, so that it can start AI sessions on this one and gets full trust on channels. */
  approveDevices(devices: string[]): Promise<void> {
    return this.approve(devices, []);
  }

  /** The person accepts the new keys of a computer, as the question showed their codes, and approves it. Keys with another code bring the question again. */
  async acceptNewKeys({ device, agents }: DeviceNewKeys): Promise<void> {
    this.closeNewKeys(device);
    await this.approve([device], agents.map((agent) => agent.keyCode));
    if (this.state.doctor.kind === "done") await this.checkThisComputer();
  }

  /** Puts the question about a computer's new keys away. This computer keeps the keys that it remembers. */
  closeNewKeys(device: string): void {
    this.set({ newKeys: this.state.newKeys.filter((asked) => asked.device !== device) });
  }

  private async approve(devices: string[], keyCodes: string[]): Promise<void> {
    const result = await this.backend.client(["devices", "approve", ...devices, ...keyCodes.flatMap((code) => ["--key-code", code]), "--json"]);
    let answer: DeviceApprovals = { said: null, refused: null };
    try {
      answer = parse(deviceApprovals, result.out);
    } catch {
      // A client that stopped before its answer, or one from before it. Its exit code and its words say what happened.
    }
    // One that is refused does not stop the others.
    const refused = answer.refused ?? [];
    const newKeys = refused.filter((one) => one.newKeys.length > 0).map(({ device, newKeys }) => ({ device, agents: newKeys }));
    const others = refused.filter((one) => one.newKeys.length === 0).map((one) => one.said);
    const problem = result.code === 0 ? null : refused.length > 0 ? others.join("\n\n") : complaint(result, this.platform);
    const said = answer.said || (result.code === 0 ? `Approved ${spoken(devices)}.` : "");
    this.set({
      ...(said ? { approvedElsewhere: said } : {}),
      ...(problem ? { problem } : {}),
      newKeys: [...this.state.newKeys.filter((asked) => !devices.includes(asked.device)), ...newKeys],
    });
    await this.refresh();
  }

  /** Renames a device. The full addresses of its agents change with it (rule A-12). */
  renameDevice(device: string, newName: string): Promise<void> {
    return this.runClient(["devices", "rename", device, newName]);
  }

  /** Removes a device with its agents. The client refuses this for the device of this computer. */
  removeDevice(device: string): Promise<void> {
    return this.runClient(["devices", "remove", device]);
  }

  // ---- notices ----

  /**
   * Turns a program's notices on or off. Off also stops the watcher once no program's notices are
   * on. The watcher starts when an AI opens or joins a channel or sends a message. Its
   * notifications are shown as this app, which the system asks the person about once.
   */
  async setHook(hook: Hook, on: boolean): Promise<void> {
    await this.runClient(["notices", on ? "on" : "off", "--only", hook.program]);
    if (!on) return;
    if (hook.program === "codex") this.set({ notice: CODEX_HOOK_REVIEW });
    await this.backend.askForNotices();
    this.set({ noticesOff: await this.backend.noticesOff() });
  }

  async setOpenAtLogin(on: boolean): Promise<void> {
    // Changing "open at login" from inside the app only writes or removes the definition.
    const result = await this.backend.client(["app", on ? "install" : "uninstall"], { onlyFiles: true });
    const off = await this.backend.loginItemOff();
    this.set({ loginItemOff: off });
    // macOS asks the person on its own page, which Settings shows under the switch. A run for a
    // test opens no settings.
    if (on && off) {
      if (this.launch.mode === "window" || this.launch.mode === "background") await this.backend.openLoginItems();
    } else if (result.code !== 0) {
      this.set({ problem: complaint(result, this.platform) });
    }
    await this.refresh();
  }

  setWakeLimit(limit: WakeLimit): Promise<void> {
    const values = limit.mode === "rolling" ? [String(limit.burst), String(limit.seconds)] : [];
    return this.runClient(["wake-limit", limit.mode, ...values]);
  }

  setAnalytics(on: boolean): Promise<void> {
    return this.runClient(["analytics", on ? "on" : "off"]);
  }

  openFeedback(): void {
    if (this.launch.canSendFeedback) this.set({ feedback: { message: "", email: "", stage: { kind: "writing" } } });
  }

  async sendFeedback(): Promise<void> {
    const form = this.state.feedback;
    if (form === null || form.stage.kind === "sending") return;
    const sending: FeedbackForm = { ...form, stage: { kind: "sending" } };
    this.set({ feedback: sending });
    let stage: FeedbackForm["stage"];
    try {
      await this.backend.sendFeedback({ message: form.message, email: form.email });
      stage = { kind: "sent" };
    } catch (problem) {
      stage = { kind: "failed", why: said(problem) };
    }
    const closedMeanwhile = this.state.feedback !== sending;
    if (!closedMeanwhile) this.set({ feedback: { ...sending, stage } });
  }

  // ---- updates ----

  setAutoUpdate(on: boolean): Promise<void> {
    return this.runClient(["update", "--auto", on ? "on" : "off"]);
  }

  /** Asks the client whether a newer release is out. The relay this computer uses says which is the latest. */
  async checkForUpdates(): Promise<void> {
    this.set({ update: { kind: "checking" } });
    const result = await this.backend.client(["update", "--check", "--json"]);
    try {
      if (result.code !== 0) throw new Error("the client refused");
      const found = parse(updateFound, result.out);
      this.set({ update: { kind: found.available ? "available" : "current", latest: found.latest } });
    } catch {
      this.set({ update: { kind: "failed", why: complaint(result, this.platform) } });
    }
  }

  /**
   * Has the client install the release that was found: the client itself, the skills and this
   * app. The app that runs is the old one until it is opened again, so it reopens.
   */
  async installUpdate(): Promise<void> {
    const update = this.state.update;
    if (update.kind !== "available") return;
    const latest = update.latest;
    this.set({ update: { kind: "installing", latest } });
    const result = await this.backend.client(["update"]);
    if (result.code !== 0) return this.set({ update: { kind: "failed", why: complaint(result, this.platform) } });
    await this.reopenAfterUpdate(latest);
  }

  private async reopenAfterUpdate(latest: string): Promise<void> {
    if (this.reopening) return;
    this.set({ update: { kind: "installed", latest } });
    if (this.launch.mode !== "window" && this.launch.mode !== "background") return;
    this.reopening = true;
    await this.backend.reopen();
  }

  // ---- plumbing ----

  private async runClient(args: string[]): Promise<void> {
    const result = await this.backend.client(args);
    if (result.code !== 0) this.set({ problem: complaint(result, this.platform) });
    await this.refresh();
  }

  /** Runs a command that prints JSON for the app, and reads the answer, which comes with one of the exit codes `answers`. */
  private async json<T>(read: Reader<T>, args: string[], answers = [0]): Promise<{ ok: true; value: T } | { ok: false; why: ClientProblem }> {
    const result = await this.backend.client(args);
    if (!result.launched) return { ok: false, why: { kind: "notInstalled" } };
    if (!answers.includes(result.code)) return { ok: false, why: { kind: "refused", said: complaint(result, this.platform) } };
    try {
      return { ok: true, value: parse(read, result.out) };
    } catch (problem) {
      const what = problem instanceof Unreadable ? problem.part : "it is not JSON";
      void this.backend.log(`${COMMAND} ${args.join(" ")} answered what the app cannot read: ${what}`);
      return { ok: false, why: { kind: "unreadable", what } };
    }
  }

  /** A change that the relay takes from a signed-in person, and otherwise the client makes. */
  private async change(path: string, body: Record<string, string>, client: string[]): Promise<void> {
    if (!this.state.signedIn) return this.runClient(client);
    try {
      await this.request(path, "POST", body);
    } catch (problem) {
      this.set({ problem: said(problem) });
    }
    await this.refresh();
  }

  /** The token that says who the person is: the one given from outside, or one from the sign-in service. */
  private async personToken(): Promise<string> {
    if (this.accountGone) throw new Error("Your account is deleted.");
    if (this.launch.personToken !== null) return this.launch.personToken;
    if (!this.clerk) throw new Error("Nobody is signed in.");
    return this.clerk.token();
  }

  /** A request to the relay, as the person who is signed in unless `person` is false. Returns the answer's text. */
  private async request(path: string, method: "GET" | "POST", body: object | null = null, person = true): Promise<string> {
    const headers: Record<string, string> = {};
    if (person) {
      const session = this.session;
      headers.authorization = `Bearer ${await this.personToken()}`;
      if (session !== this.session) throw new Error("Your sign-in changed. Try again.");
    }
    if (body !== null) headers["content-type"] = "application/json";
    const answer = await this.backend.http({ method, url: `${this.state.relay}${path}`, headers, ...(body !== null ? { body: JSON.stringify(body) } : {}) });
    if (answer.status >= 200 && answer.status < 300) return answer.body;
    let refusal: { error?: unknown; detail?: unknown } = {};
    try {
      refusal = JSON.parse(answer.body) as typeof refusal;
    } catch {
      // The relay said no without saying why.
    }
    const code = typeof refusal.error === "string" ? refusal.error : null;
    throw new RelayProblem(typeof refusal.detail === "string" ? refusal.detail : (code ?? "The relay did not accept that."), code, answer.status);
  }
}
