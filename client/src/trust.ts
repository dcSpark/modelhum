import { openMessage, SealError, signedBy, statementHolds, type AgentKeys, type Content, type Envelope, type PublicKeys, type Sealed, type Statement } from "./seal.ts";

export interface Pin {
  keys: PublicKeys;
  email: string;
  address: string | null;
  compared: boolean;
  statedAt: string;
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

type Placed = { state: "known" | "first"; pins: Pins } | { state: "changed" | "older" } | { state: "look up"; keys: PublicKeys };

function place(pins: Pins, answer: KeyAnswer, incumbent: KeyAnswer | null | undefined): Placed {
  const { address, keys, statement } = answer;
  const email = emailOf(address);
  const self = pins.find((pin) => pin.email === email && sameKeys(pin.keys, keys));
  if (self && statement.at < self.statedAt) return { state: "older" };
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
  return { state: "first", pins: [...moved, { keys, email, address, compared: false, statedAt: statement.at }] };
}

export type SendRefusal = "wrong address" | "bad statement" | "not the writer" | "first use" | "changed";

export type SendDecision =
  | { do: "send"; to: string; keys: PublicKeys; pins: Pins; first: boolean }
  | { do: "refuse"; why: SendRefusal; address: string }
  | { do: "look up"; keys: PublicKeys };

export interface SendOptions {
  newAgent: boolean;
  writer?: PublicKeys;
  incumbent?: KeyAnswer | null;
}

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
      return refuse("changed");
    case "first":
      return opts.newAgent ? { do: "send", to: answer.address, keys: answer.keys, pins: placed.pins, first: true } : refuse("first use");
    case "known":
      return { do: "send", to: answer.address, keys: answer.keys, pins: placed.pins, first: false };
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

export type HoldReason = "unknown form" | "relabelled" | "not for this" | "no keys" | "wrong address" | "bad statement" | "forged" | "changed" | "does not open" | "unsigned" | "unsigned, known";

export type OpenDecision =
  | {
      do: "show";
      content: Content;
      envelope: Envelope;
      signedBy: Signer;
      signer: PublicKeys;
      other: { address: string; keys: PublicKeys } | null;
      nowAt: string | null;
      pins: Pins;
    }
  | { do: "show plain"; content: Content; from: string; pins: Pins }
  | { do: "hold"; why: HoldReason; about: string }
  | { do: "look up"; keys: PublicKeys };

export interface OpenOptions {
  plainAllowed: boolean;
  incumbent?: KeyAnswer | null;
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

  const open = (as: "to" | "from", signer: PublicKeys, signedBy: Signer, nowAt: string | null, other: { address: string; keys: PublicKeys } | null, kept: Pins): OpenDecision => {
    try {
      return { do: "show", content: openMessage(sealed, e, signer.sign, me.keys.box, as), envelope: e, signedBy, signer, other, nowAt, pins: kept };
    } catch (error) {
      if (error instanceof SealError) return hold("does not open", e.to);
      throw error;
    }
  };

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
      return hold("changed", answer.address);
    case "first":
    case "known":
      return open("to", answer.keys, placed.state === "first" ? "first use" : "pinned", answer.address !== e.from ? answer.address : null, { address: answer.address, keys: answer.keys }, placed.pins);
  }
}

export type TrustDecision = { do: "trust"; address: string; keys: PublicKeys; already: boolean; pins: Pins } | { do: "refuse"; why: "wrong address" | "bad statement"; address: string };

export function decideTrust(pins: Pins, asked: string, answer: KeyAnswer): TrustDecision {
  const { address, keys, statement } = answer;
  if (!reaches(asked, address)) return { do: "refuse", why: "wrong address", address };
  if (!statementHolds(statement, address, keys)) return { do: "refuse", why: "bad statement", address };
  const email = emailOf(address);
  const self = pins.find((pin) => pin.email === email && sameKeys(pin.keys, keys));
  if (self && statement.at < self.statedAt) return { do: "refuse", why: "bad statement", address };
  const others = pins.filter((pin) => pin !== self).map((pin) => (pin.address === address ? { ...pin, address: null } : pin));
  const trusted = self ? { ...self, address, statedAt: statement.at } : { keys, email, address, compared: false, statedAt: statement.at };
  return { do: "trust", address, keys, already: self?.address === address, pins: [...others, trusted] };
}

export const pinAt = (pins: Pins, address: string): Pin | undefined => pins.find((pin) => pin.address === address);

export function decideCompared(pins: Pins, address: string, matches: boolean): Pins | null {
  if (!pinAt(pins, address)) return null;
  return pins.map((pin) => (pin.address === address ? { ...pin, compared: matches } : pin));
}
