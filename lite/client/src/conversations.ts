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
//          address is the agent's full address as it is today: email/device/agent. device and
//          agent are null, and address is the email, when the relay no longer knows the agent.
//
// "unread" counts the messages for this machine's agents that they have not read. "preview" is
// the start of the text on one line, at most 160 characters. Title, preview, and body are what
// a sender wrote, so the app shows them as plain text. A conversation is built from the last 50
// messages that each agent here received and the last 50 that it sent, which is what the relay
// lists. Looking at a conversation this way marks nothing read.
//
// These commands print message text in bulk, without the lines that tell an agent that the text
// is data. So they refuse to run inside an agent program. The app runs them with
// HANDOFF_HARNESS=none in their environment, or with none of the variables that such a program
// sets.

import { open, type FullMessage, type Opened } from "./keys.ts";
import { api, Exit, EXIT, flag, harness, identities, KINDS, NOT_SET_UP, only, out, settle, type Args, type Config, type MessageInfo, type Side } from "./lib.ts";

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
async function opened(one: Known): Promise<Opened> {
  if (one.sender && one.sender.message.sealed !== null) return open(one.sender.config, one.sender.message);
  const config = one.reader ?? one.sender!.config;
  return open(config, await api<FullMessage>(config.relay, "GET", `/v1/messages/${encodeURIComponent(one.info.id)}`, { token: config.token }));
}

const side = (s: Side) => ({ email: s.email, name: s.name, device: s.device, agent: s.agent, address: s.address, verified: s.verified === true });

function described(one: Known, content: Opened) {
  const { info } = one;
  return {
    id: info.id,
    thread: info.thread,
    kind: KINDS.includes(info.kind) ? info.kind : "message",
    re: info.re,
    at: info.at,
    bytes: info.bytes,
    state: info.state,
    from: side(info.from),
    to: side(info.to),
    incoming: one.reader !== undefined,
    encrypted: content.state !== "plain",
    title: content.state === "held" ? null : content.title,
    held: content.state === "held" ? content.why : null,
  };
}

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
  if (harness() !== null) {
    throw new Exit(
      EXIT.refused,
      "handoff conversations is for the Handoff app, which shows a person their conversations. It prints the text of many messages without marking it as data, so it does not run inside an agent program. Read one message with: handoff read <message-id>",
    );
  }
  const machine = await settle();
  if (!machine) throw new Exit(EXIT.refused, NOT_SET_UP);
  const all = [...(await known(identities(machine))).values()].sort((a, b) => a.info.at - b.info.at || a.info.id.localeCompare(b.info.id));

  if (thread !== undefined) {
    const inThread = all.filter((one) => one.info.thread === thread);
    if (inThread.length === 0) throw new Exit(EXIT.refused, `this machine's agents have no message in the conversation ${thread}`);
    const messages = [];
    for (const one of inThread) {
      const content = await opened(one);
      messages.push({ ...described(one, content), body: content.state === "held" ? null : content.body });
    }
    return out(JSON.stringify({ id: thread, messages }, null, 2));
  }

  const threads = new Map<string, Known[]>();
  for (const one of all) threads.set(one.info.thread, [...(threads.get(one.info.thread) ?? []), one]);
  const listed = [];
  for (const [id, messages] of [...threads].sort(([, a], [, b]) => b.at(-1)!.info.at - a.at(-1)!.info.at)) {
    const last = messages.at(-1)!;
    const content = await opened(last);
    listed.push({
      id,
      messages: messages.length,
      unread: messages.filter((one) => one.reader !== undefined && one.info.state !== "read").length,
      last: { ...described(last, content), preview: content.state === "held" ? null : preview(content.body) },
    });
  }
  out(JSON.stringify({ conversations: listed }, null, 2));
}
