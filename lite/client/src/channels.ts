// Channels (lite/spec/addresses.md, rule A-21). A message goes to an agent, and any session of
// that agent can read it. A channel ties one conversation to one AI session at each end, so that
// two sessions message each other and the other sessions of the same two agents do not see it.
//
// A channel is a thread: its id is the thread id that all its messages use. The relay refuses a
// new conversation on a thread id while it holds a message of that thread, and it lets go of a
// message once it is read (rule P-17). So each end keeps its channel to its other end by itself:
// see onChannel. channels.json in the state folder holds this machine's ends of channels, one
// for each channel and agent.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGE_ID, THREAD_ID } from "./keys.ts";
import { AGENT_NAME, FULL_ADDRESS, home, markedBy, withLock, writeAtomic, type MessageInfo } from "./lib.ts";

/** One end of a channel on this machine. */
export interface ChannelEnd {
  /** The channel's id, which is the thread id thr_<ULID> that all its messages use. */
  channel: string;
  /** This machine's agent that this end acts as. */
  agent: string;
  /** The AI session holding this end. Null when the program gives no id, and then any session of that agent holds it. */
  session: string | null;
  /** The full address of the other end. Null until it connects. */
  peer: string | null;
  /** The newest message on the channel that this end knows, sent or received. */
  last: string | null;
  /** Its time, to keep the newest. */
  lastAt: number;
  /** When this end was made or moved. */
  at: number;
}

/** What Claude Code and Codex give a session as its id, and what a hook takes as one. */
export const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * The AI session that runs this command: the id that its program gives the commands it runs,
 * which is the session_id that its hooks receive. Null when the program gives none.
 */
export function sessionHere(): string | null {
  const program = markedBy();
  const id = program === "claude" ? process.env.CLAUDE_CODE_SESSION_ID : program === "codex" ? (process.env.CODEX_THREAD_ID ?? process.env.CODEX_SESSION_ID) : undefined;
  return id !== undefined && SESSION_ID.test(id) ? id : null;
}

const endsFile = () => join(home(), "channels.json");

const orNull = (value: unknown, test: (s: string) => boolean) => value === null || (typeof value === "string" && test(value));

const isEnd = (value: unknown): value is ChannelEnd => {
  const end = value as Partial<ChannelEnd> | null;
  return (
    typeof end?.channel === "string" && THREAD_ID.test(end.channel) &&
    typeof end.agent === "string" && AGENT_NAME.test(end.agent) &&
    orNull(end.session, (s) => SESSION_ID.test(s)) &&
    orNull(end.peer, (s) => FULL_ADDRESS.test(s)) &&
    orNull(end.last, (s) => MESSAGE_ID.test(s)) &&
    typeof end.lastAt === "number" && typeof end.at === "number"
  );
};

/** This machine's channel ends. A file that cannot be read holds none: an end keeps sessions of one agent apart, and protects nothing. */
export function loadEnds(): ChannelEnd[] {
  try {
    const raw = JSON.parse(readFileSync(endsFile(), "utf8")) as unknown;
    return Array.isArray(raw) ? raw.filter(isEnd) : [];
  } catch {
    return [];
  }
}

/** Changes channels.json in one step that no other handoff command comes between. */
export function updateEnds<T>(change: (ends: ChannelEnd[]) => T): Promise<T> {
  return withLock(join(home(), "channels.lock"), () => {
    const ends = loadEnds();
    const result = change(ends);
    writeAtomic(endsFile(), `${JSON.stringify(ends, null, 2)}\n`);
    return result;
  });
}

export const endOf = (ends: ChannelEnd[], channel: string, agent: string): ChannelEnd | undefined => ends.find((end) => end.channel === channel && end.agent === agent);

/** The ends of `agent` that `session` holds: its own, and those that any session holds. */
export const heldBy = (ends: ChannelEnd[], agent: string, session: string | null): ChannelEnd[] =>
  ends.filter((end) => end.agent === agent && (end.session === null || end.session === session));

/** The full addresses that a message is from and to, as far as they are known. */
export type Sides = readonly (string | null | undefined)[];

export const sidesOf = (m: MessageInfo): Sides => [m.from?.address, m.to?.address];

/**
 * Whether a message in a channel's thread is on the channel: it is between this end's agent and
 * the agent at the other end. The relay cannot say so once it has let go of the thread's
 * messages, and then it takes a third agent's message into the thread. That message is not on
 * the channel. It is an ordinary message, which every session of the agent sees. An end that has
 * not heard from its other end yet takes every message in its thread, since the first one says
 * who the other end is. So does a message whose sides are not known.
 */
export function onChannel(end: ChannelEnd, sides: Sides): boolean {
  const known = sides.filter((side): side is string => typeof side === "string" && side !== "");
  return end.peer === null || known.length === 0 || known.includes(end.peer);
}

/**
 * How a message in `thread` looks to one session of `agent`: on a channel that the session holds,
 * hidden because another session of that agent holds its channel, or neither. A command that runs
 * in no session that it can name, such as one the person types at a terminal, sees everything.
 */
export function sight(ends: ChannelEnd[], agent: string, thread: string, session: string | null, sides: Sides = []): "held" | "hidden" | "open" {
  const end = endOf(ends, thread, agent);
  if (!end || !onChannel(end, sides)) return "open";
  if (end.session === null || end.session === session) return "held";
  return session === null ? "open" : "hidden";
}

/** A message that this agent listed, read, or sent: its sender's full address when it came in, or null when this agent sent it. */
export interface Heard {
  id: string;
  thread: string;
  at: number;
  from: string | null;
  /** Who it is from and to, which says whether it is on a channel. Without them, its sender is all that is known. */
  sides?: Sides;
}

export const heard = (m: MessageInfo): Heard => ({ id: m.id, thread: m.thread, at: Number(m.at) || 0, from: m.toYou ? (m.from?.address ?? null) : null, sides: sidesOf(m) });

/**
 * What messages tell this agent's ends: an end with no peer yet takes the sender of the first
 * message that comes in on its channel, and every end keeps the newest message on it, which a
 * send on the channel replies to. A message in the thread that is not on the channel tells an
 * end nothing. It writes nothing when they tell nothing new, so a hook at every prompt only
 * reads a file.
 */
export async function learn(agent: string, messages: Heard[]): Promise<void> {
  const apply = (ends: ChannelEnd[]) => {
    let changed = false;
    for (const m of messages) {
      const end = endOf(ends, m.thread, agent);
      if (!end || !onChannel(end, m.sides ?? [m.from])) continue;
      if (end.peer === null && m.from !== null && FULL_ADDRESS.test(m.from)) {
        end.peer = m.from;
        changed = true;
      }
      if (m.at > end.lastAt && MESSAGE_ID.test(m.id)) {
        end.last = m.id;
        end.lastAt = m.at;
        changed = true;
      }
    }
    return changed;
  };
  if (apply(loadEnds())) await updateEnds(apply);
}

export type Sight = ReturnType<typeof sight>;

/** How each message of a listing looks to the session that runs this command, once the listing taught this agent's ends what it tells. */
export async function seenHere(agent: string, messages: MessageInfo[]): Promise<(m: MessageInfo) => Sight> {
  await learn(agent, messages.map(heard));
  const ends = loadEnds();
  const session = sessionHere();
  return (m) => sight(ends, agent, m.thread, session, sidesOf(m));
}
