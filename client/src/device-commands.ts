import { cloudDevice } from "../../relay/src/cloud.ts";
import { keepAgentWake } from "./agent-wake.ts";
import { AGENT_WAKE, ask, CLAUDE_CHECK, DEVICE_COMMAND, NEEDS_APPROVAL, notApprovedThere, otherDevices, refuseNewKeys, responder, unusable, usable, type Peer, type Target } from "./device-signals.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";
import { decided, howToApproveHere, keysToUse } from "./keys.ts";
import { actingAgent, AGENT_NAME, cloudProgram, Exit, EXIT, flag, fullAddress, harness, identities, loadStored, markedBy, NOT_SET_UP, only, out, plural, PROGRAMS, readyAsMachine, settle, whoAmI, type Args, type Config } from "./lib.ts";
import { keyCode } from "./seal.ts";
import { checkClaude, remoteSessions } from "./start-session.ts";
import { projectSignal } from "./projects.ts";
import { decideApproved } from "./trust.ts";
import { requestUpdate } from "./update.ts";

const commands = {
  version: {
    run: async () => "ok",
    answers: { ok: "" },
  },
  update: {
    run: () => requestUpdate("requested"),
    answers: {
      started: "The update check started.\nCheck the version again in a minute.",
      running: "An update check is in progress.",
      recent: "The last update check started less than a minute ago.",
      disabled: "Automatic updates are off on that computer.",
      failed: "The update check could not start.",
    },
  },
};
type Command = keyof typeof commands;
const known = (name: string): name is Command => Object.hasOwn(commands, name);

function noReply(device: string): Exit {
  const cloud = cloudDevice(device);
  return new Exit(EXIT.network, cloud
    ? `No reply from ${device}.\n${PROGRAMS[cloud]} runs in the cloud and has no watcher, so it does not answer device commands.\n\nTo update Modelhum there, ask ${PROGRAMS[cloud]} in its chat.`
    : `No reply from ${device}.\nCheck that its watcher is running, and has the latest version of Modelhum.`);
}

export function deviceSignalResponder(agent: string, token: string, asksApproval: (device: string) => void) {
  return responder(agent, token, async (config, { protocol, body, peer, approved }) => {
    if (protocol === AGENT_WAKE) return keepAgentWake(peer, body);
    const command = protocol === DEVICE_COMMAND && known(body) ? commands[body] : undefined;
    if (!command && !remoteSessions().on) return;
    if (!approved) {
      asksApproval(peer.address.split("/")[1]!);
      return NEEDS_APPROVAL;
    }
    if (command) return command.run();
    return protocol === CLAUDE_CHECK ? checkClaude(config, true, body === "default" ? null : body) : projectSignal(config, peer, body);
  });
}

/** Approves every agent of one of the person's other devices, or none. A click approves the keys that the relay gives then, so this is for the person. */
export async function approveDevice(args: Args): Promise<void> {
  only(args, ["json"]);
  const device = args.positional[1];
  if (!device || !AGENT_NAME.test(device) || args.positional.length !== 2) throw new Exit(EXIT.usage, `usage: ${COMMAND} devices approve <device> [--json]`);
  const config = await readyAsMachine();
  const program = harness();
  // A program in the cloud has no app and no terminal, so there the person approves through its chat.
  const inCloud = cloudProgram(program) && Object.values(loadStored()!.agents).some((agent) => agent.for === program);
  if ((program || markedBy()) && !inCloud) throw new Exit(EXIT.refused, `Only the person can approve a device on this computer.\n\n${howToApproveHere(config, device)}`);
  const me = await whoAmI(config);
  if (device === me.device) throw new Exit(EXIT.refused, `${device} is this computer.\nChoose another computer.`);
  const agents = me.agents.filter((a) => a.device === device && !a.old && a.address === fullAddress({ ...a, email: config.email }));
  if (!agents.length) {
    const others = [...new Set(me.agents.map((a) => a.device))].filter((d) => d !== me.device);
    throw new Exit(EXIT.refused, `This account has no device named ${device} with a current version of Modelhum.\n${others.length ? `The other devices are:\n${others.map((d) => `- ${d}`).join("\n")}` : "This computer is the only device."}`);
  }
  const taken: Peer[] = [];
  for (const { address } of agents) {
    const decision = await keysToUse(config, address);
    taken.push(usable(device, decision.do === "send" ? { address: decision.to, keys: decision.keys } : unusable(address, decision.why)));
  }
  const { do: outcome } = await decided(config, (pins) => {
    const approved = decideApproved(pins, taken);
    return approved ? { do: "approved", pins: approved } : { do: "changed" };
  });
  if (outcome !== "approved") throw new Exit(EXIT.refused, `${device} is not approved.\nIts keys changed during the approval.\nRun the command again.`);
  const codes = taken.map(({ address, keys }) => ({ address, keyCode: keyCode(keys) }));
  if (flag(args, "json") === "true") return out(JSON.stringify({ device, approved: true, agents: codes }));
  out(`Approved ${device}.`);
  out(`${plural(codes.length, "agent")} of that computer can now start AI sessions and run device commands on this computer.\n`);
  out(`To check the keys, run this for each agent on ${device}, and compare the codes:\n  ${COMMAND} status --key`);
  for (const { address, keyCode } of codes) out(`- ${address}: ${keyCode}`);
}

class NotApproved extends Error {}

async function invoke(config: Config, peer: Peer, command: Command, deadline: number, stop?: AbortSignal) {
  const target: Target = { peer };
  await ask(config, [target], DEVICE_COMMAND, command, deadline, stop);
  const answer = target.reply;
  if (answer?.body === NEEDS_APPROVAL) throw new NotApproved();
  const answers: Record<string, string> = commands[command].answers;
  if (!answer || !Object.hasOwn(answers, answer.body)) return;
  return { config, version: answer.client, status: answer.body, message: answers[answer.body]! };
}

// Approval is per agent. Probe for an approved return address before sending a change once.
async function findSender(senders: Config[], peer: Peer, deadline: number) {
  const stop = new AbortController();
  try {
    return await Promise.any(senders.map(async (config) => {
      const result = await invoke(config, peer, "version", deadline, stop.signal);
      if (!result) throw new Error("No reply");
      return result;
    }));
  } catch (e) {
    const refused = (e as AggregateError).errors.find((error) => error instanceof NotApproved);
    if (refused) throw refused;
    return undefined;
  } finally {
    stop.abort();
  }
}

export async function deviceCommand(args: Args): Promise<void> {
  only(args, ["wait", "json"]);
  const [, device, name] = args.positional;
  const wait = Number(flag(args, "wait") ?? "5");
  if (!device || !AGENT_NAME.test(device) || !name || !known(name) || args.positional.length !== 3 || !Number.isInteger(wait) || wait < 1 || wait > 10) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} devices command <device> <version|update> [--wait <1-10>] [--json]`);
  }
  if (markedBy() || harness()) throw new Exit(EXIT.refused, `Run device commands in the ${FLAVOR.app} app or in a terminal.`);
  const machine = await settle();
  if (!machine) throw new Exit(EXIT.refused, NOT_SET_UP);
  if (device === machine.device) throw new Exit(EXIT.refused, "Choose another computer.");
  const chosen = actingAgent(machine);
  const senders = identities(machine).filter((config) => !chosen || config.agent === chosen);
  const first = senders[0];
  if (!first) throw new Exit(EXIT.refused, NOT_SET_UP);
  const me = await whoAmI(first);
  const deadline = Date.now() + wait * 1000;
  const peer = usable(device, (await otherDevices(first, me.agents.filter((agent) => agent.device === device), deadline)).get(device));
  let sender = first;
  let result: Awaited<ReturnType<typeof invoke>>;
  try {
    if (senders.length > 1) {
      const route = await findSender(senders, peer, deadline);
      if (!route) {
        await refuseNewKeys(first, device, peer);
        throw noReply(device);
      }
      sender = route.config;
      if (name === "version") result = route;
    }
    result ??= await invoke(sender, peer, name, deadline);
  } catch (e) {
    if (e instanceof NotApproved) throw new Exit(EXIT.refused, `${notApprovedThere(first, device)}\n\nThen run this command again.`);
    throw e;
  }
  if (!result) {
    await refuseNewKeys(first, device, peer);
    throw noReply(device);
  }
  const { status, version, message } = result;
  if (flag(args, "json") === "true") return out(JSON.stringify({ device, command: name, status, version }));
  out([`${device} reported Modelhum ${version}.`, message].filter(Boolean).join("\n"));
}
