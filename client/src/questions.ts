import { atTerminal, loadEnds, sessionHere, sight, updateEnds, type ChannelEnd, type Question } from "./channels.ts";
import { COMMAND } from "./flavor.ts";
import { listInbox, watchInbox } from "./inbox.ts";
import { MESSAGE_ID, openAndUpdatePins, type FullMessage } from "./keys.ts";
import { api, Exit, EXIT, flag, fullAddress, only, out, ready, type Args, type Config } from "./lib.ts";
import { syncRoomEvents } from "./room-client.ts";
import { memberKey } from "./rooms.ts";
import { keyHash } from "./seal.ts";

export function questionEnd(config: Config, channel: string): ChannelEnd {
  const session = sessionHere();
  const end = loadEnds().find((e) => e.channel === channel && e.owner === config.keys.sign.public && e.session === session);
  if (atTerminal() || !end) throw new Exit(EXIT.refused, "Use the session that holds this channel.");
  return end;
}

export function questionId(args: Args, command: "reply" | "follow"): string {
  const id = args.positional[0];
  if (!id || args.positional.length !== 1 || !MESSAGE_ID.test(id)) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} ${command} <question-id>${command === "follow" ? " [--wait <seconds>]" : ""}`);
  }
  return id;
}

export function findQuestion(config: Config, id: string, direction: Question["direction"]) {
  const session = sessionHere();
  for (const end of loadEnds()) {
    if (atTerminal() || end.session !== session || end.owner !== config.keys.sign.public) continue;
    const question = end.questions?.find((q) => q.session === session && q.seat === end.seat && q.direction === direction && q.id === id);
    if (question) return { question, end };
  }
  throw new Exit(EXIT.refused, direction === "received"
    ? "This session has not read a question with this ID.\nRead the question in the session that holds the channel."
    : "This session has no question with this ID.\nUse the session that sent the question.");
}

export async function rememberQuestion(end: ChannelEnd, details: Omit<Question, "seat" | "session">): Promise<void> {
  await updateEnds((ends) => {
    const current = ends.find((e) => e.owner === end.owner && e.channel === end.channel && e.session === end.session && e.seat === end.seat);
    if (!current) return;
    const questions = current.questions ??= [];
    const prior = questions.find((q) => q.id === details.id && q.direction === details.direction);
    if (!prior) questions.push({ ...details, session: current.session, seat: current.seat });
    else if (details.replied) prior.replied = details.replied;
  });
}

async function answer(config: Config, end: ChannelEnd, q: Question): Promise<string | undefined> {
  const room = q.room;
  if (room) {
    const { messages } = await syncRoomEvents(config, end.channel, end, room.seq, { history: true });
    const me = memberKey({ address: fullAddress(config), seat: q.seat });
    return messages.find(({ payload, envelope }) => typeof payload.exchange === "object" &&
      payload.exchange.answerTo === q.id && payload.kind === "message" && envelope.fromSign === q.peerSign &&
      envelope.epoch === room.epoch && memberKey({ address: envelope.from, seat: payload.fromSeat }) === room.target &&
      payload.mentions.length === 1 && payload.mentions[0] === me)?.id;
  }
  const { messages } = await listInbox(config.relay, config.token, { all: true });
  for (const m of messages) {
    if (m.thread !== end.channel || m.re !== q.id || !MESSAGE_ID.test(m.id) ||
        sight(loadEnds(), config, m, { session: q.session }) !== "held") continue;
    const raw = await api<FullMessage>(config.relay, "GET", `/v1/messages/${m.id}`, { token: config.token });
    const opened = await openAndUpdatePins(config, raw, m.id);
    if (opened.do === "show" && opened.signedBy !== "this agent" && opened.other &&
        keyHash(opened.other.keys.sign) === q.peerSign && opened.envelope.thread === end.channel && opened.envelope.re === q.id &&
        typeof opened.content.exchange === "object" && opened.content.exchange.answerTo === q.id) return m.id;
  }
}

export async function follow(args: Args): Promise<void> {
  only(args, ["wait"]);
  const id = questionId(args, "follow");
  const seconds = Number(flag(args, "wait") ?? 0);
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) throw new Exit(EXIT.usage, "--wait takes a number of seconds from 0 to 3600.");
  const config = await ready();
  const deadline = Date.now() + seconds * 1000;
  const mail = seconds ? watchInbox(config.relay, config.token) : undefined;
  try {
    for (;;) {
      const { end, question } = findQuestion(config, id, "sent");
      const before = mail && await listInbox(config.relay, config.token);
      const reply = await answer(config, end, question);
      findQuestion(config, id, "sent");
      if (reply) return out(`Reply ${reply} to question ${id}.\n\nTo read it, run:\n  ${COMMAND} read ${reply} --channel ${end.channel} --save-trusted`);
      if (!mail || !before || Date.now() >= deadline) return out(`No reply yet to question ${id}.\n\nTo check again, run:\n  ${COMMAND} follow ${id}`);
      await mail.next({ unread: before.messages.length, requests: before.requests, revision: before.revision }, deadline);
    }
  } finally {
    mail?.close();
  }
}
