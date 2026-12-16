import { COMMAND } from "./flavor.ts";
import { openSocket } from "./inbox.ts";
import { currentPins, envelopeOf } from "./keys.ts";
import { AGENT_NAME, api, Exit, EXIT, flag, fullAddress, identity, loadStored, only, out, ready, VERSION, whoAmI, type Args, type Config } from "./lib.ts";
import { atOf, isSealed, keyHash, newId, openMessage, sealMessage, type Envelope, type PublicKeys } from "./seal.ts";
import { checkClaude, CLAUDE_STATUS, isClaudeMode, remoteSessions, type ClaudeStatus } from "./start-session.ts";
import { emailOf, sameKeys } from "./trust.ts";

const CHECK = `${COMMAND} check Claude`;
const RESULT = `${COMMAND} Claude status`;
const FRESH_MS = 30_000;

interface Peer {
  address: string;
  keys: PublicKeys;
}

function send(config: Config, peer: Peer, envelope: Envelope, title: string, body: string, timeoutMs: number) {
  const sealed = sealMessage({ title, body: body.padEnd(32) }, envelope, config.keys, peer.keys.box, VERSION);
  return api(config.relay, "POST", "/v1/inbox/signal", { token: config.token, body: { envelope, sealed }, timeoutMs });
}

function open(config: Config, frame: unknown) {
  const signal = frame as { envelope?: unknown; sealed?: unknown } | null;
  const envelope = envelopeOf(signal?.envelope);
  if (!envelope || !isSealed(signal?.sealed) || envelope.to !== fullAddress(config) || envelope.toBox !== keyHash(config.keys.box.public)) return;
  if (emailOf(envelope.from) !== config.email || envelope.from.split("/")[1] === config.device) return;
  const age = Math.abs(Date.now() - Date.parse(envelope.at));
  if (!Number.isFinite(age) || age > FRESH_MS) return;
  const pin = currentPins().find((p) => p.address === envelope.from && p.email === config.email && p.comparison === "matched");
  if (!pin) return;
  const { content } = openMessage(signal.sealed, envelope, pin.keys.sign, config.keys.box, "to");
  if (!content.body || content.attachments) return;
  return { envelope, title: content.title, body: content.body.trimEnd(), peer: { address: envelope.from, keys: pin.keys } };
}

function envelopeTo(config: Config, peer: Peer, request?: Envelope): Envelope {
  return {
    id: newId("msg"), thread: request?.thread ?? newId("thr"), re: request?.id ?? null,
    from: fullAddress(config), to: peer.address, toBox: keyHash(peer.keys.box), at: atOf(Date.now()),
  };
}

export function sessionCheckResponder(agent: string, token: string) {
  const seen = new Map<string, number>();
  async function answer(frame: unknown) {
    if (!remoteSessions().on) return;
    const stored = loadStored();
    if (!stored?.machine || !stored.device || stored.agents[agent]?.token !== token) return;
    const config = identity({ ...stored, machine: stored.machine, device: stored.device }, agent);
    const signal = open(config, frame);
    if (!signal || signal.title !== CHECK || signal.envelope.re !== null) return;
    const { envelope, body, peer } = signal;
    const now = Date.now();
    for (const [id, expires] of seen) if (expires <= now) seen.delete(id);
    if (seen.has(envelope.id) || seen.size >= 32) return;
    seen.set(envelope.id, Date.parse(envelope.at) + FRESH_MS);
    const status = await checkClaude(config, true, body === "default" ? null : body);
    await send(config, peer, envelopeTo(config, peer, envelope), RESULT, status, 2000);
  }
  return (frame: unknown) => void answer(frame).catch(() => {});
}

const LABEL = {
  ...CLAUDE_STATUS,
  verify: "Compare keys first",
  noReply: "No reply",
  unknown: "Could not check",
};
type Status = keyof typeof LABEL;
interface Device {
  device: string;
  here: boolean;
  online: true | null;
  status: Status;
}

type Target = { device: Device; peer: Peer; request: Envelope };

async function checkRemote(config: Config, targets: Map<string, Target>, mode: string | null, deadline: number) {
  if (!targets.size) return;
  const socket = openSocket(config.relay, config.token, (frame) => {
    if (Date.now() >= deadline) return;
    const signal = open(config, frame);
    if (!signal || signal.title !== RESULT) return;
    const { envelope, body, peer } = signal;
    if (!envelope.re) return;
    const target = targets.get(envelope.re);
    if (!target || envelope.thread !== target.request.thread || peer.address !== target.peer.address || !sameKeys(peer.keys, target.peer.keys)) return;
    if (!Object.hasOwn(CLAUDE_STATUS, body)) return;
    target.device.online = true;
    target.device.status = body as ClaudeStatus;
    targets.delete(envelope.re);
  });
  try {
    await socket.waitFor(() => !!socket.latest || !!socket.ended, deadline);
    if (!socket.latest || socket.ended || Date.now() >= deadline) return;
    await Promise.all([...targets.values()].map(async ({ device, peer, request }) => {
      try {
        await send(config, peer, request, CHECK, mode ?? "default", Math.max(1, deadline - Date.now()));
        if (targets.has(request.id)) device.status = "noReply";
      } catch {
        targets.delete(request.id);
      }
    }));
    await socket.waitFor(() => !targets.size || !!socket.ended, deadline);
  } finally {
    socket.close();
  }
}

export async function checkSessionDevices(args: Args): Promise<void> {
  only(args, ["check", "program", "mode", "json", "wait"]);
  const wait = Number(flag(args, "wait") ?? "5");
  if (args.positional.length || flag(args, "check") !== "true" || flag(args, "program") !== "claude" || args.flags.get("program")?.length !== 1 || !Number.isInteger(wait) || wait < 1 || wait > 10) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} start-session-on-device --check --program claude [--mode <mode>] [--wait <1-10>] [--json]`);
  }
  const mode = flag(args, "mode") ?? null;
  if (mode !== null && !isClaudeMode(mode)) throw new Exit(EXIT.usage, "Use a Claude Code permission mode with --mode.");
  const config = await ready();
  const me = await whoAmI(config);
  const deadline = Date.now() + wait * 1000;
  const here: Device = { device: me.device, here: true, online: true, status: "unknown" };
  const devices = [here];
  const targets = new Map<string, Target>();
  const pins = currentPins();
  const others = me.agents.filter((a) => !a.old && a.device !== me.device && AGENT_NAME.test(a.device) && a.address === fullAddress({ ...a, email: config.email }));
  for (const name of new Set(others.map((a) => a.device))) {
    const device: Device = { device: name, here: false, online: null, status: "verify" };
    devices.push(device);
    const agents = others.filter((a) => a.device === name).sort((a, b) => Number(b.agent === "claude") - Number(a.agent === "claude"));
    for (const agent of agents) {
      const pin = pins.find((p) => p.email === config.email && p.address === agent.address && p.comparison === "matched");
      if (!pin) continue;
      const peer = { address: agent.address, keys: pin.keys };
      const request = envelopeTo(config, peer);
      targets.set(request.id, { device, peer, request });
      device.status = "unknown";
      break;
    }
  }
  const local = checkClaude(config, false, mode).then((status) => { here.status = status; });
  const checks = Promise.all([local, checkRemote(config, targets, mode, deadline)]);
  await Promise.race([checks, new Promise<void>((done) => setTimeout(done, Math.max(0, deadline - Date.now())).unref())]);
  const rows = devices.map((d) => ({ ...d, label: LABEL[d.status] }));
  if (flag(args, "json") === "true") return out(JSON.stringify({ devices: rows }));
  out("Claude Code availability:");
  for (const row of rows) out(`- ${row.device}${row.here ? " (this computer)" : row.online ? " (online)" : ""}: ${row.label}`);
}
