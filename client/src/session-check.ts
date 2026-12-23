import { COMMAND } from "./flavor.ts";
import { ask, CLAUDE_CHECK, hasNewKeys, NEEDS_APPROVAL, otherDevices, type Target } from "./device-signals.ts";
import { Exit, EXIT, flag, only, out, ready, whoAmI, type Args } from "./lib.ts";
import { checkClaude, CLAUDE_STATUS, isClaudeMode, type ClaudeStatus } from "./start-session.ts";

const LABEL = {
  ...CLAUDE_STATUS,
  approve: "Approve this computer there first",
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
  const targets: (Target & { device: Device })[] = [];
  for (const [name, peer] of await otherDevices(config, me.agents, deadline)) {
    const device: Device = { device: name, here: false, online: null, status: "why" in peer && peer.why !== "unavailable" ? "verify" : "unknown" };
    devices.push(device);
    if ("keys" in peer) targets.push({ device, peer });
  }
  const local = checkClaude(config, false, mode).then((status) => { here.status = status; });
  const checks = Promise.all([local, ask(config, targets, CLAUDE_CHECK, mode ?? "default", deadline)]);
  await Promise.race([checks, new Promise<void>((done) => setTimeout(done, Math.max(0, deadline - Date.now())).unref())]);
  await Promise.all(targets.map(async ({ device, peer, sent, reply }) => {
    if (reply && Object.hasOwn(CLAUDE_STATUS, reply.body)) {
      device.online = true;
      device.status = reply.body as ClaudeStatus;
    } else if (reply?.body === NEEDS_APPROVAL) {
      device.online = true;
      device.status = "approve";
    } else if (await hasNewKeys(config, peer)) device.status = "verify";
    else if (sent) device.status = "noReply";
  }));
  const rows = devices.map((d) => ({ ...d, label: LABEL[d.status] }));
  if (flag(args, "json") === "true") return out(JSON.stringify({ devices: rows }));
  out("Claude Code availability:");
  for (const row of rows) out(`- ${row.device}${row.here ? " (this computer)" : row.online ? " (online)" : ""}: ${row.label}`);
}
