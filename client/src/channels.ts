import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGE_ID, THREAD_ID } from "./keys.ts";
import { AGENT_NAME, FULL_ADDRESS, home, markedBy, withLock, writeAtomic, type MessageInfo } from "./lib.ts";

export interface ChannelEnd {
  channel: string;
  agent: string;
  session: string | null;
  peer: string | null;
  last: string | null;
  lastAt: number;
  at: number;
  sent: string[];
}

const SENT_KEPT = 100;

export const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;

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

export function loadEnds(): ChannelEnd[] {
  try {
    const raw = JSON.parse(readFileSync(endsFile(), "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(isEnd).map((end) => ({ ...end, sent: Array.isArray(end.sent) ? end.sent.filter((id) => typeof id === "string" && MESSAGE_ID.test(id)) : [] }));
  } catch {
    return [];
  }
}

export function updateEnds<T>(change: (ends: ChannelEnd[]) => T): Promise<T> {
  return withLock(join(home(), "channels.lock"), () => {
    const ends = loadEnds();
    const result = change(ends);
    writeAtomic(endsFile(), `${JSON.stringify(ends, null, 2)}\n`);
    return result;
  });
}

export const endsOf = (ends: ChannelEnd[], channel: string, agent: string): ChannelEnd[] => ends.filter((end) => end.channel === channel && end.agent === agent);

export function endFor(ends: ChannelEnd[], channel: string, agent: string, session: string | null): ChannelEnd | undefined {
  const of = endsOf(ends, channel, agent);
  return of.length === 1 ? of[0] : of.find((end) => end.session !== null && end.session === session);
}

export const heldBy = (ends: ChannelEnd[], agent: string, session: string | null): ChannelEnd[] =>
  ends.filter((end) => end.agent === agent && (end.session === null || end.session === session));

export function sight(ends: ChannelEnd[], agent: string, message: { id: string; thread: string }, session: string | null): "held" | "hidden" | "mine" | "open" {
  const of = endsOf(ends, message.thread, agent);
  if (of.length === 0) return "open";
  if (of.length === 1) {
    const end = of[0]!;
    if (end.session === null || end.session === session) return "held";
    return session === null ? "open" : "hidden";
  }
  const here = endFor(ends, message.thread, agent, session);
  if (!here) return session === null ? "open" : "hidden";
  return here.sent.includes(message.id) ? "mine" : "held";
}

export interface Heard {
  id: string;
  thread: string;
  at: number;
  from: string | null;
}

export const heard = (m: MessageInfo): Heard => ({ id: m.id, thread: m.thread, at: Number(m.at) || 0, from: m.toYou ? (m.from?.address ?? null) : null });

export async function learn(agent: string, messages: Heard[]): Promise<void> {
  const apply = (ends: ChannelEnd[]) => {
    let changed = false;
    for (const m of messages) {
      for (const end of endsOf(ends, m.thread, agent)) {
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

export async function noteSent(agent: string, session: string | null, message: { id: string; thread: string }): Promise<void> {
  if (endsOf(loadEnds(), message.thread, agent).length === 0) return;
  const at = Date.now();
  await updateEnds((ends) => {
    const here = endFor(ends, message.thread, agent, session);
    if (here) here.sent = [...here.sent, message.id].slice(-SENT_KEPT);
    for (const end of endsOf(ends, message.thread, agent)) {
      end.last = message.id;
      end.lastAt = at;
    }
  });
}

export type Sight = ReturnType<typeof sight>;

export async function seenHere(agent: string, messages: MessageInfo[]): Promise<(message: { id: string; thread: string }) => Sight> {
  await learn(agent, messages.map(heard));
  const ends = loadEnds();
  const session = sessionHere();
  return (message) => sight(ends, agent, message, session);
}
