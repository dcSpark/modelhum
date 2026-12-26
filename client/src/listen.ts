import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHAT_WAIT_SECONDS, CLAUDE_CHATS, launchSession } from "./channels.ts";
import { COMMAND } from "./flavor.ts";
import { alive, Exit, EXIT, flag, home, only, out, plural, Unreachable, withLock, writeAtomic, type Args } from "./lib.ts";

const MOST_MINUTES = 480;
/** Without a background task, each 45 seconds of a wait cost a step of Claude. An answer is worth them until it arrives. */
const MINUTES_FOR_ALL_CHANNELS = 30;

/** How long a message belongs to the chat that heard of it. If it is still unread then, another chat can hear of it. */
const TO_ANSWER_MS = 10 * 60_000;
/** How long a chat keeps a channel between two steps of its wait. */
const TO_CONTINUE_MS = 30_000;
/** How long a chat keeps a channel after it sent a message there, before it starts to wait for the answer. */
const TO_START_MS = 20_000;

/**
 * A Claude chat that waits for messages, on one channel or on all. The chats of a computer share one
 * session, so these entries decide which chat hears of a message: the one that waits on its channel,
 * and otherwise the one that listens to all.
 */
interface Listener {
  id: string;
  channel: string | null;
  until: number;
  requests: number;
  heard: Record<string, { at: number; channel: string }>;
  /** The process that waits now. Between two steps, none does, and the chat keeps its channel until `keepsUntil`. */
  pid: number | null;
  keepsUntil: number;
}

export interface ChatListener {
  heard: ReadonlySet<string>;
  requests: number;
  /** Gives the messages that this chat hears of, and leaves the others to their chat. Null when this chat no longer listens. */
  claim: (messages: { id: string; channel: string }[], requests: number) => Promise<ReadonlySet<string> | null>;
}

export type Heard = "something" | "nothing" | "replaced";

const STOPPED = "This chat does not listen any more.\nThe time is over, or another Claude chat on this computer listens instead.";
const file = () => join(home(), "claude-chats-listen.json");

function load(): Listener[] {
  try {
    return (JSON.parse(readFileSync(file(), "utf8")) as Listener[]).filter((listener) => listener.until > Date.now());
  } catch {
    return [];
  }
}

const change = <T>(work: (listeners: Listener[]) => T): Promise<T> =>
  withLock(join(home(), "claude-chats-listen.lock"), () => {
    const listeners = load();
    const result = work(listeners);
    writeAtomic(file(), JSON.stringify(listeners));
    return result;
  });

const recent = (heard: { at: number } | undefined) => heard !== undefined && Date.now() - heard.at < TO_ANSWER_MS;
const keepsChannel = (listener: Listener) => (listener.pid !== null && alive(listener.pid)) || Date.now() < listener.keepsUntil;

function add(listeners: Listener[], channel: string | null, until: number, keeps: Pick<Listener, "pid" | "keepsUntil">): Listener {
  const same = listeners.findIndex((listener) => listener.channel === channel);
  if (same !== -1) listeners.splice(same, 1);
  const listener = { id: randomBytes(6).toString("hex"), channel, until, requests: 0, heard: {}, ...keeps };
  listeners.push(listener);
  return listener;
}

/** A chat sent a message. The answer is for that chat, also when it arrives before the chat starts to wait. */
export async function expectAnswer(channel: string): Promise<void> {
  if (launchSession() !== CLAUDE_CHATS) return;
  await change((listeners) => {
    const conversation = listeners.some((listener) => Object.values(listener.heard).some((heard) => heard.channel === channel && recent(heard)));
    if (conversation || listeners.some((listener) => listener.channel === channel && keepsChannel(listener))) return;
    const until = Date.now() + TO_START_MS;
    add(listeners, channel, until, { pid: null, keepsUntil: until });
  });
}

const listenerOf = ({ id, heard, requests }: Listener): ChatListener => ({
  heard: new Set(Object.keys(heard)),
  requests,
  claim: (messages, now) =>
    change((listeners) => {
      const mine = listeners.find((listener) => listener.id === id);
      if (!mine) return null;
      const others = listeners.filter((listener) => listener !== mine);
      const claimed = messages.filter((m) => !others.some((other) => recent(other.heard[m.id]) || (other.channel === m.channel && keepsChannel(other))));
      const fresh = claimed.filter((m) => !(m.id in mine.heard));
      for (const m of fresh) mine.heard[m.id] = { at: Date.now(), channel: m.channel };
      if (fresh.length > 0 || now > mine.requests) Object.assign(mine, { pid: null, keepsUntil: Date.now() + TO_ANSWER_MS });
      mine.requests = now;
      return new Set(claimed.map((m) => m.id));
    }),
});

/**
 * Waits for messages in a Claude chat. The Claude app ends a tool call that takes too long. So the chat
 * calls this again and again, or the MCP server runs it with --background as a task that the app follows.
 */
export async function listen(args: Args, wait: (channel: string | undefined, seconds: number, listener: ChatListener) => Promise<Heard>): Promise<void> {
  only(args, ["minutes", "channel", "again", "background"]);
  if (launchSession() !== CLAUDE_CHATS) throw new Exit(EXIT.refused, `${COMMAND} listen is for Claude chats.\n\nTo wait for a message here, run:\n  ${COMMAND} inbox --wait 600`);
  const again = flag(args, "again");
  if (args.positional.length > 0 || (again !== undefined && (args.flags.has("minutes") || args.flags.has("channel")))) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} listen [--minutes <n>] [--channel <id>]\n       ${COMMAND} listen --again <id>`);
  }
  const background = flag(args, "background") === "true";
  // The MCP server keeps this pipe open. Its end means that the Claude app is gone.
  if (background) process.stdin.on("end", () => process.exit()).resume();
  const minutes = Number(flag(args, "minutes") ?? (background || args.flags.has("channel") ? MOST_MINUTES : MINUTES_FOR_ALL_CHANNELS));
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MOST_MINUTES) throw new Exit(EXIT.usage, `--minutes is a whole number between 1 and ${MOST_MINUTES}`);

  const waiting = { pid: process.pid, keepsUntil: 0 };
  const listener = await change((listeners) => {
    if (again === undefined) return add(listeners, flag(args, "channel") ?? null, Date.now() + minutes * 60_000, waiting);
    const found = listeners.find(({ id }) => id === again);
    return found && Object.assign(found, waiting);
  });
  if (!listener) return out(STOPPED);

  const left = Math.max(1, Math.ceil((listener.until - Date.now()) / 1000));
  let heard: Heard = "nothing";
  try {
    heard = await wait(listener.channel ?? undefined, background ? left : Math.min(CHAT_WAIT_SECONDS, left), listenerOf(listener));
  } catch (error) {
    if (!(error instanceof Unreachable)) throw error;
    out(error.message);
  }
  if (heard === "replaced") return out(STOPPED);
  if (heard === "nothing") {
    await change((listeners) => {
      const mine = listeners.find(({ id }) => id === listener.id);
      if (mine) Object.assign(mine, { pid: null, keepsUntil: Date.now() + TO_CONTINUE_MS });
    });
  }

  const more = Math.ceil((listener.until - Date.now()) / 60_000);
  if (more <= 0) return out("\nThe time to listen is over.\nThis chat gets no more messages until the person asks it to check or to listen.");
  out(`\nThis chat can listen for ${plural(more, "more minute")}.\n${heard === "something" ? "Read and answer first. If you still wait for something, continue." : "Continue now, and write nothing."}\nTo continue, run:\n  ${COMMAND} listen --again ${listener.id}`);
}
