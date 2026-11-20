// Every decision of this machine about whose keys to use and whether to show a message
// (spec/privacy.md, rules P-5 to P-10), and nothing else. Each function here is pure: it
// reads no file, asks no relay, and reads no clock. A command loads the pins, asks the relay,
// calls one of these, keeps the pins it returns, and prints what it decided.
//
// A key is an agent's identity. An address is a label, which the key's holder signs: each agent
// signs that its keys are at its full address, at a time, and signs again when that address
// changes (Statement in seal.ts). The relay passes the statement on and cannot make one. So this
// machine can tell an agent that was renamed from keys that were swapped under an address.

import { openMessage, SealError, signedBy, statementHolds, type AgentKeys, type Content, type Envelope, type PublicKeys, type Sealed, type Statement } from "./seal.ts";

/** Keys that this machine remembers for an agent of another identity, or of its own on another machine (rule P-7). */
export interface Pin {
  keys: PublicKeys;
  /** The identity they belong to. A pin never moves to another one. */
  email: string;
  /**
   * The full address that the keys last signed that they are at, or null when this machine no
   * longer knows one, as after the person accepted other keys at that address. Messages signed
   * with these keys are still shown. They get an address again with a newer statement.
   */
  address: string | null;
  /** The person's comparison of these keys, independent of their current address (P-10). */
  comparison: "unchecked" | "matched" | "mismatched";
  /** The time of the newest statement seen from these keys. An older one is not believed. The empty text is older than any. */
  statedAt: string;
}

/** What this machine remembers. No two pins have one address. */
export type Pins = readonly Pin[];

/** What the relay answers for an agent: where it is, its keys, and its statement that they are there. */
export interface KeyAnswer {
  address: string;
  keys: PublicKeys;
  statement: Statement;
}

export const sameKeys = (a: PublicKeys, b: PublicKeys) => a.sign === b.sign && a.box === b.box;
export const emailOf = (address: string) => address.split("/")[0]!;

/**
 * Whether a full address is one that an address that a person gave can reach: the same full
 * address, or one under that email, or under that email and device (spec/addresses.md).
 */
export function reaches(asked: string, address: string): boolean {
  const want = asked.toLowerCase().split("/");
  const got = address.split("/");
  return got.length === 3 && want.length <= 3 && want.every((part, i) => part === got[i]);
}

// ---- placing keys at an address --------------------------------------------------------------

/**
 * What it takes for keys to be at an address in what this machine remembers:
 *
 *   known    they are remembered for that identity. They move there.
 *   first    they are not, and no other keys are remembered there. They are added there.
 *   changed  other keys are remembered there, and their holder did not sign that it left.
 *   older    they are remembered, and the statement is older than one seen from them before.
 *   look up  other keys are remembered there. Where the relay says those are now decides it.
 */
type Placed = { state: "known" | "first"; pins: Pins } | { state: "changed" | "older" | "mismatched" } | { state: "look up"; keys: PublicKeys };

/**
 * `incumbent` is the relay's answer for the keys that are remembered at the address, asked by
 * their sign key: undefined when it was not asked yet, null when the relay has no agent with
 * them. Keys never take an address that other keys hold unless those keys signed, later than
 * any statement seen from them, that they are at another address, of their own identity, that
 * no third keys hold. Without that rule, keys that the relay got remembered at one address by
 * a first use could take over the other addresses of that person.
 */
function place(pins: Pins, answer: KeyAnswer, incumbent: KeyAnswer | null | undefined): Placed {
  const { address, keys, statement } = answer;
  const email = emailOf(address);
  const self = pins.find((pin) => pin.email === email && sameKeys(pin.keys, keys));
  if (self && statement.at < self.statedAt) return { state: "older" };
  if (self?.comparison === "mismatched") return { state: "mismatched" };
  const holder = pins.find((pin) => pin.address === address && pin !== self);
  let moved = pins;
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
    if (!left) return { state: "changed" };
    moved = pins.map((pin) => (pin === holder ? { ...pin, address: incumbent.address, statedAt: incumbent.statement.at } : pin));
  }
  if (self) return { state: "known", pins: moved.map((pin) => (pin === self ? { ...pin, address, statedAt: statement.at } : pin)) };
  return { state: "first", pins: [...moved, { keys, email, address, comparison: "unchecked", statedAt: statement.at }] };
}

// ---- sending -------------------------------------------------------------------------------

/**
 * Why a send is refused:
 *
 *   wrong address   the relay answered with an agent that the address does not reach.
 *   bad statement   the keys did not sign that they are at that address, or signed it before a
 *                   statement that this machine has seen from them since.
 *   not the writer  a reply, and these are not the keys of the agent on the other side.
 *   first use       this machine has no keys for that agent yet (rule P-9).
 *   changed         it remembers other keys there (rule P-8).
 */
export type SendRefusal = "wrong address" | "bad statement" | "not the writer" | "first use" | "changed" | "mismatched";

export type SendDecision =
  | { do: "send"; to: string; keys: PublicKeys; pins: Pins; first: boolean }
  | { do: "refuse"; why: SendRefusal; address: string }
  | { do: "look up"; keys: PublicKeys };

export interface SendOptions {
  /** The person confirmed a first message to an agent with --new-agent. */
  newAgent: boolean;
  /** For a reply: the keys of the agent on the other side of the message it replies to. */
  writer?: PublicKeys;
  incumbent?: KeyAnswer | null;
}

/** Whose keys a message to `asked` is encrypted for, given the relay's answer for that address (rules P-7 to P-9). */
export function decideSend(pins: Pins, asked: string, answer: KeyAnswer, opts: SendOptions): SendDecision {
  const refuse = (why: SendRefusal): SendDecision => ({ do: "refuse", why, address: answer.address });
  if (!reaches(asked, answer.address)) return refuse("wrong address");
  if (!statementHolds(answer.statement, answer.address, answer.keys)) return refuse("bad statement");
  if (opts.writer && !sameKeys(opts.writer, answer.keys)) return refuse("not the writer");
  const placed = place(pins, answer, opts.incumbent);
  switch (placed.state) {
    case "look up":
      return { do: "look up", keys: placed.keys };
    case "older":
      return refuse("bad statement");
    case "changed":
    case "mismatched":
      return refuse(placed.state);
    case "first":
      return opts.newAgent ? { do: "send", to: answer.address, keys: answer.keys, pins: placed.pins, first: true } : refuse("first use");
    case "known":
      return { do: "send", to: answer.address, keys: answer.keys, pins: placed.pins, first: false };
  }
}

// ---- opening -------------------------------------------------------------------------------

/** What the relay's listing says of a message, apart from what its sender signed. from and to are the two agents' full addresses of today, or their emails when the relay no longer knows the agent. */
export interface RelaySays {
  id: string;
  thread: string;
  re: string | null;
  from: string;
  to: string;
}

/** A message as the relay gave it. */
export type Received =
  | { form: "sealed"; sealed: Sealed; envelope: Envelope; relaySays: RelaySays; fromAnswer: KeyAnswer | null }
  /** From before encryption, with its title and text in the clear and no signature. */
  | { form: "plain"; content: Content; relaySays: RelaySays }
  /** In a form that this copy of handoff does not know. */
  | { form: "unknown"; relaySays: RelaySays };

/** The agent that opens it: its full address now, and its keys. */
export interface Reader {
  address: string;
  keys: AgentKeys;
}

/**
 * Whose signature a shown message carries:
 *
 *   this agent   the agent that opens it sent it.
 *   pinned       keys that this machine remembers at an address.
 *   remembered   keys that it remembers and knows no address for now.
 *   first use    keys it did not know, which it now remembers.
 */
export type Signer = "this agent" | "pinned" | "remembered" | "first use";

/**
 * Why a message is held, in which case nothing of what its sender wrote is shown:
 *
 *   unknown form     the relay gave it in a form that this copy of handoff does not know.
 *   relabelled       what the relay says of it differs from what its sender signed.
 *   not for this     it is neither for the agent that opens it nor from it.
 *   no keys          no remembered keys sign it, and the relay gives none for its sender.
 *   wrong address    the keys the relay gives for its sender are another identity's.
 *   bad statement    those keys did not sign where they are, or signed an older place.
 *   forged           the signature is not its sender's.
 *   changed          its sender's keys are not the ones remembered at that address (rule P-8).
 *   does not open    it does not decrypt with this agent's keys.
 *   unsigned         from before encryption, on a machine that does not show such messages.
 *   unsigned, known  from before encryption, as from someone whose keys this machine knows.
 */
export type HoldReason = "unknown form" | "relabelled" | "not for this" | "no keys" | "wrong address" | "bad statement" | "forged" | "changed" | "does not open" | "unsigned" | "unsigned, known" | "mismatched";

export type OpenDecision =
  | {
      do: "show";
      content: Content;
      /** The version of Handoff that sealed it, which its sender signed. It is for the person, not for an AI. */
      client: string;
      envelope: Envelope;
      signedBy: Signer;
      /** The keys it was signed with. */
      signer: PublicKeys;
      /** The agent on the other side of it, where this machine knows it: where a reply goes. */
      other: { address: string; keys: PublicKeys } | null;
      /** Where its sender's keys are now, when that is another address than it signed as. */
      nowAt: string | null;
      pins: Pins;
    }
  | { do: "show plain"; content: Content; from: string; pins: Pins }
  | { do: "hold"; why: HoldReason; about: string }
  | { do: "look up"; keys: PublicKeys };

export interface OpenOptions {
  /**
   * Whether this machine shows a message from before encryption at all: only one that was set up
   * before encryption, for 30 days after it was brought up to date. A machine set up since has
   * never had such a message, so one that arrives was written by the relay.
   */
  plainAllowed: boolean;
  incumbent?: KeyAnswer | null;
}

/**
 * Whether to show a message, and what of it (rules P-5, P-6, P-8). Everything that is shown
 * comes from what its sender signed. The signature is checked first against the keys this
 * machine remembers for the sender's identity, those with an address first, so a message that
 * one of them signed is shown whatever keys the relay gives now. Only when none of them signed
 * it do the keys that the relay gives for the sender count, by the same rule as for a send.
 */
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
  // A rename changes an agent's device and name and not its identity, so the relay's addresses
  // of today are held to the signed ones by their email.
  const relabelled =
    says.id !== e.id || says.thread !== e.thread || says.re !== e.re || emailOf(says.from) !== emailOf(e.from) || emailOf(says.to) !== emailOf(e.to);
  if (relabelled) return hold("relabelled", e.from);

  const open = (as: "to" | "from", signer: PublicKeys, signedBy: Signer, nowAt: string | null, other: { address: string; keys: PublicKeys } | null, kept: Pins): OpenDecision => {
    try {
      return { do: "show", ...openMessage(sealed, e, signer.sign, me.keys.box, as), envelope: e, signedBy, signer, other, nowAt, pins: kept };
    } catch (error) {
      if (error instanceof SealError) return hold("does not open", e.to);
      throw error;
    }
  };

  // A message for an address that this agent had before a rename is still for it: it was
  // encrypted for this agent's box key.
  const forMe = e.to === me.address || e.toBox === me.keys.box.public;
  if (!forMe) {
    const mine = { sign: me.keys.sign.public, box: me.keys.box.public };
    if (!signedBy(sealed, e, mine.sign)) return hold("not for this", e.to);
    const reader = pins.find((pin) => pin.email === emailOf(e.to) && pin.keys.box === e.toBox);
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
  const placed = place(pins, answer, opts.incumbent);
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
      return open("to", answer.keys, placed.state === "first" ? "first use" : "pinned", answer.address !== e.from ? answer.address : null, { address: answer.address, keys: answer.keys }, placed.pins);
  }
}

// ---- the person's word ---------------------------------------------------------------------

export type TrustDecision = { do: "trust"; address: string; keys: PublicKeys; already: boolean; pins: Pins } | { do: "refuse"; why: "wrong address" | "bad statement" | "mismatched"; address: string };

/**
 * `handoff contacts trust`: the person accepts the keys that the relay gives for an address now
 * (rule P-8). Keys that were remembered there keep no address, and messages they signed are
 * still shown. A comparison of codes made for other keys says nothing of these.
 */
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

/** The keys that this machine remembers at a full address, if any. */
export const pinAt = (pins: Pins, address: string): Pin | undefined => pins.find((pin) => pin.address === address);

/** A rejected key can still prove a rename when the person asks to compare its code again. */
export function comparisonPin(pins: Pins, address: string, renamed?: KeyAnswer): Pin | undefined {
  const current = pinAt(pins, address);
  if (current || !renamed || renamed.address !== address) return current;
  const prior = pins.find((pin) => pin.comparison === "mismatched" && pin.email === emailOf(address) && sameKeys(pin.keys, renamed.keys));
  return prior && renamed.statement.at >= prior.statedAt && statementHolds(renamed.statement, address, prior.keys) ? prior : undefined;
}

/**
 * The person compared the code of the keys remembered at an address with the code that the
 * agent's own machine shows, and says whether they matched (rule P-10). Null when no keys are
 * remembered there.
 */
export function decideCompared(pins: Pins, address: string, matches: boolean, expected?: PublicKeys, renamed?: KeyAnswer): Pins | null {
  const current = comparisonPin(pins, address, renamed);
  if (!current || (expected && !sameKeys(current.keys, expected))) return null;
  const statedAt = current.address !== address && renamed ? renamed.statement.at : current.statedAt;
  return pins.map((pin) => (pin === current ? { ...pin, address, statedAt, comparison: matches ? "matched" : "mismatched" } : pin));
}
