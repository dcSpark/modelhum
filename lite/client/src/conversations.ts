// `handoff conversations` is how the Handoff app shows a person their conversations (rule P-13
// in lite/spec/privacy.md). The relay cannot read a message, so it gives a signed-in person no
// text. This machine can open what its own agents sent and received, and nothing else.
//
// Both forms print JSON, and only with --json.
//
//   handoff conversations --json
//     { "conversations": CONVERSATION[] }                      newest first
//     CONVERSATION = { "id": "thr_…", "messages": 3, "unread": 1, "last": MESSAGE & { "preview": string | null } }
//
//   handoff conversations <thread-id> --json
//     { "id": "thr_…", "messages": (MESSAGE & { "body": string | null })[] }      oldest first
//     Exit code 3 when this machine's agents have no message in that thread.
//
//   MESSAGE = {
//     "id": "msg_…", "thread": "thr_…",
//     "kind": "message" | "briefing" | "question" | "answer",
//     "re": "msg_…" | null,          the message it replies to
//     "at": 1763200000000,           when it was sent, in milliseconds
//     "bytes": 412,                  the size of the encrypted title and text
//     "state": "queued" | "delivered" | "read" | "undelivered",
//     "from": SIDE, "to": SIDE,
//     "incoming": true,              it is for an agent on this machine
//     "encrypted": true,             false for a message from before encryption
//     "title": string | null,
//     "held": string | null          why the message is not shown. title, preview, and body are then null
//   }
//   SIDE = { "email", "name", "device": string | null, "agent": string | null, "address", "verified": boolean }
//          address is the agent's full address: email/device/agent. For a message that is shown
//          it is the address that its sender signed, of the day it was sent. For one that is
//          held it is the relay's word, of today, and device and agent are null, and address is
//          the email, when the relay no longer knows the agent.
//
// "unread" counts the messages for this machine's agents that they have not read. "preview" is
// the start of the text on one line, at most 160 characters. Title, preview, and body are what
// a sender wrote, so the app shows them as plain text. A conversation is built from the last 50
// messages that each agent here received and the last 50 that it sent, which is what the relay
// lists. Each is opened by the same rules as handoff read, and what is shown of one that opens
// (its id, conversation, kind, the message it replies to, its time, and who it is from and for)
// is what its sender signed. Looking at a conversation this way marks nothing read.
//
// These commands print message text in bulk, without the lines that tell an agent that the text
// is data. So they refuse to run inside an agent program, whatever --harness and
// HANDOFF_HARNESS say. The app runs them with none of the variables that such a program sets.

import { openAs, whyHeld, type FullMessage, type Opened } from "./keys.ts";
import { api, Exit, EXIT, flag, harness, identities, KINDS, markedBy, NOT_SET_UP, only, out, settle, type Args, type Config, type MessageInfo, type Side } from "./lib.ts";

const THREAD_ID = /^thr_[0-9A-HJKMNP-TV-Z]{26}$/;
const PREVIEW_CHARS = 160;

/** One message as this machine knows it: who can open it here, and what the relay listed. */
interface Known {
  info: MessageInfo;
  /** The agent here that it is for, when there is one. */
  reader?: Config;
  /** The agent here that sent it, with what it holds. */
  sender?: { config: Config; message: FullMessage };
}

/** A message after this machine opened it, with what is shown of it. */
interface Seen {
  one: Known;
  opened: Opened;
  id: string;
  thread: string;
  kind: string;
  re: string | null;
  at: number;
  from: ReturnType<typeof side>;
  to: ReturnType<typeof side>;
  incoming: boolean;
}

/** What each agent on this machine received and sent, by message id. One that went from one agent here to another is one entry. */
async function known(configs: Config[]): Promise<Map<string, Known>> {
  const all = new Map<string, Known>();
  await Promise.all(
    configs.map(async (config) => {
      const [inbox, sent] = await Promise.all([
        api<{ messages: MessageInfo[] }>(config.relay, "GET", "/v1/inbox?all=1", { token: config.token }),
        api<{ messages: FullMessage[] }>(config.relay, "GET", "/v1/sent", { token: config.token }),
      ]);
      for (const info of inbox.messages) all.set(info.id, { ...all.get(info.id), info, reader: config });
      for (const message of sent.messages) all.set(message.id, { info: message, ...all.get(message.id), sender: { config, message: { ...message, toYou: false } } });
    }),
  );
  return all;
}

/**
 * Opens a message as the agent here that sent it, or else as the one that reads it. What an
 * agent sent came sealed with the listing, so it needs no further request. A message from
 * before encryption came without its text, and is asked for like one that was received.
 */
async function fetched(one: Known): Promise<{ config: Config; message: FullMessage }> {
  if (one.sender && one.sender.message.sealed !== null) return one.sender;
  const config = one.reader ?? one.sender!.config;
  return { config, message: await api<FullMessage>(config.relay, "GET", `/v1/messages/${encodeURIComponent(one.info.id)}`, { token: config.token }) };
}

const side = (s: Side) => ({ email: s.email, name: s.name, device: s.device, agent: s.agent, address: s.address, verified: s.verified === true });

/** An address that a sender signed, with the name and the sign-in that the relay gives for its email. */
function signedSide(address: string, listed: Side) {
  const [email = "", device = null, agent = null] = address.split("/");
  const same = listed.email === email;
  return { email, name: same ? listed.name : "", device, agent, address, verified: same && listed.verified === true };
}

/** `boxes` are the box keys of this machine's agents: a message encrypted for one of them is for an agent here. */
function seen(one: Known, opened: Opened, boxes: Set<string>): Seen {
  const { info } = one;
  if (opened.do === "show") {
    const e = opened.envelope;
    return { one, opened, id: e.id, thread: e.thread, kind: e.kind, re: e.re, at: Date.parse(e.at), from: signedSide(e.from, info.from), to: signedSide(e.to, info.to), incoming: boxes.has(e.toBox) };
  }
  return { one, opened, id: info.id, thread: info.thread, kind: KINDS.includes(info.kind) ? info.kind : "message", re: info.re, at: info.at, from: side(info.from), to: side(info.to), incoming: one.reader !== undefined };
}

function described(s: Seen) {
  const { opened } = s;
  return {
    id: s.id,
    thread: s.thread,
    kind: s.kind,
    re: s.re,
    at: s.at,
    bytes: s.one.info.bytes,
    state: s.one.info.state,
    from: s.from,
    to: s.to,
    incoming: s.incoming,
    encrypted: opened.do !== "show plain",
    title: opened.do === "hold" ? null : opened.content.title,
    held: opened.do === "hold" ? whyHeld(opened) : null,
  };
}

const bodyOf = (opened: Opened) => (opened.do === "hold" ? null : opened.content.body);

function preview(text: string): string {
  const line = [...text.replace(/\s+/g, " ").trim()];
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS).join("")}…` : line.join("");
}

export async function conversations(args: Args): Promise<void> {
  only(args, ["json"]);
  const [thread, ...extra] = args.positional;
  if (flag(args, "json") !== "true" || extra.length > 0 || (thread !== undefined && !THREAD_ID.test(thread))) {
    throw new Exit(EXIT.usage, "usage: handoff conversations --json, or handoff conversations <thread-id> --json. They are for the Handoff app");
  }
  if (markedBy() !== null || harness() !== null) {
    throw new Exit(
      EXIT.refused,
      "handoff conversations is for the Handoff app, which shows a person their conversations. It prints the text of many messages without marking it as data, so it does not run inside an agent program. Read one message with: handoff read <message-id>",
    );
  }
  const machine = await settle();
  if (!machine) throw new Exit(EXIT.refused, NOT_SET_UP);
  const agents = identities(machine);
  const boxes = new Set(agents.map((config) => config.keys.box.public));
  const knownHere = [...(await known(agents)).values()];
  // Each is fetched at once and opened one after the other, since opening one can change what this machine remembers.
  const got = await Promise.all(knownHere.map(fetched));
  const all: Seen[] = [];
  for (const [i, one] of knownHere.entries()) {
    // What the relay listed is what it says of the message, whatever it answered when the message was fetched.
    const { info } = one;
    const message = { ...got[i]!.message, thread: info.thread, kind: info.kind, re: info.re, from: info.from, to: info.to };
    all.push(seen(one, await openAs(got[i]!.config, message, info.id), boxes));
  }
  all.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

  if (thread !== undefined) {
    const inThread = all.filter((s) => s.thread === thread);
    if (inThread.length === 0) throw new Exit(EXIT.refused, `this machine's agents have no message in the conversation ${thread}`);
    return out(JSON.stringify({ id: thread, messages: inThread.map((s) => ({ ...described(s), body: bodyOf(s.opened) })) }, null, 2));
  }

  const threads = new Map<string, Seen[]>();
  for (const s of all) threads.set(s.thread, [...(threads.get(s.thread) ?? []), s]);
  const listed = [...threads]
    // A signed time has whole seconds. Within one second the ids decide, which start with the sender's time in milliseconds.
    .sort(([, a], [, b]) => b.at(-1)!.at - a.at(-1)!.at || b.at(-1)!.id.localeCompare(a.at(-1)!.id))
    .map(([id, messages]) => {
      const last = messages.at(-1)!;
      const body = bodyOf(last.opened);
      return {
        id,
        messages: messages.length,
        unread: messages.filter((s) => s.one.reader !== undefined && s.one.info.state !== "read").length,
        last: { ...described(last), preview: body === null ? null : preview(body) },
      };
    });
  out(JSON.stringify({ conversations: listed }, null, 2));
}
