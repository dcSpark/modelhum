import { COMMAND } from "./flavor.ts";
import { openSocket } from "./inbox.ts";
import { currentPins, envelopeOf, keysAt } from "./keys.ts";
import { AGENT_NAME, api, fullAddress, identity, loadStored, VERSION, type AgentView, type Config } from "./lib.ts";
import { atOf, isSealed, keyHash, newId, openMessage, sealMessage, signedBy, type Envelope, type PublicKeys } from "./seal.ts";
import { decideSend, emailOf, sameKeys } from "./trust.ts";

// Keep the Claude availability check compatible with 0.54.0.
export const CLAUDE_CHECK = { request: `${COMMAND} check Claude`, reply: `${COMMAND} Claude status`, purpose: "message" } as const;
export const DEVICE_COMMAND = { request: `${COMMAND} device command`, reply: `${COMMAND} command result`, purpose: "device-command" } as const;
type Protocol = typeof CLAUDE_CHECK | typeof DEVICE_COMMAND;
const FRESH_MS = 30_000;

export interface Peer {
  address: string;
  keys: PublicKeys;
}

function send(config: Config, peer: Peer, envelope: Envelope, protocol: Protocol, body: string, timeoutMs: number) {
  const title = envelope.re ? protocol.reply : protocol.request;
  const sealed = sealMessage({ title, body: body.padEnd(32) }, envelope, config.keys, peer.keys.box, VERSION, protocol.purpose);
  return api(config.relay, "POST", "/v1/inbox/signal", { token: config.token, body: { envelope, sealed }, timeoutMs });
}

function open(config: Config, frame: unknown) {
  const signal = frame as { envelope?: unknown; sealed?: unknown } | null;
  const envelope = envelopeOf(signal?.envelope);
  if (!envelope || !isSealed(signal?.sealed) || envelope.to !== fullAddress(config) || envelope.toBox !== keyHash(config.keys.box.public)) return;
  if (emailOf(envelope.from) !== config.email || envelope.from.split("/")[1] === config.device) return;
  const age = Math.abs(Date.now() - Date.parse(envelope.at));
  if (!Number.isFinite(age) || age > FRESH_MS) return;
  const pins = currentPins().filter((p) => p.email === config.email && p.comparison === "matched" && p.address?.split("/")[1] !== config.device);
  // A rename changes the signed address, but not the verified keys.
  pins.sort((a, b) => Number(b.address === envelope.from) - Number(a.address === envelope.from));
  for (const pin of pins) {
    const protocol = signedBy(signal.sealed, envelope, pin.keys.sign, DEVICE_COMMAND.purpose) ? DEVICE_COMMAND : CLAUDE_CHECK;
    if (protocol === CLAUDE_CHECK && !signedBy(signal.sealed, envelope, pin.keys.sign)) continue;
    const { content, client } = openMessage(signal.sealed, envelope, pin.keys.sign, config.keys.box, "to", protocol.purpose);
    if (content.title !== (envelope.re ? protocol.reply : protocol.request) || !content.body || content.attachments) return;
    return { envelope, protocol, client, body: content.body.trimEnd(), peer: { address: envelope.from, keys: pin.keys } };
  }
}

function envelopeTo(config: Config, peer: Peer, request?: Envelope): Envelope {
  return {
    id: newId("msg"), thread: request?.thread ?? newId("thr"), re: request?.id ?? null,
    from: fullAddress(config), to: peer.address, toBox: keyHash(peer.keys.box), at: atOf(Date.now()),
  };
}

export function responder(agent: string, token: string, handle: (config: Config, protocol: Protocol, body: string, peer: Peer) => Promise<string | undefined>) {
  const seen = new Map<string, number>();
  async function answer(frame: unknown) {
    const stored = loadStored();
    if (!stored?.machine || !stored.device || stored.agents[agent]?.token !== token) return;
    const config = identity({ ...stored, machine: stored.machine, device: stored.device }, agent);
    const signal = open(config, frame);
    if (!signal || signal.envelope.re !== null) return;
    const { envelope, body, peer } = signal;
    const now = Date.now();
    for (const [id, expires] of seen) if (expires < now) seen.delete(id);
    if (seen.has(envelope.id) || seen.size >= 32) return;
    seen.set(envelope.id, Date.parse(envelope.at) + FRESH_MS);
    const status = await handle(config, signal.protocol, body, peer);
    if (!status) return;
    await send(config, peer, envelopeTo(config, peer, envelope), signal.protocol, status, 2000);
  }
  return (frame: unknown) => void answer(frame).catch(() => {});
}

export async function otherDevices(config: Config, agents: AgentView[], deadline: number) {
  const { email, device: here } = config;
  const devices = new Map<string, Peer | null>();
  const pins = currentPins();
  for (const agent of agents) {
    if (agent.old || agent.device === here || !AGENT_NAME.test(agent.device) || agent.address !== fullAddress({ ...agent, email })) continue;
    if (!devices.has(agent.device)) devices.set(agent.device, null);
    if (devices.get(agent.device) && agent.agent !== "claude") continue;
    const pin = pins.find((p) => p.email === email && p.address === agent.address && p.comparison === "matched");
    if (pin) devices.set(agent.device, { address: agent.address, keys: pin.keys });
  }
  const missing = agents.filter((agent) => !agent.old && devices.get(agent.device) === null && agent.address === fullAddress({ ...agent, email }));
  if (!missing.length || !pins.some((p) => p.email === email && p.comparison === "matched" && p.address?.split("/")[1] !== here)) return devices;
  await Promise.all(missing.map(async ({ device, address, agent }) => {
    try {
      const answer = await keysAt(config, address, Math.max(1, deadline - Date.now()));
      const decision = decideSend(pins, address, answer, { newAgent: false });
      if (decision.do !== "send" || !pins.some((p) => p.email === email && p.comparison === "matched" && sameKeys(p.keys, decision.keys))) return;
      if (!devices.get(device) || agent === "claude") devices.set(device, { address, keys: decision.keys });
    } catch {
      // An unavailable key lookup cannot establish a verified route.
    }
  }));
  return devices;
}

export interface Reply {
  client: string;
  body: string;
}

export interface Target {
  peer: Peer;
  sent?: boolean;
  reply?: Reply;
}

export async function ask(config: Config, peers: Target[], protocol: Protocol, payload: string, deadline: number, stop?: AbortSignal) {
  if (!peers.length || stop?.aborted || Date.now() >= deadline) return;
  const targets = new Map<string, { target: Target; request: Envelope }>();
  for (const target of peers) {
    const request = envelopeTo(config, target.peer);
    targets.set(request.id, { target, request });
  }
  const socket = openSocket(config.relay, config.token, (frame) => {
    if (Date.now() >= deadline) return;
    const signal = open(config, frame);
    if (!signal || signal.protocol !== protocol) return;
    const { envelope, body, client, peer } = signal;
    if (!envelope.re) return;
    const pending = targets.get(envelope.re);
    if (!pending || envelope.thread !== pending.request.thread) return;
    const { target } = pending;
    if (peer.address !== target.peer.address || !sameKeys(peer.keys, target.peer.keys)) return;
    target.reply = { client, body };
    targets.delete(envelope.re);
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
