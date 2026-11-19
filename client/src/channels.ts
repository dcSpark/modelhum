// Channels (spec/addresses.md, rule A-21). A message goes to an agent, and any session of
// that agent can read it. A channel ties one conversation to one AI session at each end, so that
// two sessions message each other and the other sessions of the same agents do not see it.
//
// A channel is a thread: its id is the thread id that all its messages use. The relay keeps a
// thread to the two agents of its first message (rule A-14). channels.json in the state folder
// holds this machine's ends of channels. The two ends can be two sessions of one agent, such as
// two Claude Code sessions. Their messages then go from that agent to itself, so each end keeps
// the ids of the messages it sent, and a message on the channel is for the end that did not send it.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGE_ID, THREAD_ID, openAs, type FullMessage } from "./keys.ts";
import { listInbox } from "./inbox.ts";
import { isKey, isPublicKeys, newId, type PublicKeys } from "./seal.ts";
import { AGENT_NAME, api, Exit, EXIT, FULL_ADDRESS, home, identities, loadStored, markedBy, RelayError, withLock, writeAtomic, type Config, type Me, type MessageInfo } from "./lib.ts";
import { sameKeys } from "./trust.ts";

/** One end of a channel on this machine. */
export interface ChannelEnd {
  /** The channel's id, which is the thread id thr_<ULID> that all its messages use. */
  channel: string;
  /** This machine's agent that this end acts as. */
  agent: string;
  /** The local signing key follows this agent through a rename. Older files stored only its name. */
  owner?: string | null;
  /** A join with an allocated message id that may still need its receipt. */
  joining?: true;
  /** The AI session holding this end. Null when the program gives no id, and then any session of that agent holds it. */
  session: string | null;
  /** The full address of the other end. Null until it connects. */
  peer: string | null;
  /** Remembered on a verified read or send so the channel can outlive the encrypted message. */
  peerKeys?: PublicKeys;
  /** The newest message on the channel that this end knows, sent or received. */
  last: string | null;
  /** Its time, to keep the newest. */
  lastAt: number;
  /** When this end was made or moved. */
  at: number;
  /** The messages that this end sent on the channel, newest last. */
  sent: string[];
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
    (end.owner == null || isKey(end.owner)) &&
    (end.joining === undefined || (end.joining === true && typeof end.last === "string" && typeof end.peer === "string")) &&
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
    if (!Array.isArray(raw)) return [];
    return raw.filter(isEnd).map((end) => ({ ...end, peerKeys: isPublicKeys(end.peerKeys) ? end.peerKeys : undefined, sent: Array.isArray(end.sent) ? end.sent.filter((id) => typeof id === "string" && MESSAGE_ID.test(id)) : [] }));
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
  }, true);
}

/** A pre-upgrade client may already have saved the new agent name but left the old channel name. */
async function ownerFromMessage(end: ChannelEnd, agents: Config[]): Promise<string | null | undefined> {
  let found = false;
  const named = (address: string, email: string) => address.split("/")[0] === email && address.split("/")[2] === end.agent;
  for (const agent of agents) {
    let id = end.last;
    let message: FullMessage;
    try {
      if (!id) {
        const inbox = await listInbox(agent.relay, agent.token, { all: true });
        id = inbox.messages.findLast((message) => message.thread === end.channel)?.id ?? null;
        if (!id) continue;
      }
      message = await api<FullMessage>(agent.relay, "GET", `/v1/messages/${id}`, { token: agent.token });
    } catch (e) {
      if (e instanceof RelayError && (e.status === 401 || e.status === 404)) continue;
      throw e;
    }
    found = true;
    const opened = await openAs(agent, message, id);
    if (opened.do !== "show" || opened.envelope.thread !== end.channel) continue;
    const { envelope, signer } = opened;
    if ((named(envelope.from, agent.email) && signer.sign === agent.keys.sign.public) ||
        (named(envelope.to, agent.email) && envelope.toBox === agent.keys.box.public)) return agent.keys.sign.public;
  }
  // A retained but unverifiable record cannot be claimed by the current holder of a reused name.
  return found ? null : undefined;
}

export async function bindLegacyChannelOwners(): Promise<void> {
  const legacy = loadEnds().filter((end) => end.owner == null);
  if (!legacy.length) return;
  const stored = loadStored();
  if (!stored?.device || !stored.machine) return;
  const agents = identities({ ...stored, device: stored.device, machine: stored.machine });
  const bindings = new Map<string, string | null>();
  const names = new Map<string, Me>();
  for (const end of legacy) {
    const slot = end.channel + "/" + end.agent;
    if (bindings.has(slot)) continue;
    let owner: string | null | undefined;
    try {
      owner = await ownerFromMessage(end, agents);
      const current = agents.find((agent) => agent.agent === end.agent);
      if (owner === undefined && current) {
        const me = names.get(current.agent) ?? await api<Me>(current.relay, "GET", "/v1/me", { token: current.token });
        names.set(current.agent, me);
        if (me.since <= end.at && me.keys?.sign === current.keys.sign.public) owner = current.keys.sign.public;
      }
    } catch (e) {
      if (!(e instanceof Exit || e instanceof RelayError)) throw e;
    }
    if (owner || end.owner === undefined) bindings.set(slot, owner ?? null);
  }
  if (!bindings.size) return;
  await updateEnds((ends) => {
    for (const end of ends) {
      const key = bindings.get(end.channel + "/" + end.agent);
      if (end.owner == null && key !== undefined) end.owner = key;
    }
  });
}

const ownsEnd = (end: ChannelEnd, config: Config) => end.owner === config.keys.sign.public;

/** Reserve a message id before asking the relay to connect the two ends. */
export function reserveJoin(config: Config, channel: string, peer: string, session: string | null): Promise<{ id: string; retry: boolean; session: string | null }> {
  return updateEnds((ends) => {
    const before = ends.find((end) => end.joining && end.channel === channel && ownsEnd(end, config));
    if (before) {
      if (before.peer !== peer) throw new Exit(EXIT.refused, `a connection to this channel is already pending for ${before.peer}`);
      return { id: before.last!, retry: true, session: before.session };
    }
    const id = newId("msg");
    ends.push({ channel, agent: config.agent, owner: config.keys.sign.public, session, peer, last: id, lastAt: 0, at: Date.now(), sent: [id], joining: true });
    return { id, retry: false, session };
  });
}

/** Apply a confirmed join or discard one the relay definitively refused. */
export function finishJoin(config: Config, session: string | null, id: string, receipt: { to: string; thread: string; peerKeys: PublicKeys } | null): Promise<void> {
  return updateEnds((ends) => {
    const index = ends.findIndex((end) => end.joining && end.last === id);
    if (index < 0) return;
    if (!receipt) {
      ends.splice(index, 1);
      return;
    }
    const now = Date.now();
    const end = ends[index]!;
    delete end.joining;
    Object.assign(end, { agent: config.agent, session, peer: receipt.to, at: now });
    for (const side of endsOf(ends, receipt.thread, config)) Object.assign(side, { last: id, lastAt: now, peer: receipt.to, peerKeys: receipt.peerKeys });
  });
}

/** This machine's connected ends of a channel for the calling agent. */
export const endsOf = (ends: ChannelEnd[], channel: string, config: Config): ChannelEnd[] =>
  ends.filter((end) => !end.joining && end.channel === channel && ownsEnd(end, config));

/** The end that the session holds, or the agent's one end of the channel. */
export function endFor(ends: ChannelEnd[], channel: string, config: Config, session: string | null): ChannelEnd | undefined {
  const of = endsOf(ends, channel, config);
  return of.length === 1 ? of[0] : of.find((end) => end.session !== null && end.session === session);
}

/** The calling agent's ends held by this session or by every session. */
export const heldBy = (ends: ChannelEnd[], config: Config, session: string | null): ChannelEnd[] =>
  ends.filter((end) => !end.joining && ownsEnd(end, config) && (end.session === null || end.session === session));

/**
 * How a message looks to one session of `agent`: on a channel that the session holds, hidden
 * because another session of that agent holds its channel, the session's own message to the
 * other session of its agent, or none of these. A command that runs in no session that it can
 * name, such as one the person types at a terminal, sees everything.
 */
export function sight(ends: ChannelEnd[], config: Config, message: { id: string; thread: string }, session: string | null): "held" | "hidden" | "mine" | "open" | "unassigned" {
  const of = ends.filter((end) => end.channel === message.thread && ownsEnd(end, config));
  if (of.length === 0) {
    const unresolved = ends.some((end) => end.channel === message.thread && end.owner == null);
    return unresolved && session !== null ? "unassigned" : "open";
  }
  if (of.length === 1) {
    const end = of[0]!;
    if (end.session === null || end.session === session) return "held";
    return session === null ? "open" : "hidden";
  }
  const here = of.find((end) => end.session !== null && end.session === session);
  if (!here) return session === null ? "open" : "hidden";
  if (here.sent.includes(message.id)) return "mine";
  // Old clients kept only the last 100 ids per end. A missing author cannot be assigned to either session.
  return of.some((end) => end !== here && end.sent.includes(message.id)) ? "held" : "unassigned";
}

/** A message that this agent listed, read, or sent: its sender's full address when it came in, or null when this agent sent it. */
export interface Heard {
  id: string;
  thread: string;
  at: number;
  from: string | null;
}

export const heard = (m: MessageInfo): Heard => ({ id: m.id, thread: m.thread, at: Number(m.at) || 0, from: m.toYou ? (m.from?.address ?? null) : null });

/**
 * What messages tell this agent's ends: an end with no peer yet takes the sender of the first
 * message that comes in on its channel from the other end, and every end keeps the newest message
 * on it, which a send on the channel replies to. It writes nothing when they tell nothing new, so
 * a hook at every prompt only reads a file.
 */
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

/** Records a message that `session` sent: its end keeps the id, and each end of the channel takes it as the newest. */
export async function noteSent(config: Config, session: string | null, message: { id: string; thread: string; to: string; peerKeys: PublicKeys }): Promise<void> {
  if (endsOf(loadEnds(), message.thread, config).length === 0) return;
  const at = Date.now();
  await updateEnds((ends) => {
    const here = endFor(ends, message.thread, config, session);
    if (here) here.sent.push(message.id);
    for (const end of endsOf(ends, message.thread, config)) {
      if (!end.peerKeys || sameKeys(end.peerKeys, message.peerKeys)) {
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

/** How each message of a listing looks to the session that runs this command, once the listing taught this agent's ends what it tells. */
export async function seenHere(config: Config, messages: MessageInfo[]): Promise<(message: { id: string; thread: string }) => Sight> {
  await learn(config, messages.map(heard));
  const ends = loadEnds();
  const session = sessionHere();
  return (message) => sight(ends, config, message, session);
}
