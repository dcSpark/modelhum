// What this machine keeps of its agents' messages (rules P-16 to P-18 in lite/spec/privacy.md).
// The relay holds a message only until the agent it is for has read it, so the history of a
// conversation is here, in the state folder, and nowhere else.
//
// messages/<message id>.json holds one message that an agent here sent or read, as
// { "v": 1, "message", "sentWith", "signer", "readAt", "told", "state", "stateAt" }. "message" is
// the message exactly as the relay gave it or as this machine sent it: what its sender sealed
// and signed, and the envelope. Nothing of it is in the clear. A kept message is opened with the
// agent's keys each time it is shown, by the same rules as one that arrives (trust.ts), so a
// file that something else wrote here shows nothing that its sender did not sign.
//
// A message that is held is not kept: it stays unread on the relay, as before.

import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { receivedOf, type FullMessage } from "./keys.ts";
import { api, home, locked, writeAtomic } from "./lib.ts";
import { isPublicKeys, signedBy, type PublicKeys } from "./seal.ts";

/** How far a message that an agent here sent has come: the relay has it, the agent it is for listed it, nobody can read it any more, or that agent read it. */
export type State = "queued" | "delivered" | "undelivered" | "read";
const STATES: readonly State[] = ["queued", "delivered", "undelivered", "read"];
export const isState = (value: unknown): value is State => STATES.includes(value as State);
/** The later of two states. A message that was read stays read, whatever is said of it afterwards. */
export const laterOf = (a: State, b: State): State => (STATES.indexOf(b) > STATES.indexOf(a) ? b : a);

export interface Kept {
  v: 1;
  /** The message as the relay gave it, or as this machine sent it. */
  message: FullMessage;
  /** The sign key of the agent here that sent it, or null for one that an agent here only received. */
  sentWith: string | null;
  /** The keys that signed it, for one that an agent here read: they are its sender, whatever its address becomes. */
  signer: PublicKeys | null;
  /** When the agent here that it is for read it. Null for one that no agent here has read. */
  readAt: number | null;
  /** Whether the relay was told that it was read, which is when the relay lets go of it. */
  told: boolean;
  /** What its sender knows of it, and since when. For one that an agent here only received, it is read. */
  state: State;
  stateAt: number;
}

const MESSAGE_ID = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/;
const folder = () => join(home(), "messages");
const fileOf = (id: string) => join(folder(), `${id}.json`);

const isSide = (value: unknown): boolean => {
  const side = value as { email?: unknown; address?: unknown } | null;
  return typeof side?.email === "string" && typeof side.address === "string";
};

/** One file's content as a kept message, or null when it is not one. */
function parsed(text: string, id: string): Kept | null {
  let kept: Partial<Kept> | null;
  try {
    kept = JSON.parse(text) as Partial<Kept> | null;
  } catch {
    return null;
  }
  const m = kept?.message as Partial<FullMessage> | null | undefined;
  const fits =
    kept?.v === 1 &&
    typeof m === "object" && m !== null && m.id === id &&
    typeof m.thread === "string" && typeof m.kind === "string" && typeof m.at === "number" && typeof m.bytes === "number" &&
    (m.re === null || typeof m.re === "string") && isSide(m.from) && isSide(m.to) &&
    (kept.sentWith === null || typeof kept.sentWith === "string") &&
    (kept.signer === null || isPublicKeys(kept.signer)) &&
    (kept.readAt === null || typeof kept.readAt === "number") &&
    typeof kept.told === "boolean" && isState(kept.state) && typeof kept.stateAt === "number";
  return fits ? (kept as Kept) : null;
}

/** The message with this id that this machine keeps, or null. */
export function keptMessage(id: string): Kept | null {
  if (!MESSAGE_ID.test(id)) return null;
  try {
    return parsed(readFileSync(fileOf(id), "utf8"), id);
  } catch {
    return null;
  }
}

/** Every message that this machine keeps, in no order. */
export function keptMessages(): Kept[] {
  let names: string[];
  try {
    names = readdirSync(folder());
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const id = name.endsWith(".json") ? name.slice(0, -".json".length) : "";
    const kept = keptMessage(id);
    return kept ? [kept] : [];
  });
}

/**
 * Changes what this machine keeps of one message, under the lock of config.json, so that the
 * watcher and a command that both learn something of it lose nothing. `change` gets what is
 * kept now, or null, and returns what to keep. Returning what it got writes nothing.
 */
export function keep(id: string, change: (before: Kept | null) => Kept | null): Promise<Kept | null> {
  if (!MESSAGE_ID.test(id)) return Promise.resolve(null);
  return locked(async () => {
    const before = keptMessage(id);
    const after = change(before);
    if (after !== null && after !== before) {
      mkdirSync(folder(), { recursive: true, mode: 0o700 });
      writeAtomic(fileOf(id), `${JSON.stringify(after)}\n`);
    }
    return after;
  });
}

/** The box key that a kept message was encrypted for: the agent that it is for. */
export function boxOf(kept: Kept): string | null {
  const envelope = kept.message.envelope as { toBox?: unknown } | null | undefined;
  return typeof envelope?.toBox === "string" ? envelope.toBox : null;
}

/** The size of a sealed message's encrypted title and text, as the relay counts it. */
export const sealedBytes = (sealed: { text: string }) => Buffer.from(sealed.text, "base64url").length;

/** What it takes to ask the relay as one of this machine's agents about what it sent. */
export interface Sender {
  relay: string;
  token: string;
  keys: { sign: { public: string } };
}

interface Receipt {
  id: string;
  state: State;
  at: number;
}

const isReceipt = (value: unknown): value is Receipt => {
  const receipt = value as Partial<Receipt> | null;
  return typeof receipt?.id === "string" && MESSAGE_ID.test(receipt.id) && isState(receipt.state) && typeof receipt.at === "number";
};

/**
 * How long a receipt for a message that this machine does not keep is left on the relay. A send
 * keeps its copy right after the relay took the message, and a watcher can be handed the
 * receipt in between. After this long no send is still on its way to keeping it.
 */
const RECEIPT_GRACE_MS = 5 * 60 * 1000;

/** How many answers of receipts one collection asks for at most, so that a relay that never runs out does not hold a command. */
const RECEIPT_ANSWERS = 50;

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** When a message's id was made: it starts with its sender's time, and this machine made the ids of what it sent. */
const madeAt = (id: string) => [...id.slice("msg_".length, "msg_".length + 10)].reduce((ms, letter) => ms * 32 + CROCKFORD.indexOf(letter), 0);

/**
 * Collects the receipts that the relay holds for this agent (rule P-18): that a message it sent
 * was listed by the agent it is for, was read by it, or can no longer be read by anyone. Each
 * is kept with the message, and only then is the relay told, which is when it lets go of the
 * receipt. A receipt for a message that this machine does not keep yet stays on the relay for
 * the next time, because the send that will keep it may still be running. One for a message
 * that it will never keep, as after its state folder was lost, is let go of once the message
 * is older than a send takes. A receipt is the relay's word.
 *
 * The relay gives the oldest receipts first, some hundreds at a time, and says after each
 * answer how many it still holds. So this asks again while it holds more than were left there
 * on purpose, and stops when an answer brought nothing to keep. Returns how many the relay
 * still holds afterwards.
 */
export async function collectReceipts(as: Sender): Promise<number> {
  for (let answers = 1; ; answers++) {
    const answer = await api<{ receipts?: unknown }>(as.relay, "GET", "/v1/receipts", { token: as.token });
    const receipts = (Array.isArray(answer.receipts) ? answer.receipts : []).filter(isReceipt);
    const done: Receipt[] = [];
    for (const receipt of receipts) {
      const kept = keptMessage(receipt.id);
      if (!kept) {
        if (Date.now() - madeAt(receipt.id) >= RECEIPT_GRACE_MS) done.push(receipt);
        continue;
      }
      if (kept.sentWith === as.keys.sign.public && laterOf(kept.state, receipt.state) !== kept.state) {
        await keep(receipt.id, (before) => (before && before.sentWith === as.keys.sign.public ? { ...before, state: laterOf(before.state, receipt.state), stateAt: receipt.at } : before));
      }
      done.push(receipt);
    }
    const left = receipts.length - done.length;
    if (done.length === 0) return left;
    const told = await api<{ receipts?: unknown }>(as.relay, "POST", "/v1/receipts/ack", { token: as.token, body: { receipts: done.map(({ id, state }) => ({ id, state })) } });
    const held = typeof told.receipts === "number" ? told.receipts : left;
    if (held <= left || answers >= RECEIPT_ANSWERS) return held;
  }
}

/**
 * Brings what this machine keeps of what one agent sent up to date: its receipts, and then
 * whatever the relay still lists as sent by it. A message that this machine does not keep yet
 * is kept, when this agent's keys signed it: that is one from before machines kept their own,
 * which the relay holds for 30 days. Returns what the relay listed.
 */
export async function syncSent(as: Sender, all = false): Promise<FullMessage[]> {
  await collectReceipts(as);
  const { messages } = await api<{ messages: FullMessage[] }>(as.relay, "GET", `/v1/sent${all ? "?all=1" : ""}`, { token: as.token });
  for (const m of messages) {
    const said: State = isState(m.state) ? m.state : "queued";
    const kept = keptMessage(m.id);
    if (kept) {
      // A message between two agents of this machine can be kept by the one that read it
      // first: one from before machines kept their own, or one whose reader was quicker than
      // its send. It is this agent's too when this agent's keys signed what is kept.
      const signed = receivedOf(kept.message, m.id);
      const mine = kept.sentWith === null && signed.form === "sealed" && signedBy(signed.sealed, signed.envelope, as.keys.sign.public);
      if (mine || (kept.sentWith !== null && laterOf(kept.state, said) !== kept.state)) {
        await keep(m.id, (before) => (before ? { ...before, sentWith: before.sentWith ?? (mine ? as.keys.sign.public : null), state: laterOf(before.state, said), stateAt: Date.now() } : before));
      }
      continue;
    }
    const received = receivedOf(m, m.id);
    if (received.form !== "sealed" || !signedBy(received.sealed, received.envelope, as.keys.sign.public)) continue;
    await keep(m.id, (before) => before ?? { v: 1, message: { ...m, toYou: false }, sentWith: as.keys.sign.public, signer: null, readAt: null, told: true, state: said, stateAt: Date.now() });
  }
  return messages;
}
