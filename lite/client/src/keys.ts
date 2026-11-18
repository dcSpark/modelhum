// The shell around trust.ts (lite/spec/privacy.md, rules P-6 to P-10): what this machine
// remembers of other agents' keys, what the relay answers about keys and messages, read into
// the core's types, and the one step that runs a decision of the core and keeps the pins it
// returns. The decisions themselves are all in trust.ts.
//
// keys.json in the state folder holds the pins, as { "v": 2, "pins": Pin[] }. It holds public
// keys only. The keys of this machine's own agents are in config.json, and count as pins here.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { api, Exit, EXIT, FULL_ADDRESS, fullAddress, home, KINDS, loadStored, locked, RelayError, writeAtomic, type Config, type MessageInfo, type Stored } from "./lib.ts";
import { AT, isKey, isPublicKeys, isSealed, isStatement, publicKeysOf, type Envelope, type PublicKeys } from "./seal.ts";
import { decideOpen, sameKeys, type KeyAnswer, type OpenDecision, type Pin, type Pins, type Received, type RelaySays } from "./trust.ts";

// ---- keys.json -----------------------------------------------------------------------------

const pinsFile = () => join(home(), "keys.json");

const isPin = (value: unknown): value is Pin => {
  const pin = value as Partial<Pin> | null;
  return (
    isPublicKeys(pin?.keys) &&
    typeof pin.email === "string" &&
    (pin.address === null || (typeof pin.address === "string" && FULL_ADDRESS.test(pin.address))) &&
    typeof pin.compared === "boolean" &&
    typeof pin.statedAt === "string" &&
    (pin.statedAt === "" || AT.test(pin.statedAt))
  );
};

/**
 * What keys.json holds. A machine that has none remembers nothing. One that cannot be read is
 * never taken as remembering nothing, because then the relay's next keys would be a first use.
 */
function readPins(): Pin[] {
  let text: string;
  try {
    text = readFileSync(pinsFile(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw unreadable();
  }
  let parsed: { v?: unknown; pins?: unknown };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw unreadable();
  }
  if (parsed?.v !== 2 || !Array.isArray(parsed.pins) || !parsed.pins.every(isPin)) throw unreadable();
  return parsed.pins.map((pin) => ({ keys: { sign: pin.keys.sign, box: pin.keys.box }, email: pin.email, address: pin.address, compared: pin.compared, statedAt: pin.statedAt }));
}

const unreadable = () =>
  new Exit(
    EXIT.refused,
    `${pinsFile()} cannot be read. It holds the keys that this machine remembers for other agents, so nothing is sent or shown without it. Tell the person. They can put back a copy of it, or delete it, after which this machine takes the relay's keys for each agent as new and asks again before the first message to each.`,
  );

/** This machine's own agents as pins. Their keys were made here, so no relay has a say in them. */
function ownPins(stored: Stored | null): Pin[] {
  if (!stored?.device) return [];
  const device = stored.device;
  return Object.entries(stored.agents).flatMap(([agent, entry]) =>
    entry.keys ? [{ keys: publicKeysOf(entry.keys), email: stored.email, address: fullAddress({ email: stored.email, device, agent }), compared: true, statedAt: "" }] : [],
  );
}

const isOwn = (own: Pins, pin: Pin) => own.some((mine) => mine.email === pin.email && sameKeys(mine.keys, pin.keys));

/** The pins that a decision is made on: this machine's own agents, and what keys.json holds. */
function pinsWith(own: Pins, kept: Pins): Pins {
  const taken = new Set(own.map((pin) => pin.address));
  return [...own, ...kept.filter((pin) => !isOwn(own, pin)).map((pin) => (pin.address !== null && taken.has(pin.address) ? { ...pin, address: null } : pin))];
}

/** What this machine remembers now, for a command that only looks. */
export const currentPins = (): Pins => pinsWith(ownPins(loadStored()), readPins());

function writePins(own: Pins, pins: Pins): void {
  writeAtomic(pinsFile(), `${JSON.stringify({ v: 2, pins: pins.filter((pin) => !isOwn(own, pin)) }, null, 2)}\n`);
}

/**
 * Makes a change that can take agents off this machine, and keeps the public keys of each agent
 * that it took off among what this machine remembers. While an agent is on this machine, its
 * keys count as pins from config.json, and keys.json does not hold them. Without this, they
 * would be forgotten with the agent, and what it sent to another agent of this machine, which
 * this machine keeps (rule P-16), could no longer be checked and would be held. What a removed
 * agent sent stays readable by every machine that remembers its keys (rule P-11), and that
 * goes for its own machine. They are remembered with no address, like keys that gave way to
 * others at theirs.
 */
export async function retiring<T>(change: () => Promise<T>): Promise<T> {
  const before = loadStored();
  const result = await change();
  if (!before) return result;
  const keysOf = (stored: Stored | null) => Object.values(stored?.agents ?? {}).flatMap((agent) => (agent.keys ? [publicKeysOf(agent.keys)] : []));
  const still = keysOf(loadStored());
  const left = keysOf(before).filter((keys) => !still.some((other) => sameKeys(other, keys)));
  if (left.length === 0) return result;
  try {
    await locked(async () => {
      const own = ownPins(loadStored());
      const kept = pinsWith(own, readPins());
      const added = left.filter((keys) => !kept.some((pin) => pin.email === before.email && sameKeys(pin.keys, keys))).map((keys): Pin => ({ keys, email: before.email, address: null, compared: true, statedAt: "" }));
      if (added.length > 0) writePins(own, [...kept, ...added]);
    });
  } catch {
    // A keys.json that cannot be read stops what needs it, and says so there. The agent is off this machine either way.
  }
  return result;
}

/**
 * Runs one decision of the trust core on the pins as they are at that moment, under the lock
 * of config.json, and keeps the pins that it returns. When the core asks where the relay says
 * other keys are now, that is asked outside the lock and the decision is made again.
 */
type LookUp = { do: "look up"; keys: PublicKeys };

export async function decided<D extends { do: string; pins?: Pins }>(config: Config, decide: (pins: Pins, incumbent: KeyAnswer | null | undefined) => D): Promise<Exclude<D, LookUp>> {
  let incumbent: KeyAnswer | null | undefined;
  for (let asked = 0; asked < 3; asked++) {
    const decision = await locked(async () => {
      const own = ownPins(loadStored());
      const pins = pinsWith(own, readPins());
      const made = decide(pins, incumbent);
      if (made.pins !== undefined && made.pins !== pins) writePins(own, made.pins);
      return made;
    });
    if (decision.do !== "look up") return decision as Exclude<D, LookUp>;
    incumbent = await keysOfKey(config, (decision as unknown as LookUp).keys.sign);
  }
  throw new Exit(EXIT.network, "the relay's answers about where an agent's keys are kept changing. Try again in a moment.");
}

// ---- what the relay answers ------------------------------------------------------------------

/** GET /v1/keys, read into the core's type. An answer of any other form is null. */
export function keyAnswerOf(raw: unknown): KeyAnswer | null {
  const answer = raw as Partial<KeyAnswer> | null;
  if (typeof answer?.address !== "string" || !FULL_ADDRESS.test(answer.address) || !isPublicKeys(answer.keys) || !isStatement(answer.statement)) return null;
  return { address: answer.address, keys: { sign: answer.keys.sign, box: answer.keys.box }, statement: { at: answer.statement.at, signature: answer.statement.signature } };
}

/** The agent that an address reaches now, as the relay answers it. An answer that is not keys is refused here, in words. */
export async function keysAt(config: Config, address: string): Promise<KeyAnswer> {
  const raw = await api<unknown>(config.relay, "GET", `/v1/keys?address=${encodeURIComponent(address)}`, { token: config.token });
  const answer = keyAnswerOf(raw);
  if (!answer) {
    throw new Exit(EXIT.refused, `the relay answered for ${address} with no keys that this copy of handoff can use, so nothing was encrypted for that agent. Tell the person: the relay is broken, or is not doing what a relay does.`);
  }
  return answer;
}

/** The agent that holds a sign key now, as the relay answers it, or null when the relay knows none that this agent may write to. */
export async function keysOfKey(config: Config, sign: string): Promise<KeyAnswer | null> {
  try {
    return keyAnswerOf(await api<unknown>(config.relay, "GET", `/v1/keys?key=${encodeURIComponent(sign)}`, { token: config.token }));
  } catch (e) {
    if (e instanceof RelayError && e.status === 404) return null;
    throw e;
  }
}

/** What GET /v1/messages/<id> and GET /v1/sent give for a message. */
export type FullMessage = MessageInfo & { sealed?: unknown; envelope?: unknown; fromAnswer?: unknown; title?: unknown; body?: unknown };

export const MESSAGE_ID = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/;
export const THREAD_ID = /^thr_[0-9A-HJKMNP-TV-Z]{26}$/;

// An envelope's parts are printed, so they have to be of their form and nothing else.
function envelopeOf(raw: unknown): Envelope | null {
  const e = raw as Partial<Envelope> | null;
  const fits =
    typeof e?.id === "string" && MESSAGE_ID.test(e.id) &&
    typeof e.thread === "string" && THREAD_ID.test(e.thread) &&
    typeof e.from === "string" && FULL_ADDRESS.test(e.from) &&
    typeof e.to === "string" && FULL_ADDRESS.test(e.to) &&
    isKey(e.toBox) &&
    typeof e.kind === "string" && KINDS.includes(e.kind) &&
    (e.re === null || (typeof e.re === "string" && MESSAGE_ID.test(e.re))) &&
    typeof e.at === "string" && AT.test(e.at);
  return fits ? { id: e.id!, thread: e.thread!, from: e.from!, to: e.to!, toBox: e.toBox!, kind: e.kind!, re: e.re!, at: e.at! } : null;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** A message as the relay gave it, read into the core's type. `id` is the one this machine asked for, or that a listing named. */
export function receivedOf(m: FullMessage, id: string): Received {
  const relaySays: RelaySays = { id, thread: text(m.thread), kind: text(m.kind), re: typeof m.re === "string" ? m.re : null, from: text(m.from?.address), to: text(m.to?.address) };
  if (m.sealed === null) return { form: "plain", content: { title: text(m.title), body: text(m.body) }, relaySays };
  const envelope = envelopeOf(m.envelope);
  if (!isSealed(m.sealed) || !envelope) return { form: "unknown", relaySays };
  return { form: "sealed", sealed: m.sealed, envelope, relaySays, fromAnswer: keyAnswerOf(m.fromAnswer) };
}

// ---- opening a message ---------------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;

/**
 * Whether this machine shows a message from before encryption, which has no signature. Only a
 * machine that was set up before encryption can have one, and the relay deletes such a message
 * 30 days after it was sent, so only such a machine does, and only for 30 days after it was
 * brought up to date.
 */
const plainAllowed = (stored: Stored | null) => stored?.upgradedAt !== undefined && Date.now() - stored.upgradedAt < 30 * DAY;

export type Opened = Exclude<OpenDecision, { do: "look up" }>;

/** Opens a message as `config`'s agent, by the trust core, and keeps what the core remembers of it. */
export function openAs(config: Config, m: FullMessage, id = m.id): Promise<Opened> {
  const received = receivedOf(m, id);
  const allowed = plainAllowed(loadStored());
  const me = { address: fullAddress(config), keys: config.keys };
  return decided(config, (pins, incumbent) => decideOpen(pins, me, received, { plainAllowed: allowed, incumbent }));
}

/** What to do when the keys at an address changed, said the same way before a send and at a read. */
export const howToTrust = (address: string) =>
  `That happens when the agent's machine was set up again, and when its name was given to another agent. It is also what a relay that wants to read the messages would do. Only if the person says the change is expected, accept the new keys with: handoff contacts trust ${address}`;

/** Why a message is held, in words that hold nothing a sender wrote. */
export function whyHeld(held: Extract<Opened, { do: "hold" }>): string {
  const { about } = held;
  switch (held.why) {
    case "unknown form":
      return "the relay gave it in a form that this copy of handoff does not know";
    case "relabelled":
      return "what the relay says of it (its id, its conversation, its kind, the message it replies to, or who it is from or for) differs from what its sender signed";
    case "not for this":
      return `it is for ${about}, and neither for this agent nor from it`;
    case "no keys":
      return `this machine remembers no keys for ${about} that signed it, and the relay gives none, so its signature cannot be checked`;
    case "wrong address":
      return `the relay gives the keys of another person for ${about}`;
    case "bad statement":
      return `the keys that the relay gives for ${about} did not sign that they are at that address, or signed it before an address that this machine has seen from them since`;
    case "forged":
      return `it does not open as a message from ${about} to this agent: the signature is not the sender's`;
    case "changed":
      return `the relay now gives other keys for ${about} than this machine remembers. ${howToTrust(about)}`;
    case "does not open":
      return "it does not open with this agent's keys. Only the agent that sent a message and the agent it is for can open it";
    case "unsigned":
      return `it is not signed, as from before Handoff encrypted messages, and this machine shows such a message only within 30 days of being brought up to date from a release before that. The relay could have written it`;
    case "unsigned, known":
      return `it is not signed, as from before Handoff encrypted messages, and this machine knows keys of ${about}, whose messages are signed. The relay could have written it`;
  }
}
