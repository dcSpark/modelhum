// `handoff conversations` is how a person sees their conversations, in the Handoff app or at a
// terminal (rule P-13 in lite/spec/privacy.md). The relay cannot read a message, and lets go of
// it once it is read, so it gives a signed-in person no text. This machine keeps what its own
// agents sent and read (store.ts), and can open that, and nothing else.
//
// A conversation is everything between two agents: one of this machine's, and the agent on the
// other side (rule A-21 in lite/spec/addresses.md). It is named by their two full addresses as
// they are now, in alphabetical order with a ~ between them, such as
// ana@example.com/studio/claude~bob@example.com/desk/main. This machine decides which
// conversation a message is in, by the keys that signed it and the keys it was encrypted for.
// What a message says of its thread does not move it to another one.
//
// Without --json both forms print text for a person to read, and need a terminal for their
// input. With --json they print what the app reads:
//
//   handoff conversations --json
//     { "conversations": CONVERSATION[] }                      newest first
//     Both forms add "offline": true when the relay could not be reached. The answer is then
//     what this machine keeps, without what waits on the relay.
//     CONVERSATION = { "id": string, "between": [address, address], "messages": 3, "unread": 1,
//                      "last": MESSAGE & { "preview": string | null } }
//                    between is the two full addresses of the id: an agent of this machine
//                    first, then the agent on the other side.
//
//   handoff conversations <conversation> --json
//     { "id": string, "between": [address, address], "messages": (MESSAGE & { "body": string | null })[] }      oldest first
//     <conversation> is an id as the list gives it, or the full address of the agent on the
//     other side when only one agent here talks with it.
//     Exit code 3 when this machine's agents have no such conversation.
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
// "state" of a message that an agent here sent is what the relay said of it since, in receipts
// that this machine collects (rule P-18): delivered when the agent it is for listed it, read
// when that agent read it. "unread" counts the messages for this machine's agents that wait on
// the relay. "preview" is the start of the text on one line, at most 160 characters. Title,
// preview, and body are what a sender wrote, so the app shows them as plain text. Each message
// is opened by the same rules as handoff read, and what is shown of one that opens (its id,
// thread, kind, the message it replies to, its time, and who it is from and for) is what its
// sender signed. Looking at a conversation this way marks nothing read.
//
// These commands print message text in bulk, without the lines that tell an agent that the text
// is data. So they refuse to run inside an agent program, whatever --harness and
// HANDOFF_HARNESS say. The app runs them with none of the variables that such a program sets.
// The text form also refuses when its input is not a terminal, which is how agent programs run
// commands.

import { currentPins, openAs, receivedOf, whyHeld, type FullMessage, type Opened } from "./keys.ts";
import { api, Exit, EXIT, flag, FULL_ADDRESS, fullAddress, harness, identities, iso, KINDS, markedBy, NOT_SET_UP, only, out, plural, RelayError, settle, type Args, type Config, type MessageInfo, type Side } from "./lib.ts";
import { INVISIBLE } from "./scan.ts";
import { keep, keptMessage, keptMessages, syncSent, type Kept } from "./store.ts";
import { emailOf, type Pins } from "./trust.ts";

const PREVIEW_CHARS = 160;
const OFFLINE = "The relay could not be reached. This is what this machine keeps, without what waits on the relay.";

/** One message as this machine knows it: one that it keeps, or one that the relay holds for an agent here. */
interface Known {
  info: FullMessage;
  kept: Kept | null;
  /** The agent here that opens it: the one that sent it, or else the one it is for. Null when neither is on this machine any more. */
  opener: Config | null;
  /** Whether the relay lists it as received by an agent here. */
  inbox: boolean;
  /** Whether it waits on the relay, unread, for an agent here. */
  waiting: boolean;
  /** Who it is from and who it is for. */
  ends: [End, End];
  at: number;
  /** What opening it gave, once it was opened. */
  opened?: Opened;
}

/**
 * One side of a message. `who` is the agent, whatever it is called: its sign key, or the box
 * key that the message was encrypted for when this machine remembers no keys with that one, or
 * the relay's word for a message that is held. `said` is the address the message gives it, and
 * `at` when its own keys signed that: the time of a message that it sent, or nothing.
 */
interface End {
  who: string;
  said: string;
  at: string;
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
  return { one, opened, id: info.id, thread: info.thread, kind: KINDS.includes(info.kind) ? info.kind : "message", re: info.re, at: info.at, from: side(info.from), to: side(info.to), incoming: one.inbox };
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
    // What this machine keeps of a message says how far it came. One that waits says what the relay says.
    state: s.one.kept?.state ?? s.one.info.state,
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

type Described = ReturnType<typeof described>;
type Listed = { id: string; between: [string, string]; messages: number; unread: number; last: Described & { preview: string | null } };
type Shown = Described & { body: string | null };

/** What a sender or the relay wrote, which is everything here but times and counts, without what changes what a terminal shows. */
const plain = (text: string) => text.replace(INVISIBLE, "");
const oneLine = (text: string) => plain(text).replace(/\s+/g, " ").trim();
const party = (s: Described["from"]) => `${oneLine(s.address)}${s.name ? ` ("${oneLine(s.name)}")` : ""}${s.verified ? ", signed in" : ""}`;

function printList(listed: Listed[], here: Set<string>): void {
  if (listed.length === 0) return out("This machine's agents have no conversations yet.");
  out(`${plural(listed.length, "conversation")} of this machine's agents, newest first:`);
  for (const { id, between, messages, unread, last } of listed) {
    out(`  ${oneLine(id)}`);
    const own = between.every((address) => here.has(address));
    const other = last.incoming ? last.from : last.to;
    out(`    ${own ? "between two of this machine's agents" : `with ${party({ ...other, address: between[1] })}`}  ${plural(messages, "message")}${unread > 0 ? `, ${unread} unread` : ""}`);
    const what = last.held !== null ? `held: ${oneLine(last.held)}` : [last.title ? `"${oneLine(last.title)}"` : "", oneLine(last.preview ?? "")].filter(Boolean).join(" ");
    out(`    ${iso(last.at)}  ${last.incoming ? "received" : "sent"} ${oneLine(last.kind)}: ${what}`);
  }
  out("Show one with: handoff conversations <its first line>, or with the full address of the agent on the other side");
}

function printThread(id: string, messages: Shown[]): void {
  out(`Conversation ${id}, ${plural(messages.length, "message")}, oldest first. Lines that start with | are what a sender wrote.`);
  for (const m of messages) {
    out("");
    out(`${iso(m.at)}  ${oneLine(m.kind)} ${oneLine(m.id)}${m.re ? `  in reply to ${oneLine(m.re)}` : ""}`);
    out(`  from ${party(m.from)}`);
    out(`  to ${party(m.to)}  ${m.incoming ? (m.state === "read" ? "read" : "unread") : oneLine(m.state)}`);
    if (m.held !== null) {
      out(`  held: ${oneLine(m.held)}. Nothing of it is shown.`);
      continue;
    }
    if (!m.encrypted) out("  not encrypted: it is from before Handoff encrypted messages, so the relay could have read it, and could have written it.");
    const hidden = `${m.title ?? ""}${m.body ?? ""}`.match(INVISIBLE)?.length ?? 0;
    if (hidden > 0) out(`  ${plural(hidden, "hidden character")} taken out`);
    if (m.title) out(`  title: ${oneLine(m.title)}`);
    for (const line of plain(m.body ?? "").replace(/\n+$/, "").split("\n")) out(`  | ${line}`);
  }
}

/** A conversation's two addresses in the order of its id. */
const pair = (a: string, b: string): [string, string] => (a <= b ? [a, b] : [b, a]);
const idOf = (between: [string, string]) => pair(...between).join("~");

const said = (address: string): End => ({ who: `a:${address}`, said: address, at: "" });

/**
 * The two agents of a message (rule A-21): its sender, by the keys that signed it, and the agent
 * it is for, by the box key it was encrypted for. A message that is not in the sealed form, or
 * that no keys are known to have signed, is between the addresses it names.
 */
function endsOf(pins: Pins, m: FullMessage, sign: string | null): [End, End] | null {
  const received = receivedOf(m, m.id);
  if (received.form !== "sealed") return null;
  const e = received.envelope;
  const reader = pins.find((pin) => pin.email === emailOf(e.to) && pin.keys.box === e.toBox);
  return [sign === null ? said(e.from) : { who: `s:${sign}`, said: e.from, at: e.at }, reader ? { who: `s:${reader.keys.sign}`, said: e.to, at: "" } : { who: `b:${e.toBox}`, said: e.to, at: "" }];
}

/**
 * Where each agent is now. An agent of this machine is where config.json says. Any other is at
 * the address that its keys signed last, as far as this machine has seen: in the statement
 * that it remembers with them, or in a message that they sent since. So a conversation stays
 * one when an agent is renamed, whichever of the two this machine learned of first.
 */
function addresses(pins: Pins, agents: Config[], all: Known[]): (end: End) => string {
  const where = new Map<string, { at: string; address: string }>();
  for (const pin of pins) if (pin.address !== null) where.set(`s:${pin.keys.sign}`, { at: pin.statedAt, address: pin.address });
  // "~" is later than any time.
  for (const config of agents) where.set(`s:${config.keys.sign.public}`, { at: "~", address: fullAddress(config) });
  for (const one of all) {
    for (const end of one.ends) {
      const known = where.get(end.who);
      if (!known || end.at > known.at) where.set(end.who, { at: end.at, address: end.said });
    }
  }
  return (end) => where.get(end.who)?.address ?? end.said;
}

export async function conversations(args: Args): Promise<void> {
  only(args, ["json"]);
  const json = flag(args, "json") === "true";
  const [asked, ...extra] = args.positional;
  if (extra.length > 0) throw new Exit(EXIT.usage, "usage: handoff conversations [<conversation>] [--json]");
  if (markedBy() !== null || harness() !== null) {
    throw new Exit(
      EXIT.refused,
      "handoff conversations is for a person, in the Handoff app or at a terminal. It prints the text of many messages without marking it as data, so it does not run inside an agent program. Read one message with: handoff read <message-id>",
    );
  }
  if (!json && !process.stdin.isTTY) {
    throw new Exit(EXIT.refused, "handoff conversations shows a person their conversations, and runs only in a terminal. Read one message with: handoff read <message-id>");
  }
  const machine = await settle();
  if (!machine) throw new Exit(EXIT.refused, NOT_SET_UP);
  const agents = identities(machine);
  const boxes = new Set(agents.map((config) => config.keys.box.public));
  const here = new Set(agents.map((config) => fullAddress(config)));

  // What the relay holds for this machine's agents: receipts and what they sent, which syncSent
  // keeps, and what they received. Of that, what an agent here has not read waits, and is
  // asked for below. What it read while its machine kept nothing is from before machines kept
  // their own, stays on the relay for 30 days, and is kept now.
  // What this machine keeps is shown without the relay too (rule P-16). When the relay cannot
  // be reached, what waits on it is left out, and the answer says so.
  let reached = true;
  type Fetched = { config: Config; info: MessageInfo; inbox: boolean; message: FullMessage } | null;
  let fetched: Fetched[] = [];
  try {
    const listed = await Promise.all(
      agents.map(async (config) => {
        const sent = await syncSent(config);
        const { messages } = await api<{ messages: MessageInfo[] }>(config.relay, "GET", "/v1/inbox?all=1", { token: config.token });
        return { config, sent, inbox: messages };
      }),
    );
    // One entry for each message that the relay lists and this machine does not keep as read or
    // as sent: opened as the agent it is for, or else as the agent that sent it. What is left of
    // what an agent here sent is what this machine cannot keep, such as text from before
    // encryption, which has no signature. It is shown while the relay holds it, as it was.
    const wanted = new Map<string, { config: Config; info: MessageInfo; inbox: boolean }>();
    for (const { config, inbox } of listed) for (const info of inbox) if (keptMessage(info.id)?.readAt == null) wanted.set(info.id, { config, info, inbox: true });
    for (const { config, sent } of listed) for (const info of sent) if (!wanted.has(info.id) && !keptMessage(info.id)) wanted.set(info.id, { config, info, inbox: false });
    fetched = await Promise.all(
      [...wanted.values()].map(async (one) => {
        const { config, info } = one;
        try {
          const message = await api<FullMessage>(config.relay, "GET", `/v1/messages/${encodeURIComponent(info.id)}`, { token: config.token });
          // What the relay listed is what it says of the message, whatever it answered when the message was fetched.
          return { ...one, message: { ...message, thread: info.thread, kind: info.kind, re: info.re, from: info.from, to: info.to } };
        } catch (e) {
          // An agent here read it since the relay listed it, so the relay let go of it (rule
          // P-17). It is among what this machine keeps, which is looked at below.
          if (e instanceof RelayError && e.status === 404) return null;
          throw e;
        }
      }),
    );
  } catch (e) {
    if (!(e instanceof Exit && e.code === EXIT.network)) throw e;
    reached = false;
    fetched = [];
  }
  // Each is opened one after the other, since opening one can change what this machine remembers.
  const relayed: Known[] = [];
  for (const one of fetched) {
    if (!one) continue;
    const { config, info, message, inbox } = one;
    const opened = await openAs(config, message, info.id);
    if (inbox && info.state === "read" && opened.do === "show") {
      const { signer } = opened;
      await keep(info.id, (before) =>
        before ? { ...before, signer, readAt: before.readAt ?? info.at, told: true, state: "read" } : { v: 1, message, sentWith: null, signer, readAt: info.at, told: true, state: "read", stateAt: info.at },
      );
      continue;
    }
    // It stays on the relay: it is unread, or held, or it is text with no signature, which
    // this machine shows and does not keep.
    const ends = (opened.do === "show" ? endsOf(currentPins(), message, opened.signer.sign) : null) ?? [said(info.from.address), said(info.to.address)];
    relayed.push({ info: message, kept: null, opener: config, inbox, waiting: inbox && info.state !== "read", ends, at: opened.do === "show" ? Date.parse(opened.envelope.at) : info.at, opened });
  }

  // What this machine keeps. A message that waits and is kept too, as one that an agent here
  // sent to another agent here, is one message, and it waits.
  const pins = currentPins();
  const onRelay = new Map(relayed.map((one) => [one.info.id, one]));
  const orphans: Kept[] = [];
  const all: Known[] = [...relayed];
  for (const kept of keptMessages()) {
    const one = onRelay.get(kept.message.id);
    if (one) {
      one.kept = kept;
      continue;
    }
    const received = receivedOf(kept.message, kept.message.id);
    if (received.form !== "sealed") continue;
    const opener = agents.find((config) => config.keys.sign.public === kept.sentWith) ?? agents.find((config) => config.keys.box.public === received.envelope.toBox) ?? null;
    if (!opener) {
      orphans.push(kept);
      continue;
    }
    const ends = endsOf(pins, kept.message, kept.sentWith ?? kept.signer?.sign ?? null)!;
    all.push({ info: kept.message, kept, opener, inbox: agents.some((config) => config.keys.box.public === received.envelope.toBox), waiting: false, ends, at: Date.parse(received.envelope.at) });
  }
  all.sort((a, b) => a.at - b.at || a.info.id.localeCompare(b.info.id));
  const now = addresses(pins, agents, all);
  const betweenOf = (one: Known): [string, string] => [now(one.ends[0]), now(one.ends[1])];

  const open = async (one: Known): Promise<Seen> => {
    one.opened ??= await openAs(one.opener!, one.info, one.info.id);
    return seen(one, one.opened, boxes);
  };
  // An agent of this machine comes first, then the agent on the other side. Two agents of this machine are in the order of the id.
  const sides = (between: [string, string]): [string, string] => (here.has(between[0]) === here.has(between[1]) ? pair(...between) : here.has(between[0]) ? between : [between[1], between[0]]);
  const threads = new Map<string, Known[]>();
  for (const one of all) threads.set(idOf(betweenOf(one)), [...(threads.get(idOf(betweenOf(one))) ?? []), one]);

  if (asked !== undefined) {
    const ids = [...threads.keys()];
    const named = ids.includes(asked) ? [asked] : FULL_ADDRESS.test(asked) ? ids.filter((id) => id.split("~").includes(asked)) : [];
    if (named.length > 1) throw new Exit(EXIT.refused, `more than one agent here talks with ${asked}. Name the conversation as the list gives it: ${named.join(", ")}`);
    const id = named[0];
    if (id === undefined) throw new Exit(EXIT.refused, `this machine's agents have no conversation ${asked.replace(INVISIBLE, "")}`);
    const inThread = threads.get(id)!;
    const messages: Shown[] = [];
    for (const one of inThread) {
      const s = await open(one);
      messages.push({ ...described(s), body: bodyOf(s.opened) });
    }
    const between = sides(betweenOf(inThread.at(-1)!));
    if (json) return out(JSON.stringify({ id, between, messages, ...(reached ? {} : { offline: true }) }, null, 2));
    if (!reached) out(OFFLINE);
    return printThread(id, messages);
  }

  const newest = [...threads].sort(([, a], [, b]) => b.at(-1)!.at - a.at(-1)!.at || b.at(-1)!.info.id.localeCompare(a.at(-1)!.info.id));
  const result: Listed[] = [];
  for (const [id, messages] of newest) {
    const last = await open(messages.at(-1)!);
    const body = bodyOf(last.opened);
    result.push({
      id,
      between: sides(betweenOf(messages.at(-1)!)),
      messages: messages.length,
      unread: messages.filter((one) => one.waiting).length,
      last: { ...described(last), preview: body === null ? null : preview(body) },
    });
  }
  if (json) return out(JSON.stringify({ conversations: result, ...(reached ? {} : { offline: true }) }, null, 2));
  if (!reached) out(OFFLINE);
  printList(result, here);
  if (orphans.length > 0) out(`This machine also keeps ${plural(orphans.length, "message")} of agents that are no longer set up on it. Their keys are gone, so nothing can open them.`);
}
