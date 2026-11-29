// Without --json both forms print text for a person to read, and need a terminal for their
// input. With --json they print what the app reads:
//
//   modelhum channels --json
//     { "conversations": CONVERSATION[], "channels": CHANNEL[], "clients": CLIENT[] }   newest first
//     CONVERSATION = { "id": "thr_…", "messages": 3, "unread": 1, "started": 1700000000000, "last": MESSAGE & { "preview": string | null } }
//     Each conversation is a channel (rule A-21). started is when its first message that this
//     machine knows was sent, in milliseconds.
//     CHANNEL = { "id": "thr_…", "agent": "claude", "address": FULL ADDRESS, "peer": FULL ADDRESS | null,
//                 "role": "opened" | "joined" | "offered" | "sent", "opened": ms, "closesAt": ms | null, "closed": boolean,
//                 "line": "modelhum connect-to-channel …" | null,
//                 "session": "Fix the retry worker" | null, "folder": "~/src/billing" | null }
//     Each conversation has one or two: one for each agent here that is a side of it. An end that
//     a session holds is opened or joined. peer is null only for an end that modelhum
//     create-channel-here opened and that no other end has joined yet: line is then the line that
//     connects the other end. closesAt is when the relay closes the channel. session is the
//     name that Claude Code or Codex shows for the session that holds the end, and folder is the
//     folder that the session worked in when it took the end, with ~ for the home folder.
//     An agent here that no session holds an end for has an offered end when a message on the
//     channel went to it: line is the line that connects a session to it. Else it has a sent
//     end: it wrote on the channel from a terminal, and line is null. For both, opened is when
//     the first message here was sent, and session and folder are null.
//     CLIENT = { "device": "ana@example.com/studio", "client": "0.11.0", "at": ms }
//     For each device that sent a message that this machine opened, the version of Modelhum
//     that its newest one carries, and when it was sent.
//
//   modelhum channels <thread-id> --json
//     { "id": "thr_…", "messages": (MESSAGE & { "body": string | null })[] }      oldest first
//     Exit code 3 when this machine's agents have no message in that thread.
//
//   modelhum channels mark-read <thread-id>|<message-id> --json
//   modelhum channels delete <thread-id>|<message-id> --json
//     { "read": ["msg_…"], "deleted": ["msg_…"] }
//     Exit code 3 when this machine's agents have no such message, or none in that thread.
//
//   MESSAGE = {
//     "id": "msg_…", "thread": "thr_…",
//     "re": "msg_…" | null,          the message it replies to
//     "at": 1763200000000,           when it was sent, in milliseconds
//     "bytes": 412,                  the size of the encrypted title and text
//     "state": "queued" | "delivered" | "read" | "undelivered",
//     "from": SIDE, "to": SIDE,
//     "incoming": true,              it is for an agent on this machine
//     "encrypted": true,             false for a message from before encryption
//     "title": string | null,
//     "client": string | null,       the version of Modelhum that sent it, which its sender signed. null for a held one
//     "held": string | null          why the message is not shown. title, client, preview, and body are then null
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
// lists. Each is opened by the same rules as modelhum read, and what is shown of one that opens
// (its id, conversation, the message it replies to, its time, and who it is from and for)
// is what its sender signed. Looking at a conversation this way marks nothing read.
//
// mark-read and delete are how a person puts a message away, a held one too, which no agent
// can open and so never marks read (rule P-16). mark-read tells the relay, as the agent here that
// the message is for, so it leaves that agent's inbox and its sender sees it read. delete does
// the same for what was not read, and this machine keeps the ids it deleted in deleted.json and
// leaves them out from then on. Only this machine's view changes. A new message in the
// conversation shows it again, with that message alone.
//
// These commands print message text in bulk, without the lines that tell an agent that the text
// is data. So they refuse to run inside an agent program, whatever --harness and
// MODELHUM_HARNESS say. The app runs them with none of the variables that such a program sets.
// The text form also refuses when its input is not a terminal, which is how agent programs run
// commands. mark-read and delete print no message text, and run without a terminal, but not inside
// an agent program either: what an agent did not read, and what is held, are for the person.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connectLine, fullTrust, heard, learn, loadEnds, offerLine, toItself } from "./channels.ts";
import { listInbox } from "./inbox.ts";
import { MESSAGE_ID, openAndUpdatePins, THREAD_ID, whyHeld, type FullMessage, type Opened } from "./keys.ts";
import { api, Exit, EXIT, flag, harness, home, identities, iso, markedBy, NOT_SET_UP, only, out, plural, settle, withLock, writeAtomic, type Args, type Config, type MessageInfo, type Side } from "./lib.ts";
import { INVISIBLE } from "./scan.ts";
import { sessionName, shortFolder } from "./sessions.ts";

const PREVIEW_CHARS = 160;

/** The ids of the messages that the person deleted from this machine's view (rule P-16). */
export const deletedFile = () => join(home(), "deleted.json");

function loadDeleted(): Set<string> {
  try {
    const raw = JSON.parse(readFileSync(deletedFile(), "utf8")) as { ids?: unknown };
    return new Set(Array.isArray(raw.ids) ? raw.ids.filter((id): id is string => typeof id === "string" && MESSAGE_ID.test(id)) : []);
  } catch {
    return new Set();
  }
}

interface Known {
  info: MessageInfo;
  reader?: Config;
  sender?: { config: Config; message: FullMessage };
}

interface Seen {
  one: Known;
  opened: Opened;
  id: string;
  thread: string;
  re: string | null;
  at: number;
  from: ReturnType<typeof side>;
  to: ReturnType<typeof side>;
  incoming: boolean;
}

async function known(configs: Config[]): Promise<Map<string, Known>> {
  const all = new Map<string, Known>();
  await Promise.all(
    configs.map(async (config) => {
      const [inbox, sent] = await Promise.all([
        listInbox(config.relay, config.token, { all: true }),
        api<{ messages: FullMessage[] }>(config.relay, "GET", "/v1/sent", { token: config.token }),
      ]);
      for (const info of inbox.messages) all.set(info.id, { ...all.get(info.id), info, reader: config });
      // A channel's end learns its other end from the messages that arrived for it.
      await learn(config, inbox.messages.map(heard));
      for (const message of sent.messages) all.set(message.id, { info: message, ...all.get(message.id), sender: { config, message: { ...message, toYou: false } } });
    }),
  );
  return all;
}

async function fetched(one: Known): Promise<{ config: Config; message: FullMessage }> {
  if (one.sender && one.sender.message.sealed !== null) return one.sender;
  const config = one.reader ?? one.sender!.config;
  return { config, message: await api<FullMessage>(config.relay, "GET", `/v1/messages/${encodeURIComponent(one.info.id)}`, { token: config.token }) };
}

const side = (s: Side) => ({ email: s.email, name: s.name, device: s.device, agent: s.agent, address: s.address, verified: s.verified === true });

function signedSide(address: string, listed: Side) {
  const [email = "", device = null, agent = null] = address.split("/");
  const same = listed.email === email;
  return { email, name: same ? listed.name : "", device, agent, address, verified: same && listed.verified === true };
}

function seen(one: Known, opened: Opened, boxes: Set<string>): Seen {
  const { info } = one;
  if (opened.do === "show") {
    const e = opened.envelope;
    return { one, opened, id: e.id, thread: e.thread, re: e.re, at: Date.parse(e.at), from: signedSide(e.from, info.from), to: signedSide(e.to, info.to), incoming: boxes.has(e.toBox) };
  }
  return { one, opened, id: info.id, thread: info.thread, re: info.re, at: info.at, from: side(info.from), to: side(info.to), incoming: one.reader !== undefined };
}

function described(s: Seen) {
  const { opened } = s;
  return {
    id: s.id,
    thread: s.thread,
    re: s.re,
    at: s.at,
    bytes: s.one.info.bytes,
    state: s.one.info.state,
    from: s.from,
    to: s.to,
    incoming: s.incoming,
    encrypted: opened.do !== "show plain",
    title: opened.do === "hold" ? null : opened.content.title,
    client: opened.do === "show" ? opened.client : null,
    held: opened.do === "hold" ? whyHeld(opened) : null,
  };
}

const bodyOf = (opened: Opened) => (opened.do === "hold" ? null : opened.content.body);

function preview(text: string): string {
  const line = [...text.replace(/\s+/g, " ").trim()];
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS).join("")}…` : line.join("");
}

type Described = ReturnType<typeof described>;
type Listed = { id: string; messages: number; unread: number; started: number; last: Described & { preview: string | null } };
type Shown = Described & { body: string | null };

const plain = (text: string) => text.replace(INVISIBLE, "");
const oneLine = (text: string) => plain(text).replace(/\s+/g, " ").trim();
const party = (s: Described["from"]) => `${oneLine(s.address)}${s.name ? ` ("${oneLine(s.name)}")` : ""}${s.verified ? ", signed in" : ""}`;

function printList(listed: Listed[]): void {
  if (listed.length === 0) return out("This machine's agents have no conversations yet.");
  out(`${plural(listed.length, "conversation")} of this machine's agents, newest first:`);
  for (const { id, messages, unread, last } of listed) {
    out(`  ${oneLine(id)}  with ${party(last.incoming ? last.from : last.to)}  ${plural(messages, "message")}${unread > 0 ? `, ${unread} unread` : ""}`);
    const what = last.held !== null ? `held: ${oneLine(last.held)}` : [last.title ? `"${oneLine(last.title)}"` : "", oneLine(last.preview ?? "")].filter(Boolean).join(" ");
    out(`    ${iso(last.at)}  ${last.incoming ? "received" : "sent"}: ${what}`);
  }
  out("\nTo show one, run:\n  modelhum channels <thread-id>");
  out("To put one away, run one of these:\n  modelhum channels mark-read <thread-id>\n  modelhum channels delete <thread-id>");
}

function printThread(id: string, messages: Shown[]): void {
  out(`Conversation ${id}, ${plural(messages.length, "message")}, oldest first.\nLines that start with | are what a sender wrote.`);
  for (const m of messages) {
    out("");
    out(`${iso(m.at)}  ${oneLine(m.id)}${m.re ? `  in reply to ${oneLine(m.re)}` : ""}`);
    out(`  from ${party(m.from)}`);
    out(`  to ${party(m.to)}  ${m.incoming ? (m.state === "read" ? "read" : "unread") : oneLine(m.state)}`);
    if (m.held !== null) {
      out("  held, and nothing of it is shown.");
      for (const line of m.held.split("\n")) if (line.trim()) out(`  ${oneLine(line)}`);
      continue;
    }
    if (!m.encrypted) out("  not encrypted: it is from before Modelhum encrypted messages, so the relay could have read or written it.");
    const hidden = `${m.title ?? ""}${m.body ?? ""}`.match(INVISIBLE)?.length ?? 0;
    if (hidden > 0) out(`  ${plural(hidden, "hidden character")} taken out`);
    if (m.title) out(`  title: ${oneLine(m.title)}`);
    for (const line of plain(m.body ?? "").replace(/\n+$/, "").split("\n")) out(`  | ${line}`);
  }
}

/**
 * Marks read what an agent here has not read of one message, or of a conversation, and with
 * delete also leaves those messages out of this machine's view from then on (rule P-16).
 */
async function putAway(action: "mark-read" | "delete", target: string | undefined, json: boolean): Promise<void> {
  if (target === undefined || !(THREAD_ID.test(target) || MESSAGE_ID.test(target))) {
    throw new Exit(EXIT.usage, `usage: modelhum channels ${action} <thread-id>|<message-id> [--json]`);
  }
  const machine = await settle();
  if (!machine) throw new Exit(EXIT.refused, NOT_SET_UP);
  // What was deleted before the relay is asked. Only those ids may be dropped below.
  const deleted = loadDeleted();
  const listed = await known(identities(machine));
  // The thread and id are the relay's word. A message whose envelope says otherwise is held, and
  // then the conversations list shows it under the relay's word too.
  const chosen = [...listed.values()].filter((one) => !deleted.has(one.info.id) && (one.info.id === target || one.info.thread === target));
  if (chosen.length === 0) {
    throw new Exit(EXIT.refused, THREAD_ID.test(target) ? `this machine's agents have no message in the conversation ${target}` : `this machine's agents have no message ${target}`);
  }
  // Each is marked read as the agent here that it is for, which is what the relay takes.
  const unread = chosen.filter((one) => one.reader !== undefined && one.info.state !== "read");
  for (const one of unread) {
    await api(one.reader!.relay, "POST", `/v1/messages/${encodeURIComponent(one.info.id)}/read`, { token: one.reader!.token });
  }
  const gone = action === "delete" ? chosen.map((one) => one.info.id) : [];
  if (gone.length > 0) {
    await withLock(join(home(), "deleted.lock"), () => {
      // The relay lists the newest messages, so one that was deleted before it was asked, and
      // that it no longer lists, cannot come back, and its id need not be kept. An id that
      // another command added meanwhile may be newer than this listing, and stays.
      const kept = [...loadDeleted()].filter((id) => listed.has(id) || !deleted.has(id));
      writeAtomic(deletedFile(), `${JSON.stringify({ v: 1, ids: [...new Set([...kept, ...gone])] })}\n`);
    });
  }
  const read = unread.map((one) => one.info.id);
  if (json) return out(JSON.stringify({ read, deleted: gone }, null, 2));
  const them = (n: number) => (n === 1 ? "it" : "them");
  if (action === "delete") {
    out(`Deleted ${plural(gone.length, "message")} from this machine's conversations.\nOnly this machine stops showing ${them(gone.length)}.`);
    if (read.length > 0) out(`${read.length} of them ${read.length === 1 ? "was" : "were"} unread here, and ${read.length === 1 ? "is" : "are"} now marked read.\nThe sender sees ${them(read.length)} as read.`);
  } else if (read.length > 0) {
    out(`Marked ${plural(read.length, "message")} read.\nThe agents here no longer see ${them(read.length)} in their inbox, and the sender sees ${them(read.length)} as read.`);
  } else {
    out("Nothing to mark, because no message there waits for an agent on this machine.");
  }
}

export async function conversations(args: Args): Promise<void> {
  only(args, ["json"]);
  const json = flag(args, "json") === "true";
  const [first, ...extra] = args.positional;
  const action = first === "mark-read" || first === "delete" ? first : null;
  if (action !== null) {
    if (extra.length > 1) throw new Exit(EXIT.usage, `usage: modelhum channels ${action} <thread-id>|<message-id> [--json]`);
    if (markedBy() !== null || harness() !== null) {
      throw new Exit(
        EXIT.refused,
        `an AI cannot run modelhum channels ${action}.\nOnly the person puts away unread or held messages, in the Modelhum app or in a terminal.`,
      );
    }
    return putAway(action, extra[0], json);
  }
  const thread = first;
  if (extra.length > 0 || (thread !== undefined && !THREAD_ID.test(thread))) {
    throw new Exit(EXIT.usage, "usage: modelhum channels [<thread-id>] [--json], or modelhum channels mark-read|delete <thread-id>|<message-id> [--json]");
  }
  if (markedBy() !== null || harness() !== null) {
    throw new Exit(
      EXIT.refused,
      "an AI cannot run modelhum channels.\nIt shows message text without the marks that say it is data.\n\nTo read one message, run:\n  modelhum read <message-id>",
    );
  }
  if (!json && !process.stdin.isTTY) {
    throw new Exit(EXIT.refused, "modelhum channels runs only in a terminal.\n\nTo read one message, run:\n  modelhum read <message-id>");
  }
  const machine = await settle();
  if (!machine) throw new Exit(EXIT.refused, NOT_SET_UP);
  const agents = identities(machine);
  const boxes = new Set(agents.map((config) => config.keys.box.public));
  // What the person deleted here is not fetched or opened again (rule P-16).
  const deleted = loadDeleted();
  const knownHere = [...(await known(agents)).values()].filter((one) => !deleted.has(one.info.id));
  const got = await Promise.all(knownHere.map(fetched));
  const all: Seen[] = [];
  for (const [i, one] of knownHere.entries()) {
    const { info } = one;
    const message = { ...got[i]!.message, thread: info.thread, re: info.re, from: info.from, to: info.to };
    all.push(seen(one, await openAndUpdatePins(got[i]!.config, message, info.id), boxes));
  }
  all.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

  if (thread !== undefined) {
    const inThread = all.filter((s) => s.thread === thread);
    if (inThread.length === 0) throw new Exit(EXIT.refused, `this machine's agents have no message in the conversation ${thread}`);
    const messages: Shown[] = inThread.map((s) => ({ ...described(s), body: bodyOf(s.opened) }));
    return json ? out(JSON.stringify({ id: thread, messages }, null, 2)) : printThread(thread, messages);
  }

  const threads = new Map<string, Seen[]>();
  for (const s of all) threads.set(s.thread, [...(threads.get(s.thread) ?? []), s]);
  const ends = await channelsOf(agents, all);
  const listed: Listed[] = [...threads]
    .sort(([, a], [, b]) => b.at(-1)!.at - a.at(-1)!.at || b.at(-1)!.id.localeCompare(a.at(-1)!.id))
    .map(([id, messages]) => {
      const last = messages.at(-1)!;
      const body = bodyOf(last.opened);
      return {
        id,
        messages: messages.length,
        unread: messages.filter((s) => s.one.reader !== undefined && s.one.info.state !== "read").length,
        started: messages[0]!.at,
        last: { ...described(last), preview: body === null ? null : preview(body) },
      };
    });
  if (json) return out(JSON.stringify({ conversations: listed, channels: ends, clients: clientsOf(all) }, null, 2));
  printList(listed);
  printChannels(ends);
}

/** For each device that sent a message here that opened, the version of Modelhum in its newest one. `seen` is oldest first. */
function clientsOf(seen: Seen[]): { device: string; client: string; at: number }[] {
  const newest = new Map<string, { device: string; client: string; at: number }>();
  for (const s of seen) {
    if (s.opened.do !== "show") continue;
    const device = s.from.address.split("/").slice(0, 2).join("/");
    newest.set(device, { device, client: s.opened.client, at: s.at });
  }
  return [...newest.values()].sort((a, b) => b.at - a.at);
}

type ChannelInfo = { id: string; agent: string; address: string; peer: string | null; role: "opened" | "joined" | "offered" | "sent"; opened: number; closesAt: number | null; closed: boolean; line: string | null; session: string | null; folder: string | null };

/**
 * Each conversation is a channel (rule A-21), so each has an entry here: this machine's ends of it,
 * and for an agent here that holds no end, the end that a message to it offers, or else the one it
 * wrote on from a terminal. Newest first, with when the relay closes each. `seen` is oldest first.
 */
async function channelsOf(configs: Config[], seen: Seen[]): Promise<ChannelInfo[]> {
  const closing = new Map<string, number | null>();
  for (const config of configs) {
    const { channels } = await api<{ channels: { thread: string; closesAt: number | null }[] }>(config.relay, "GET", "/v1/channels", { token: config.token });
    for (const c of channels) closing.set(c.thread, c.closesAt);
  }
  const held = loadEnds();
  const closes = (thread: string) => {
    const closesAt = closing.get(thread) ?? null;
    return { closesAt, closed: closesAt !== null && closesAt <= Date.now() };
  };
  const unheld = new Map<string, ChannelInfo>();
  for (const s of seen) {
    const sides: [Config | undefined, "offered" | "sent"][] = [[s.one.reader, "offered"], [s.one.sender?.config, "sent"]];
    for (const [config, role] of sides) {
      if (!config || held.some((end) => end.channel === s.thread && end.owner === config.keys.sign.public)) continue;
      const key = `${s.thread} ${config.agent}`;
      const there = unheld.get(key);
      if (there && (there.role === "offered" || role === "sent")) continue;
      unheld.set(key, {
        id: s.thread,
        agent: config.agent,
        address: `${config.email}/${config.device}/${config.agent}`,
        peer: role === "offered" ? s.from.address : s.to.address,
        role,
        opened: there?.opened ?? s.at,
        ...closes(s.thread),
        line: role === "offered" ? offerLine(s.one.info, config) : null,
        session: null,
        folder: null,
      });
    }
  }
  return held
    .flatMap((end): ChannelInfo[] => {
      const config = configs.find((c) => c.keys.sign.public === end.owner);
      if (!config) return [];
      const role = end.role ?? "opened";
      const address = `${config.email}/${config.device}/${config.agent}`;
      const info: ChannelInfo = {
        id: end.channel,
        agent: config.agent,
        address,
        peer: end.peer,
        role,
        opened: end.at,
        ...closes(end.channel),
        line: end.peer === null && role === "opened" ? connectLine(address, end.channel, { fullTrust: fullTrust(end, config) }) : null,
        session: end.session === null ? null : sessionName(end.session),
        folder: end.folder === undefined ? null : shortFolder(end.folder),
      };
      // A channel that a session opened to its own agent offers its second end to another session of it.
      const waitsForSecond = toItself(end, config) && held.filter((other) => other.channel === end.channel && other.owner === end.owner).length === 1;
      return waitsForSecond ? [info, { ...info, peer: address, role: "offered", line: connectLine(address, end.channel, { fullTrust: fullTrust(end, config) }), session: null, folder: null }] : [info];
    })
    .concat([...unheld.values()])
    .sort((a, b) => b.opened - a.opened);
}

function printChannels(ends: ChannelInfo[]): void {
  if (ends.length === 0) return;
  out(`\nChannels (${ends.length}):`);
  for (const end of ends) {
    const state = end.closed ? `closed at ${iso(end.closesAt!)}` : end.closesAt !== null ? `closes at ${iso(end.closesAt)}` : end.role === "offered" ? "waiting for a session here" : end.role === "sent" ? "written from a terminal, which no session here holds" : end.peer === null ? "waiting for the other session" : "open";
    out(`  ${oneLine(end.id)}  ${oneLine(end.agent)}${end.session === null ? "" : ` ("${oneLine(end.session)}")`} ↔ ${end.peer === null ? "no other end yet" : oneLine(end.peer)}  ${state}`);
  }
  const offered = ends.filter((end) => end.role === "offered" && !end.closed && end.line !== null);
  if (offered.length > 0) {
    out(`\nTo connect an AI session to ${offered.length === 1 ? "the channel that waits for one" : "a channel that waits for one"}, paste its line into that session:`);
    for (const end of offered) if (end.line !== null) out(`  ${oneLine(end.line)}`);
  }
  const waiting = ends.filter((end) => end.role === "opened" && end.peer === null && !end.closed && end.line !== null);
  if (waiting.length > 0) {
    out(`\nTo connect the other AI session to ${waiting.length === 1 ? "the channel that waits for it" : "a channel that waits for it"}, paste its line into that session:`);
    for (const end of waiting) if (end.line !== null) out(`  ${oneLine(end.line)}`);
  }
  if (ends.some((end) => (end.role === "opened" || end.role === "joined") && !end.closed)) out("\nTo close one, run:\n  modelhum close-channel <channel-id> [--at <when>]");
}
