import { readFileSync } from "node:fs";
import { join } from "node:path";
import { api, cloudProgram, Exit, EXIT, FULL_ADDRESS, fullAddress, harness, home, loadStored, locked, PROGRAMS, RelayError, writeAtomic, type Config, type MessageInfo, type Stored } from "./lib.ts";
import { AT, isDigest, isPublicKeys, isSealed, isStatement, keyCode, MESSAGE_ID, publicKeysOf, type Envelope, type PublicKeys } from "./seal.ts";
import { decideOpen, decideSend, emailOf, sameKeys, personApproved, type KeyAnswer, type KeyChange, type OpenDecision, type Pin, type Pins, type Received, type RelaySays, type SendDecision } from "./trust.ts";
import { contactTrust, noteKeyChangeLocked } from "./contact-trust.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";


const pinsFile = () => join(home(), "keys.json");

const PINS_VERSION = 4;

/** A file from before ML-KEM and ML-DSA has keys that no agent uses now, so it remembers nothing. */
const isFromEarlierVersion = (file: { v?: unknown }) => typeof file?.v === "number" && Number.isInteger(file.v) && file.v >= 1 && file.v < PINS_VERSION;

const isPin = (value: unknown): value is Pin => {
  const pin = value as Partial<Pin> | null;
  return (
    isPublicKeys(pin?.keys) &&
    typeof pin.email === "string" &&
    (pin.address === null || (typeof pin.address === "string" && FULL_ADDRESS.test(pin.address))) &&
    (pin.comparison === "unchecked" || pin.comparison === "matched" || pin.comparison === "mismatched") &&
    (pin.byPerson === undefined || pin.byPerson === true) &&
    typeof pin.statedAt === "string" &&
    (pin.statedAt === "" || AT.test(pin.statedAt))
  );
};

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
  if (isFromEarlierVersion(parsed)) return [];
  if (parsed?.v !== PINS_VERSION || !Array.isArray(parsed.pins) || !parsed.pins.every(isPin)) throw unreadable();
  return parsed.pins.map((pin) => ({ keys: { sign: pin.keys.sign, box: pin.keys.box }, email: pin.email, address: pin.address, comparison: pin.comparison, statedAt: pin.statedAt, ...(pin.byPerson ? { byPerson: true } : {}) }));
}

const unreadable = () =>
  new Exit(
    EXIT.refused,
    `${pinsFile()} cannot be read.\nIt has the keys of other agents.\nUntil it can be read, nothing is sent or shown.\n\n` +
      "Tell the person.\nThey can do one of these:\n- Put back a copy of the file.\n- Delete the file. This machine then treats the keys of each agent as new, and asks again before the first message to each.",
  );

function ownPins(stored: Stored | null): Pin[] {
  if (!stored?.device) return [];
  const device = stored.device;
  return Object.entries(stored.agents).flatMap(([agent, entry]) =>
    entry.keys ? [{ keys: publicKeysOf(entry.keys), email: stored.email, address: fullAddress({ email: stored.email, device, agent }), comparison: "matched", statedAt: "" }] : [],
  );
}

const isOwn = (own: Pins, pin: Pin) => own.some((mine) => mine.email === pin.email && sameKeys(mine.keys, pin.keys));

function pinsWith(own: Pins, kept: Pins): Pins {
  const taken = new Set(own.map((pin) => pin.address));
  const local = own.map((pin): Pin => kept.some((p) => p.comparison === "mismatched" && p.email === pin.email && sameKeys(p.keys, pin.keys)) ? { ...pin, comparison: "mismatched" } : pin);
  return [...local, ...kept.filter((pin) => !isOwn(own, pin)).map((pin) => (pin.address !== null && taken.has(pin.address) ? { ...pin, address: null } : pin))];
}

export const currentPins = (): Pins => pinsWith(ownPins(loadStored()), readPins());

function writePins(own: Pins, pins: Pins): void {
  writeAtomic(pinsFile(), `${JSON.stringify({ v: PINS_VERSION, pins: pins.filter((pin) => pin.comparison === "mismatched" || !isOwn(own, pin)) }, null, 2)}\n`);
}

/** Remembers the keys that an approval vouched for (rule A-13). Caller holds the config lock until what depends on them is saved. */
export function updatePinsLocked(change: (pins: Pins) => Pins): void {
  const own = ownPins(loadStored());
  writePins(own, change(pinsWith(own, readPins())));
}

type LookUp = { do: "look up"; keys: PublicKeys };

export async function decided<D extends { do: string; pins?: Pins; changed?: KeyChange }>(config: Config, decide: (pins: Pins, incumbent: KeyAnswer | null | undefined) => D): Promise<Exclude<D, LookUp>> {
  let incumbent: KeyAnswer | null | undefined;
  for (let asked = 0; asked < 3; asked++) {
    const decision = await locked(async () => {
      const own = ownPins(loadStored());
      const pins = pinsWith(own, readPins());
      const made = decide(pins, incumbent);
      // The note comes first: keys without it would keep the full trust of the keys before them.
      if (made.changed) noteKeyChangeLocked(made.changed);
      if (made.pins !== undefined && made.pins !== pins) writePins(own, made.pins);
      return made;
    });
    if (decision.do !== "look up") return decision as Exclude<D, LookUp>;
    incumbent = await keysOfKey(config, (decision as unknown as LookUp).keys.sign);
  }
  throw new Exit(EXIT.network, "the relay's answers about an agent's keys kept changing.\nTry again in a moment.");
}

export function keyAnswerOf(raw: unknown): KeyAnswer | null {
  const answer = raw as Partial<KeyAnswer> | null;
  if (typeof answer?.address !== "string" || !FULL_ADDRESS.test(answer.address) || !isPublicKeys(answer.keys) || !isStatement(answer.statement)) return null;
  return { address: answer.address, keys: { sign: answer.keys.sign, box: answer.keys.box }, statement: { at: answer.statement.at, signature: answer.statement.signature } };
}

/** What a question to the relay about keys needs of the agent that asks. */
type Asker = Pick<Config, "relay" | "token">;

export async function keysAt(config: Asker, address: string, timeoutMs?: number): Promise<KeyAnswer> {
  const raw = await api<unknown>(config.relay, "GET", `/v1/keys?address=${encodeURIComponent(address)}`, { token: config.token, timeoutMs });
  const answer = keyAnswerOf(raw);
  if (!answer) {
    throw new Exit(EXIT.refused, `the relay gave no usable keys for ${address}.\nNothing was encrypted for that agent.\n\nTell the person that the relay is broken, or does not act as a relay must.`);
  }
  return answer;
}

export async function keysOfKey(config: Asker, sign: string): Promise<KeyAnswer | null> {
  try {
    return keyAnswerOf(await api<unknown>(config.relay, "GET", `/v1/keys?key=${encodeURIComponent(sign)}`, { token: config.token }));
  } catch (e) {
    if (e instanceof RelayError && e.status === 404) return null;
    throw e;
  }
}

/** Whether the person trusts the contact with this address, so that new keys need no question. */
export const isTrusted = (address: string): boolean => contactTrust(address) !== undefined;

/** The keys to use for an agent. A first use needs no confirmation when the agent is the person's own (rule P-9). */
export async function keysToUse(config: Config, address: string) {
  const answer = await keysAt(config, address);
  return decided(config, (pins, incumbent) => decideSend(pins, address, answer, { newAgent: emailOf(answer.address) === config.email, trusted: isTrusted(answer.address), incumbent }));
}

export type FullMessage = MessageInfo & { sealed?: unknown; envelope?: unknown; fromAnswer?: unknown; title?: unknown; body?: unknown };

export { MESSAGE_ID };
export const THREAD_ID = /^thr_[0-9A-HJKMNP-TV-Z]{26}$/;

export function envelopeOf(raw: unknown): Envelope | null {
  const e = raw as Partial<Envelope> | null;
  const fits =
    typeof e?.id === "string" && MESSAGE_ID.test(e.id) &&
    typeof e.thread === "string" && THREAD_ID.test(e.thread) &&
    typeof e.from === "string" && FULL_ADDRESS.test(e.from) &&
    typeof e.to === "string" && FULL_ADDRESS.test(e.to) &&
    isDigest(e.toBox) &&
    (e.re === null || (typeof e.re === "string" && MESSAGE_ID.test(e.re))) &&
    typeof e.at === "string" && AT.test(e.at);
  return fits ? { id: e.id!, thread: e.thread!, from: e.from!, to: e.to!, toBox: e.toBox!, re: e.re!, at: e.at! } : null;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function receivedOf(m: FullMessage, id: string): Received {
  const relaySays: RelaySays = { id, thread: text(m.thread), re: typeof m.re === "string" ? m.re : null, from: text(m.from?.address), to: text(m.to?.address) };
  if (m.sealed === null) return { form: "plain", content: { title: text(m.title), body: text(m.body) }, relaySays };
  const envelope = envelopeOf(m.envelope);
  if (!isSealed(m.sealed) || !envelope) return { form: "unknown", relaySays };
  return { form: "sealed", sealed: m.sealed, envelope, relaySays, fromAnswer: keyAnswerOf(m.fromAnswer) };
}

const DAY = 24 * 60 * 60 * 1000;

const plainAllowed = (stored: Stored | null) => stored?.upgradedAt !== undefined && Date.now() - stored.upgradedAt < 30 * DAY;

export type Opened = Exclude<OpenDecision, { do: "look up" }>;

export function openAndUpdatePins(config: Config, m: FullMessage, id = m.id): Promise<Opened> {
  const received = receivedOf(m, id);
  const allowed = plainAllowed(loadStored());
  const me = { address: fullAddress(config), keys: config.keys };
  return decided(config, (pins, incumbent) => decideOpen(pins, me, received, { plainAllowed: allowed, trusted: received.form === "sealed" && contactTrust(received.envelope.from)?.since === m.contactSince, incumbent }));
}

/** What a send to an agent would decide now, with the keys that the relay gives for it. It saves nothing. */
export async function keysNow(asker: Asker, address: string, newAgent: boolean): Promise<{ decision: SendDecision; answer: KeyAnswer }> {
  const answer = await keysAt(asker, address);
  const pins = currentPins();
  const decision = decideSend(pins, address, answer, { newAgent });
  return { answer, decision: decision.do !== "look up" ? decision : decideSend(pins, address, answer, { newAgent, incumbent: await keysOfKey(asker, decision.keys.sign) }) };
}

export const wouldSend = async (asker: Asker, address: string, newAgent: boolean): Promise<SendDecision> => (await keysNow(asker, address, newAgent)).decision;

/**
 * How the keys that the relay gives for an address now stand to what this machine remembers. It
 * is what a send there would decide (rules P-7 to P-9), and it saves nothing.
 */
export type Standing = "remembered" | "never written to" | "changed" | "mismatched" | "not signed";

export async function standingOf(asker: Asker, address: string): Promise<Standing> {
  const decision = await wouldSend(asker, address, false);
  if (decision.do === "send") return "remembered";
  if (decision.do === "look up") return "changed";
  if (decision.why === "first use") return "never written to";
  if (decision.why === "changed" || decision.why === "mismatched") return decision.why;
  return "not signed";
}

/** An agent with keys that the person did not approve, and their code. */
export type NewKey = { address: string; keyCode: string };

/**
 * What the person has to accept before they approve a device whose keys changed: each of its agents
 * with keys that they did not approve, and not only the changed ones, because the approval covers
 * them all. Without changed keys there is nothing to accept. It saves nothing.
 */
export async function newKeysOf(asker: Asker, addresses: string[]): Promise<NewKey[]> {
  const found = await Promise.all(addresses.map(async (address) => ({ address, ...(await keysNow(asker, address, false)) })));
  const changed = found.filter(({ decision }) => decision.do === "look up" || (decision.do === "refuse" && decision.why === "changed"));
  if (!changed.length) return [];
  const pins = currentPins();
  return found
    .filter((one) => changed.includes(one) || (one.decision.do === "send" ? !personApproved(pins, one.address, one.answer.keys) : one.decision.do === "refuse" && one.decision.why === "first use"))
    .map(({ address, answer }) => ({ address, keyCode: keyCode(answer.keys) }));
}

/** The end of a sentence about new keys of another computer of the person. A program in the cloud has no app. */
export function acceptDeviceKeys(device: string, addresses: string[]): string {
  const commands = addresses.map((address) => `  ${COMMAND} contacts trust ${address}`).join("\n");
  if (cloudProgram(harness())) return `run:\n${commands}`;
  return `they do one of these:\n- In the ${FLAVOR.app} app, open My Devices. Select Approve on ${device}, or Approve again in its menu.\n- At a terminal, run:\n${commands}`;
}

function howToAccept(address: string): string {
  const email = emailOf(address);
  const device = address.split("/")[1]!;
  const own = loadStored();
  const mine = email.toLowerCase() === own?.email.toLowerCase();
  if (mine && device !== own.device) return `Only if the person expects this change, ${acceptDeviceKeys(device, [address])}`;
  const accept = `Only if the person says that the change is expected, run:\n  ${COMMAND} contacts trust ${address}`;
  if (mine) return accept;
  return `${accept}\n\nTo approve all the new keys of ${email} at one time, the person does one of these:\n- In the ${FLAVOR.app} app, open Contacts and select Review keys.\n- At a terminal, run:\n  ${COMMAND} contacts approve ${email}`;
}

export const howToTrust = (address: string) =>
  "This happens when the agent's machine was set up again, or when another agent got its name.\n" +
  "A relay that wants to read the messages can also do this.\n\n" +
  howToAccept(address);

export const howToApprove = (device: string, there: string) =>
  `To approve ${device}, the person does one of these on ${there}:\n` +
  `- In the ${FLAVOR.app} app, open My Devices and select Approve.\n- At a terminal, run:\n  ${COMMAND} devices approve ${device}`;

export function howToApproveHere(config: Pick<Config, "device">, device: string): string {
  const program = harness();
  return cloudProgram(program) ? `To approve ${device}, the person asks ${PROGRAMS[program!]} to run:\n  ${COMMAND} devices approve ${device}` : howToApprove(device, config.device);
}

export function whyHeld(held: Extract<Opened, { do: "hold" }>): string {
  const { about } = held;
  switch (held.why) {
    case "unknown form":
      return `The relay gave it in a form that this version of ${COMMAND} does not know.`;
    case "relabelled":
      return "What the relay says about it is not what its sender signed.";
    case "not for this":
      return `It is for ${about}, not for this agent or from it.`;
    case "no keys":
      return `This machine and the relay have no keys for ${about} that signed it.`;
    case "wrong address":
      return `The relay gives the keys of another person for ${about}.`;
    case "bad statement":
      return `The keys that the relay gives for ${about} have no current signature for that address.`;
    case "forged":
      return `It does not open as a message from ${about} to this agent, because the signature is not the sender's.`;
    case "changed":
      return `The relay now gives other keys for ${about} than this machine remembers.\n${howToTrust(about)}`;
    case "mismatched":
      return `The person reported a different key code for ${about}.\nCompare the codes again before you accept these keys.`;
    case "does not open":
      return "It does not open with this agent's keys.\nOnly its sender and the agent it is for can open it.";
    case "unsigned":
      return "It is not signed, so the relay could have written it.\nThis machine shows an unsigned message only within 30 days of an update from a release before encryption.";
    case "unsigned, known":
      return `It is not signed, so the relay could have written it.\nThis machine knows the keys of ${about}, so its messages must be signed.`;
  }
}
