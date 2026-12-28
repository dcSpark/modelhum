import { keyCode, keyHash, openMessage, SealError, signedBy, statementHolds, type AgentKeys, type Content, type Envelope, type KeyHash, type PublicKeys, type Sealed, type Statement } from "./seal.ts";

export interface Pin {
  keys: PublicKeys;
  email: string;
  address: string | null;
  comparison: "unchecked" | "matched" | "mismatched";
  statedAt: string;
  /** The person approved or compared these keys, here or on a device that vouches for them. An AI can also do either, and that counts on this computer only (rule A-23). */
  byPerson?: true;
}

export type Pins = readonly Pin[];

export interface KeyAnswer {
  address: string;
  keys: PublicKeys;
  statement: Statement;
}

export const sameKeys = (a: PublicKeys, b: PublicKeys) => a.sign === b.sign && a.box === b.box;
export const emailOf = (address: string) => address.split("/")[0]!;

export function reaches(asked: string, address: string): boolean {
  const want = asked.toLowerCase().split("/");
  const got = address.split("/");
  return got.length === 3 && want.length <= 3 && want.every((part, i) => part === got[i]);
}

/** New keys at an address, which took the place of other keys there because the person trusts the contact. */
export interface KeyChange {
  address: string;
  keys: PublicKeys;
  was: PublicKeys;
}

type Placed = { state: "known" | "first"; pins: Pins; changed?: KeyChange } | { state: "changed" | "older" | "mismatched" } | { state: "look up"; keys: PublicKeys };

function place(pins: Pins, answer: KeyAnswer, incumbent: KeyAnswer | null | undefined, trusted = false): Placed {
  const { address, keys, statement } = answer;
  const email = emailOf(address);
  const self = pins.find((pin) => pin.email === email && sameKeys(pin.keys, keys));
  if (self && statement.at < self.statedAt) return { state: "older" };
  if (self?.comparison === "mismatched") return { state: "mismatched" };
  const holder = pins.find((pin) => pin.address === address && pin !== self);
  let moved = pins;
  let changed: KeyChange | undefined;
  if (holder) {
    if (incumbent === undefined) return { state: "look up", keys: holder.keys };
    const left =
      incumbent !== null &&
      sameKeys(incumbent.keys, holder.keys) &&
      emailOf(incumbent.address) === holder.email &&
      incumbent.address !== address &&
      statementHolds(incumbent.statement, incumbent.address, holder.keys) &&
      incumbent.statement.at >= holder.statedAt &&
      !pins.some((pin) => pin.address === incumbent.address && pin !== holder && pin !== self);
    if (left) moved = pins.map((pin) => (pin === holder ? { ...pin, address: incumbent.address, statedAt: incumbent.statement.at } : pin));
    else if (trusted) {
      changed = { address, keys, was: holder.keys };
      moved = pins.map((pin) => (pin === holder ? { ...pin, address: null } : pin));
    } else return { state: "changed" };
  }
  if (self) return { state: "known", pins: moved.map((pin) => (pin === self ? { ...pin, address, statedAt: statement.at } : pin)), changed };
  return { state: "first", pins: [...moved, { keys, email, address, comparison: "unchecked", statedAt: statement.at }], changed };
}

const changeOf = ({ changed }: { changed?: KeyChange }) => (changed ? { changed } : {});

export type SendRefusal = "wrong address" | "bad statement" | "not the writer" | "first use" | "changed" | "mismatched";

export type SendDecision =
  | { do: "send"; to: string; keys: PublicKeys; pins: Pins; first: boolean; changed?: KeyChange }
  | { do: "refuse"; why: SendRefusal; address: string }
  | { do: "look up"; keys: PublicKeys };

export interface SendOptions {
  newAgent: boolean;
  writer?: PublicKeys;
  incumbent?: KeyAnswer | null;
  /** The person trusts the contact, so a new agent or new keys need no question. */
  trusted?: boolean;
}

/** Whether these are the keys that the agent at this address has here, or had before others took their place. */
const wasAt = (pins: Pins, address: string, keys: PublicKeys) => pins.some((pin) => pin.email === emailOf(address) && sameKeys(pin.keys, keys) && (pin.address === address || pin.address === null));

/** Whether an agent now has these keys here in place of the ones it had before, because the person or their trust in the contact accepted them. */
export function tookOver(pins: Pins, address: string, keys: PublicKeys, before: PublicKeys): boolean {
  const pin = pinAt(pins, address);
  return pin !== undefined && sameKeys(pin.keys, keys) && wasAt(pins, address, before);
}

export function decideSend(pins: Pins, asked: string, answer: KeyAnswer, opts: SendOptions): SendDecision {
  const refuse = (why: SendRefusal): SendDecision => ({ do: "refuse", why, address: answer.address });
  if (!reaches(asked, answer.address)) return refuse("wrong address");
  if (!statementHolds(answer.statement, answer.address, answer.keys)) return refuse("bad statement");
  if (opts.writer && !sameKeys(opts.writer, answer.keys) && !(opts.trusted && wasAt(pins, answer.address, opts.writer))) return refuse("not the writer");
  const placed = place(pins, answer, opts.incumbent, opts.trusted);
  switch (placed.state) {
    case "look up":
      return { do: "look up", keys: placed.keys };
    case "older":
      return refuse("bad statement");
    case "changed":
    case "mismatched":
      return refuse(placed.state);
    case "first":
      return opts.newAgent || opts.trusted ? { do: "send", to: answer.address, keys: answer.keys, pins: placed.pins, first: true, ...changeOf(placed) } : refuse("first use");
    case "known":
      return { do: "send", to: answer.address, keys: answer.keys, pins: placed.pins, first: false, ...changeOf(placed) };
  }
}

export interface RelaySays {
  id: string;
  thread: string;
  re: string | null;
  from: string;
  to: string;
}

export type Received =
  | { form: "sealed"; sealed: Sealed; envelope: Envelope; relaySays: RelaySays; fromAnswer: KeyAnswer | null }
  | { form: "plain"; content: Content; relaySays: RelaySays }
  | { form: "unknown"; relaySays: RelaySays };

export interface Reader {
  address: string;
  keys: AgentKeys;
}

export type Signer = "this agent" | "pinned" | "remembered" | "first use";

export type HoldReason = "unknown form" | "relabelled" | "not for this" | "no keys" | "wrong address" | "bad statement" | "forged" | "changed" | "does not open" | "unsigned" | "unsigned, known" | "mismatched";

export type OpenDecision =
  | {
      do: "show";
      content: Content;
      /** The version of Modelhum that sealed it, which its sender signed. It is for the person, not for an AI. */
      client: string;
      envelope: Envelope;
      signedBy: Signer;
      signer: PublicKeys;
      other: { address: string; keys: PublicKeys } | null;
      nowAt: string | null;
      pins: Pins;
      changed?: KeyChange;
    }
  | { do: "show plain"; content: Content; from: string; pins: Pins }
  | { do: "hold"; why: HoldReason; about: string }
  | { do: "look up"; keys: PublicKeys };

export interface OpenOptions {
  plainAllowed: boolean;
  incumbent?: KeyAnswer | null;
  /** As for SendOptions. */
  trusted?: boolean;
}

export function decideOpen(pins: Pins, me: Reader, m: Received, opts: OpenOptions): OpenDecision {
  const hold = (why: HoldReason, about: string): OpenDecision => ({ do: "hold", why, about });
  if (m.form === "unknown") return hold("unknown form", m.relaySays.from);
  if (m.form === "plain") {
    const email = emailOf(m.relaySays.from);
    if (!opts.plainAllowed) return hold("unsigned", m.relaySays.from);
    if (pins.some((pin) => pin.email === email)) return hold("unsigned, known", m.relaySays.from);
    return { do: "show plain", content: m.content, from: m.relaySays.from, pins };
  }

  const { sealed, envelope: e, relaySays: says } = m;
  const relabelled =
    says.id !== e.id || says.thread !== e.thread || says.re !== e.re || emailOf(says.from) !== emailOf(e.from) || emailOf(says.to) !== emailOf(e.to);
  if (relabelled) return hold("relabelled", e.from);

  const open = (as: "to" | "from", signer: PublicKeys, signedBy: Signer, nowAt: string | null, other: { address: string; keys: PublicKeys } | null, kept: Pins, changed?: KeyChange): OpenDecision => {
    try {
      return { do: "show", ...openMessage(sealed, e, signer.sign, me.keys.box, as), envelope: e, signedBy, signer, other, nowAt, pins: kept, ...changeOf({ changed }) };
    } catch (error) {
      if (error instanceof SealError) return hold("does not open", e.to);
      throw error;
    }
  };

  const forMe = e.to === me.address || e.toBox === keyHash(me.keys.box.public);
  if (!forMe) {
    const mine = { sign: me.keys.sign.public, box: me.keys.box.public };
    if (!signedBy(sealed, e, mine.sign)) return hold("not for this", e.to);
    const reader = pins.find((pin) => pin.email === emailOf(e.to) && keyHash(pin.keys.box) === e.toBox);
    return open("from", mine, "this agent", null, reader ? { address: reader.address ?? e.to, keys: reader.keys } : null, pins);
  }

  const email = emailOf(e.from);
  const remembered = [...pins.filter((pin) => pin.email === email && pin.address !== null), ...pins.filter((pin) => pin.email === email && pin.address === null)];
  const pin = remembered.find((candidate) => signedBy(sealed, e, candidate.keys.sign));
  if (pin) {
    const at = pin.address ?? e.from;
    if (pin.comparison === "mismatched") return hold("mismatched", at);
    return open("to", pin.keys, pin.address === null ? "remembered" : "pinned", pin.address !== null && pin.address !== e.from ? pin.address : null, { address: at, keys: pin.keys }, pins);
  }

  const answer = m.fromAnswer;
  if (!answer) return hold("no keys", e.from);
  if (emailOf(answer.address) !== email) return hold("wrong address", e.from);
  if (!statementHolds(answer.statement, answer.address, answer.keys)) return hold("bad statement", answer.address);
  if (!signedBy(sealed, e, answer.keys.sign)) return hold("forged", e.from);
  const placed = place(pins, answer, opts.incumbent, opts.trusted);
  switch (placed.state) {
    case "look up":
      return { do: "look up", keys: placed.keys };
    case "older":
      return hold("bad statement", answer.address);
    case "changed":
    case "mismatched":
      return hold(placed.state, answer.address);
    case "first":
    case "known":
      return open("to", answer.keys, placed.state === "first" ? "first use" : "pinned", answer.address !== e.from ? answer.address : null, { address: answer.address, keys: answer.keys }, placed.pins, placed.changed);
  }
}

export type TrustDecision = { do: "trust"; address: string; keys: PublicKeys; already: boolean; pins: Pins } | { do: "refuse"; why: "wrong address" | "bad statement" | "mismatched"; address: string };

export function decideTrust(pins: Pins, asked: string, answer: KeyAnswer): TrustDecision {
  const { address, keys, statement } = answer;
  if (!reaches(asked, address)) return { do: "refuse", why: "wrong address", address };
  if (!statementHolds(statement, address, keys)) return { do: "refuse", why: "bad statement", address };
  const email = emailOf(address);
  const self = pins.find((pin) => pin.email === email && sameKeys(pin.keys, keys));
  if (self && statement.at < self.statedAt) return { do: "refuse", why: "bad statement", address };
  if (self?.comparison === "mismatched") return { do: "refuse", why: "mismatched", address };
  const others = pins.filter((pin) => pin !== self).map((pin) => (pin.address === address ? { ...pin, address: null } : pin));
  const trusted: Pin = self ? { ...self, address, statedAt: statement.at } : { keys, email, address, comparison: "unchecked", statedAt: statement.at };
  return { do: "trust", address, keys, already: self?.address === address, pins: [...others, trusted] };
}

/** Whether these are keys of one of the person's own agents that they approved or compared here. The agents of this computer are among them. */
export const isApproved = (pins: Pins, email: string, keys: PublicKeys) => pins.some((pin) => pin.email === email && pin.comparison === "matched" && sameKeys(pin.keys, keys));

/** Whether the person themselves approved these keys at this address, here. */
export const personApproved = (pins: Pins, address: string, keys: PublicKeys): boolean =>
  pins.some((pin) => pin.address === address && pin.comparison === "matched" && pin.byPerson === true && sameKeys(pin.keys, keys));

/** The trust that a channel end follows. "account" is the default: full trust while each agent on the channel is the person's own and approved here. */
export type TrustChoice = "full" | "account" | "normal" | FullTrustWith;

/** Full trust with the person's own agents and with these contacts, which the person named by email. */
export interface FullTrustWith {
  contacts: string[];
}

export type AskedTrust = "full" | "normal" | FullTrustWith;

/** What the person decided about one contact, for all of their agents. */
export interface ContactTrust {
  /** "trusted": new keys and new agents need no question. "full": channels with the contact also have full trust by default. */
  level: "trusted" | "full";
  /** Since when the relay lists the contact. A contact that was removed and added again, on any computer, has another time, and this trust does not cover it. */
  since: number;
  /** The codes of the keys that the person confirmed for full trust. */
  covered: readonly string[];
  /** Keys that this computer took over with no question, each with the code of the keys before it. `seen` when the person put the notice away. */
  changed: readonly { address: string; keyCode: string; was: string; at: number; seen: boolean }[];
}

/** By email, in lower case. */
export type ContactTrusts = ReadonlyMap<string, ContactTrust>;

const names = (choice: TrustChoice, email: string) => typeof choice === "object" && choice.contacts.some((contact) => contact.toLowerCase() === email);

/** Whether this choice can give full trust to an agent at this address. */
export function trustCovers(choice: TrustChoice, address: string, ownEmail: string, contacts: ContactTrusts): boolean {
  const email = emailOf(address).toLowerCase();
  return ownEmail !== "" && choice !== "normal" && (email === ownEmail.toLowerCase() || names(choice, email) || contacts.get(email)?.level === "full");
}

/** Whether full trust with a contact's agent waits until the person confirms its keys. An agent that a relay invents has such keys too. */
function waitsForKeys(choice: TrustChoice, { address, keys }: { address: string; keys?: PublicKeys }, contacts: ContactTrusts): boolean {
  const email = emailOf(address).toLowerCase();
  const trust = contacts.get(email);
  if (!trust) return false;
  const code = keys && keyCode(keys);
  if (code !== undefined && trust.covered.includes(code)) return false;
  return !names(choice, email) || trust.changed.some((one) => one.keyCode === code);
}

export interface TrustNow {
  full: boolean;
  /** The person's own devices whose approval here would give full trust. */
  unapproved: string[];
  /** The contacts with keys that the person has to confirm before full trust goes on. */
  newKeys?: string[];
}

/** The trust that a channel with these agents has here now. An agent whose keys are not known yet counts by the keys at its address. */
export function trustWith(choice: TrustChoice, email: string, agents: { address: string; keys?: PublicKeys }[], pins: Pins, contacts: ContactTrusts): TrustNow {
  if (!agents.length || !agents.every((a) => trustCovers(choice, a.address, email, contacts))) return { full: false, unapproved: [] };
  const known = agents.map(({ address, keys = pinAt(pins, address)?.keys }) => ({ address, keys, own: emailOf(address).toLowerCase() === email.toLowerCase() }));
  const waiting = choice === "account" ? known.filter(({ keys, own }) => own && (!keys || !isApproved(pins, email, keys))) : [];
  const newKeys = [...new Set(known.filter((agent) => !agent.own && waitsForKeys(choice, agent, contacts)).map(({ address }) => emailOf(address).toLowerCase()))];
  return { full: !waiting.length && !newKeys.length, unapproved: [...new Set(waiting.map((a) => a.address.split("/")[1]!))], ...(newKeys.length ? { newKeys } : {}) };
}

export const pinAt = (pins: Pins, address: string): Pin | undefined => pins.find((pin) => pin.address === address);

/** A rejected key can still prove a rename when the person asks to compare its code again. */
export function comparisonPin(pins: Pins, address: string, renamed?: KeyAnswer): Pin | undefined {
  const current = pinAt(pins, address);
  if (current || !renamed || renamed.address !== address) return current;
  const prior = pins.find((pin) => pin.comparison === "mismatched" && pin.email === emailOf(address) && sameKeys(pin.keys, renamed.keys));
  return prior && renamed.statement.at >= prior.statedAt && statementHolds(renamed.statement, address, prior.keys) ? prior : undefined;
}

const matched = (pin: Pin, byPerson: boolean): Pin => ({ ...pin, comparison: "matched", ...(byPerson ? { byPerson } : {}) });

function mismatched({ byPerson: _, ...pin }: Pin): Pin {
  return { ...pin, comparison: "mismatched" };
}

/** The person's one click for a device of their own: every agent of it is trusted, or none is. The keys were first used, not compared. */
export function decideApproved(pins: Pins, agents: { address: string; keys: PublicKeys }[], byPerson: boolean): Pins | null {
  const approved = agents.map(({ address, keys }) => pins.find((pin) => pin.address === address && sameKeys(pin.keys, keys) && pin.comparison !== "mismatched"));
  if (!approved.length || approved.includes(undefined)) return null;
  return pins.map((pin) => (approved.includes(pin) ? matched(pin, byPerson) : pin));
}

/** An agent that a device of the person approved, with the hashes of its keys. */
export interface Vouched {
  address: string;
  sign: KeyHash;
  box: KeyHash;
}

/** The agents among these that the person approved, as this computer tells the person's approved devices. The caller leaves this computer's own agents out. */
export const vouchedBy = (pins: Pins, email: string): Vouched[] =>
  pins.flatMap((pin) => (pin.email === email && pin.address !== null && pin.comparison === "matched" && pin.byPerson ? [{ address: pin.address, sign: keyHash(pin.keys.sign), box: keyHash(pin.keys.box) }] : []));

/** One approval counts on each approved device. It never covers other keys than those approved, or keys that the person said differ. The caller checks who vouches. */
export function decideVouched(pins: Pins, email: string, vouched: readonly Vouched[]): Pins {
  const covers = (pin: Pin) =>
    pin.email === email && pin.comparison === "unchecked" && vouched.some((v) => v.address === pin.address && v.sign === keyHash(pin.keys.sign) && v.box === keyHash(pin.keys.box));
  return pins.some(covers) ? pins.map((pin) => (covers(pin) ? matched(pin, true) : pin)) : pins;
}

/** Without trust in the contact, keys that nobody confirmed are forgotten, also when later keys took their place. An address that they had goes back to the keys from before them. Messages with them are held again. */
export function decideUntrusted(pins: Pins, trust: ContactTrust): Pins {
  return trust.changed.filter(({ keyCode: code }) => !trust.covered.includes(code)).reduceRight<Pins>((left, { address, keyCode: code, was }) => {
    const taken = left.find((pin) => pin.email === emailOf(address) && keyCode(pin.keys) === code && pin.comparison === "unchecked");
    if (!taken) return left;
    const kept = left.filter((pin) => pin !== taken);
    if (taken.address === null || pinAt(kept, address)) return kept;
    return kept.map((pin) => (pin.address === null && pin.email === taken.email && keyCode(pin.keys) === was ? { ...pin, address } : pin));
  }, pins);
}

export function decideCompared(pins: Pins, address: string, matches: boolean, expected?: PublicKeys, renamed?: KeyAnswer, byPerson = false): Pins | null {
  const current = comparisonPin(pins, address, renamed);
  if (!current || (expected && !sameKeys(current.keys, expected))) return null;
  const statedAt = current.address !== address && renamed ? renamed.statement.at : current.statedAt;
  return pins.map((pin) => (pin === current ? { ...(matches ? matched(pin, byPerson) : mismatched(pin)), address, statedAt } : pin));
}
