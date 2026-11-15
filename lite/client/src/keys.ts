// Whose keys this machine uses (lite/spec/privacy.md, rules P-6 to P-9). The relay is where an
// agent learns another agent's keys, so a relay could give out keys of its own. This machine
// therefore remembers the first keys it gets for an agent, and from then on uses only those.
//
// keys.json in the state folder holds what is remembered, by full address. It holds public keys
// only. The keys of this machine's own agents are in config.json.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { api, FULL_ADDRESS, fullAddress, home, loadStored, writeAtomic, type Config, type MessageInfo } from "./lib.ts";
import { isPublicKeys, isSealed, openMessage, publicKeysOf, SealError, type Envelope, type PublicKeys, type Sealed } from "./seal.ts";

/** The keys this machine remembers for other agents, each under the agent's full address (rule P-7). */
export type Remembered = Record<string, PublicKeys>;

const rememberedFile = () => join(home(), "keys.json");

function loadRemembered(): Remembered {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(rememberedFile(), "utf8"));
  } catch {
    return {};
  }
  const remembered: Remembered = {};
  for (const [address, keys] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
    if (isPublicKeys(keys)) remembered[address] = { sign: keys.sign, box: keys.box };
  }
  return remembered;
}

/** The keys this machine holds for an agent: its own if the agent is on this machine, else the ones it remembers. */
export function rememberedFor(address: string): PublicKeys | undefined {
  const stored = loadStored();
  const { device, agents = {} } = stored ?? {};
  for (const [agent, entry] of Object.entries(agents)) {
    if (device && entry.keys && fullAddress({ email: stored!.email, device, agent }) === address) return publicKeysOf(entry.keys);
  }
  return loadRemembered()[address];
}

export function remember(address: string, keys: PublicKeys): void {
  writeAtomic(rememberedFile(), `${JSON.stringify({ ...loadRemembered(), [address]: { sign: keys.sign, box: keys.box } }, null, 2)}\n`);
}

/**
 * Whether keys that the relay gives for an agent may be used. It is the `send` action of
 * lite/spec/keys.qnt:
 *
 *   known    the machine remembers these keys. Use them.
 *   first    it remembers none for that agent. The caller remembers these, and uses them.
 *   changed  it remembers others. Nothing is sent to the agent and nothing from it is shown,
 *            until the person accepts the new keys with handoff contacts trust (rule P-8).
 */
export type KeyCheck = "known" | "first" | "changed";

export function checkKeys(remembered: PublicKeys | undefined, given: PublicKeys): KeyCheck {
  if (remembered === undefined) return "first";
  return remembered.sign === given.sign && remembered.box === given.box ? "known" : "changed";
}

/** What to do when the keys of an agent changed, said the same way before a send and at a read. */
export const howToTrust = (address: string) =>
  `That happens when the agent's machine was set up again, and it is also what a relay that wants to read the messages would do. Only if the person says the change is expected, accept the new keys with: handoff contacts trust ${address}`;

/** The agent that an address reaches now, with the keys the relay gives for it. */
export const keysAt = (config: Config, address: string) => api<{ address: string; keys: PublicKeys }>(config.relay, "GET", `/v1/keys?address=${encodeURIComponent(address)}`, { token: config.token });

// ---- opening a message ---------------------------------------------------------------------

/** What a message holds, as GET /v1/messages/<id> and GET /v1/sent give it: sealed, or in the clear when it is from before encryption. */
export type Content = { sealed: Sealed; envelope: Envelope; fromKeys: PublicKeys | null } | { sealed: null; title: string; body?: string };

export type FullMessage = MessageInfo & Content;

/**
 * A message after this machine looked at it.
 *
 *   open   it was encrypted, and its sender's signature holds. `from` is the address the
 *          sender signed as, and `first` says that this machine had no keys for it until now.
 *   plain  it is from before encryption, and the relay could read it.
 *   held   it is not shown, and `why` says so in words that hold nothing a sender wrote.
 */
export type Opened =
  | { state: "open"; title: string; body: string; from: string; first: boolean }
  | { state: "plain"; title: string; body: string }
  | { state: "held"; why: string };

// The addresses of an envelope are printed, so they have to be addresses and nothing else.
const isEnvelope = (e: Partial<Envelope> | null | undefined): e is Envelope =>
  typeof e?.from === "string" && FULL_ADDRESS.test(e.from) && typeof e.to === "string" && FULL_ADDRESS.test(e.to) && typeof e.kind === "string" && (e.re === null || typeof e.re === "string");

/**
 * Opens a message as `config`'s agent: as its reader when the message is for that agent, else
 * as its sender. For a reader, the sender's keys are checked first, the same way as before a
 * send, and the signature is checked before anything is given back (rule P-6).
 */
export function open(config: Config, m: FullMessage): Opened {
  if (m.sealed === null) return { state: "plain", title: typeof m.title === "string" ? m.title : "", body: typeof m.body === "string" ? m.body : "" };
  const { sealed, envelope } = m;
  if (!isSealed(sealed) || !isEnvelope(envelope)) return { state: "held", why: "the relay gave it in a form that this copy of handoff does not know" };
  // The kind and the message it replies to are signed. What the relay says of them has to agree.
  if (envelope.kind !== m.kind || envelope.re !== m.re) return { state: "held", why: "the relay describes it differently from what its sender signed" };
  const opened = (signer: string, as: "to" | "from") => {
    try {
      return openMessage(sealed, envelope, signer, config.keys.box, as);
    } catch (e) {
      // A sender can sign anything, so whatever fails to open is the message's fault.
      return e instanceof SealError ? e.message : "it does not hold a title and a text";
    }
  };

  if (!m.toYou) {
    const content = opened(config.keys.sign.public, "from");
    if (typeof content === "string") return { state: "held", why: "it does not open with this agent's keys. Only the agent that sent a message and the agent it is for can open it" };
    return { state: "open", ...content, from: envelope.from, first: false };
  }

  const given = isPublicKeys(m.fromKeys) ? m.fromKeys : null;
  if (!given) return { state: "held", why: `the relay holds no keys for ${envelope.from} any more, so its signature cannot be checked` };
  const check = checkKeys(rememberedFor(envelope.from), given);
  if (check === "changed") return { state: "held", why: `the relay now gives other keys for ${envelope.from} than this machine remembers. ${howToTrust(envelope.from)}` };
  const content = opened(given.sign, "to");
  if (typeof content === "string") return { state: "held", why: `it does not open as a message from ${envelope.from} to this agent: ${content}` };
  if (check === "first") remember(envelope.from, given);
  return { state: "open", ...content, from: envelope.from, first: check === "first" };
}
