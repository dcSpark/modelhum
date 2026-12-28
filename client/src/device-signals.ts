import { COMMAND } from "./flavor.ts";
import { openSocket } from "./inbox.ts";
import { currentPins, envelopeOf, howToApprove, howToTrust, keysToUse, standingOf, wouldSend } from "./keys.ts";
import { AGENT_NAME, api, Exit, EXIT, fullAddress, identity, loadStored, VERSION, withRelayDeadline, type AgentView, type Config } from "./lib.ts";
import { atOf, isSealed, keyHash, newId, openMessage, sealMessage, signedBy, type Envelope, type PublicKeys, type Sealed } from "./seal.ts";
import { emailOf, sameKeys, type SendRefusal } from "./trust.ts";

// Keep the Claude availability check compatible with 0.54.0.
export const CLAUDE_CHECK = { request: `${COMMAND} check Claude`, reply: `${COMMAND} Claude status`, purpose: "message" } as const;
export const DEVICE_COMMAND = { request: `${COMMAND} device command`, reply: `${COMMAND} command result`, purpose: "device-command" } as const;
/** A watcher from before this protocol gives no answer to it, and asks its person nothing. */
export const AGENT_WAKE = { request: `${COMMAND} agent wake`, reply: `${COMMAND} agent wake kept`, purpose: "agent-wake" } as const;
/** The devices of the person that a device approved, for the others that it approved. A watcher from before this protocol gives no answer. */
export const APPROVALS = { request: `${COMMAND} approvals`, reply: `${COMMAND} approvals list`, purpose: "approvals" } as const;
const PROTOCOLS = [DEVICE_COMMAND, AGENT_WAKE, APPROVALS, CLAUDE_CHECK] as const;
type Protocol = (typeof PROTOCOLS)[number];
const FRESH_MS = 30_000;
const MOST_SEEN = 32;
/** The answer to an own device that this computer has not approved. A client before 0.65 takes it as no answer. */
export const NEEDS_APPROVAL = "needs approval";

export interface Peer {
  address: string;
  keys: PublicKeys;
}

function send(config: Config, peer: Peer, envelope: Envelope, protocol: Protocol, body: string, timeoutMs: number) {
  const title = envelope.re ? protocol.reply : protocol.request;
  const sealed = sealMessage({ title, body: body.padEnd(32) }, envelope, config.keys, peer.keys.box, VERSION, protocol.purpose);
  return api(config.relay, "POST", "/v1/inbox/signal", { token: config.token, body: { envelope, sealed }, timeoutMs });
}

interface Arrived {
  envelope: Envelope;
  sealed: Sealed;
}

function arrived(config: Config, frame: unknown): Arrived | undefined {
  const signal = frame as { envelope?: unknown; sealed?: unknown } | null;
  const envelope = envelopeOf(signal?.envelope);
  if (!envelope || !isSealed(signal?.sealed) || envelope.to !== fullAddress(config) || envelope.toBox !== keyHash(config.keys.box.public)) return;
  if (emailOf(envelope.from) !== config.email || envelope.from.split("/")[1] === config.device) return;
  const age = Math.abs(Date.now() - Date.parse(envelope.at));
  if (!Number.isFinite(age) || age > FRESH_MS) return;
  return { envelope, sealed: signal.sealed };
}

function open(config: Config, { envelope, sealed }: Arrived, keys: PublicKeys) {
  const protocol = PROTOCOLS.find(({ purpose }) => signedBy(sealed, envelope, keys.sign, purpose));
  if (!protocol) return;
  const { content, client } = openMessage(sealed, envelope, keys.sign, config.keys.box, "to", protocol.purpose);
  if (content.title !== (envelope.re ? protocol.reply : protocol.request) || !content.body || content.attachments) return;
  return { protocol, client, body: content.body.trimEnd(), peer: { address: envelope.from, keys } };
}

export interface Asked {
  protocol: Protocol;
  body: string;
  peer: Peer;
  /** The person approved this device here, or compared its keys. Nothing may run for a device without it. */
  approved: boolean;
}

function fromApproved(config: Config, signal: Arrived): Asked | undefined {
  const pins = currentPins().filter((p) => p.email === config.email && p.comparison === "matched" && p.address?.split("/")[1] !== config.device);
  // A rename changes the signed address, but not the verified keys.
  pins.sort((a, b) => Number(b.address === signal.envelope.from) - Number(a.address === signal.envelope.from));
  for (const pin of pins) {
    const opened = open(config, signal, pin.keys);
    if (opened) return { ...opened, approved: true };
  }
}

async function fromUnapproved(config: Config, signal: Arrived): Promise<Asked | undefined> {
  const decision = await withRelayDeadline(5000, () => wouldSend(config, signal.envelope.from, true));
  const opened = decision.do === "send" ? open(config, signal, decision.keys) : undefined;
  return opened && { ...opened, approved: false };
}

/** Whether this is the first sight of a fresh signal. The relay can repeat signals, and invent senders, so each list has a limit. */
function firstSight(seen: Map<string, number>, { id, at }: Envelope): boolean {
  const now = Date.now();
  for (const [known, expires] of seen) if (expires < now) seen.delete(known);
  if (seen.has(id) || seen.size >= MOST_SEEN) return false;
  seen.set(id, Date.parse(at) + FRESH_MS);
  return true;
}

function envelopeTo(config: Config, peer: Peer, request?: Envelope): Envelope {
  return {
    id: newId("msg"), thread: request?.thread ?? newId("thr"), re: request?.id ?? null,
    from: fullAddress(config), to: peer.address, toBox: keyHash(peer.keys.box), at: atOf(Date.now()),
  };
}

export function responder(agent: string, token: string, handle: (config: Config, asked: Asked) => Promise<string | undefined>) {
  const seen = new Map<string, number>();
  const unapproved = new Map<string, number>();
  async function answer(frame: unknown) {
    const stored = loadStored();
    if (!stored?.machine || !stored.device || stored.agents[agent]?.token !== token) return;
    const config = identity({ ...stored, machine: stored.machine, device: stored.device }, agent);
    const signal = arrived(config, frame);
    if (!signal || signal.envelope.re !== null) return;
    const known = fromApproved(config, signal);
    if (!firstSight(known ? seen : unapproved, signal.envelope)) return;
    const asked = known ?? await fromUnapproved(config, signal);
    const status = asked && await handle(config, asked);
    if (!asked || !status) return;
    await send(config, asked.peer, envelopeTo(config, asked.peer, signal.envelope), asked.protocol, status, 2000);
  }
  return (frame: unknown) => void answer(frame).catch(() => {});
}

/** Sends a signal without waiting for an answer, which this computer cannot hear when its network has no WebSocket. */
export const tell = (config: Config, peer: Peer, protocol: Protocol, payload: string, timeoutMs: number) => send(config, peer, envelopeTo(config, peer), protocol, payload, timeoutMs);

export interface Unusable {
  address: string;
  why: "changed" | "mismatched" | "unavailable";
}

export const unusable = (address: string, why: SendRefusal): Unusable => ({ address, why: why === "changed" || why === "mismatched" ? why : "unavailable" });

/** For each other device, the agent to ask. The keys can be at first use, because they serve only what this computer asks. */
export async function otherDevices(config: Config, agents: AgentView[], deadline: number): Promise<Map<string, Peer | Unusable>> {
  const { email, device: here } = config;
  const own = agents.filter((a) => !a.old && a.device !== here && AGENT_NAME.test(a.device) && a.address === fullAddress({ ...a, email }));
  const devices = Map.groupBy(own, (a) => a.device);
  const remembered = (there: AgentView[]): Peer | undefined => {
    const pins = currentPins().filter((p) => p.comparison !== "mismatched" && there.some((a) => a.address === p.address));
    const rank = (p: typeof pins[number]) => (p.comparison === "matched" ? 0 : 2) + (p.address!.endsWith("/claude") ? 0 : 1);
    const best = pins.sort((a, b) => rank(a) - rank(b))[0];
    return best && { address: best.address!, keys: best.keys };
  };
  return new Map(await Promise.all([...devices].map(async ([device, there]): Promise<[string, Peer | Unusable]> => {
    const known = remembered(there);
    if (known) return [device, known];
    const refused = await Promise.all(there.map(async ({ address }): Promise<Unusable> => {
      try {
        const decision = await withRelayDeadline(Math.max(1, deadline - Date.now()), () => keysToUse(config, address));
        if (decision.do === "refuse") return unusable(address, decision.why);
      } catch {}
      return { address, why: "unavailable" };
    }));
    return [device, remembered(there) ?? refused.find((r) => r.why !== "unavailable") ?? refused[0]!];
  })));
}

export const hasOtherKeys = (address: string) => `The relay now gives other keys for ${address} than this computer remembers.\n${howToTrust(address)}`;

/** Nothing goes to an agent with other keys than this computer remembers. */
export class ChangedKeys extends Exit {
  constructor(address: string) {
    super(EXIT.refused, hasOtherKeys(address));
  }
}

export function usable(device: string, found: Peer | Unusable | undefined): Peer {
  if (!found) throw new Exit(EXIT.refused, `This account has no device named ${device}.`);
  if ("keys" in found) return found;
  if (found.why === "changed") throw new ChangedKeys(found.address);
  if (found.why === "mismatched") throw new Exit(EXIT.refused, `The person reported a different key code for ${found.address}.\n\nTo compare the codes again, run:\n  ${COMMAND} contacts verify ${found.address}`);
  throw new Exit(EXIT.network, `Could not get valid keys for ${device}.\nTry again in a moment.`);
}

/** A device that was set up again cannot open what is for its old keys, and gives no answer to it. */
export async function hasNewKeys(config: Config, { address }: Peer): Promise<boolean> {
  return (await withRelayDeadline(5000, () => standingOf(config, address)).catch(() => null)) === "changed";
}

/** Refuses with the reason when a device gave no answer because it has new keys. */
export async function refuseNewKeys(config: Config, device: string, peer: Peer): Promise<void> {
  if (await hasNewKeys(config, peer)) usable(device, unusable(peer.address, "changed"));
}

export const notApprovedThere = (config: Config, device: string) => `${device} has not approved this computer, ${config.device}.\n\n${howToApprove(config.device, device)}`;

export interface Reply {
  client: string;
  body: string;
}

export interface Target {
  peer: Peer;
  sent?: boolean;
  reply?: Reply;
}

export async function ask(config: Config, peers: Target[], protocol: Protocol, payload: string, deadline: number, stop?: AbortSignal, heard?: (target: Target) => void) {
  if (!peers.length || stop?.aborted || Date.now() >= deadline) return;
  const targets = new Map<string, { target: Target; request: Envelope }>();
  for (const target of peers) {
    const request = envelopeTo(config, target.peer);
    targets.set(request.id, { target, request });
  }
  const socket = openSocket(config.relay, config.token, (frame) => {
    if (Date.now() >= deadline) return;
    const signal = arrived(config, frame);
    if (!signal?.envelope.re) return;
    const { envelope } = signal;
    const pending = targets.get(envelope.re!);
    if (!pending || envelope.thread !== pending.request.thread) return;
    const { target } = pending;
    const { address, keys } = target.peer;
    if (envelope.from !== address || currentPins().some((p) => p.comparison === "mismatched" && sameKeys(p.keys, keys))) return;
    const opened = open(config, signal, keys);
    if (opened?.protocol !== protocol) return;
    target.reply = { client: opened.client, body: opened.body };
    targets.delete(envelope.re!);
    heard?.(target);
  });
  stop?.addEventListener("abort", socket.close, { once: true });
  try {
    await socket.waitFor(() => !!socket.latest || !!socket.ended, deadline);
    if (!socket.latest || socket.ended || Date.now() >= deadline) return;
    await Promise.all([...targets.values()].map(async ({ target, request }) => {
      try {
        await send(config, target.peer, request, protocol, payload, Math.max(1, deadline - Date.now()));
        target.sent = true;
      } catch {
        targets.delete(request.id);
      }
    }));
    await socket.waitFor(() => !targets.size || !!socket.ended, deadline);
  } finally {
    stop?.removeEventListener("abort", socket.close);
    socket.close();
  }
}
