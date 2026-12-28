import { createInterface } from "node:readline/promises";
import { cloudDevice } from "../../relay/src/cloud.ts";
import { keepAgentWake } from "./agent-wake.ts";
import { AGENT_WAKE, APPROVALS, ask, ChangedKeys, CLAUDE_CHECK, DEVICE_COMMAND, hasOtherKeys, NEEDS_APPROVAL, notApprovedThere, otherDevices, refuseNewKeys, responder, unusable, usable, type Peer, type Target } from "./device-signals.ts";
import { atTerminal, unapprovedDevice } from "./channels.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";
import { deviceAnswer, UPDATE_ANSWERS } from "./device-answers.ts";
import { currentPins, decided, howToApproveHere, keysAt, keysToUse, newKeysOf, type NewKey } from "./keys.ts";
import { actingAgent, AGENT_NAME, cloudProgram, Exit, EXIT, flag, fullAddress, givenByPerson, harness, identities, loadStored, logFailure, markedBy, NOT_SET_UP, only, out, plural, PROGRAMS, readyAsMachine, settle, personDecides, whoAmI, type AgentView, type Args, type Config } from "./lib.ts";
import { keyCode } from "./seal.ts";
import { checkClaude, remoteSessions } from "./start-session.ts";
import { projectSignal } from "./projects.ts";
import { learnApprovals, tellApprovals, type ApprovalsWatch, type Shared } from "./shared-approvals.ts";
import { decideApproved, decideTrust, personApproved, type KeyAnswer, type Pins, type SendRefusal } from "./trust.ts";
import { requestUpdate } from "./update.ts";

const commands = {
  version: {
    run: async () => "ok",
    answers: { ok: "" },
  },
  update: {
    run: () => requestUpdate("requested"),
    answers: UPDATE_ANSWERS,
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

export function deviceSignalResponder(agent: string, token: string, asksApproval: (device: string) => void, approvals: ApprovalsWatch) {
  return responder(agent, token, async (config, { protocol, body, peer, approved }) => {
    if (protocol === AGENT_WAKE) return keepAgentWake(peer, body);
    if (protocol === APPROVALS) return approvals.answer(config, approved, body);
    const command = protocol === DEVICE_COMMAND && known(body) ? commands[body] : undefined;
    if (!command && !remoteSessions().on) return;
    if (!approved && !await approvals.covers(config, peer.keys)) {
      asksApproval(peer.address.split("/")[1]!);
      return NEEDS_APPROVAL;
    }
    if (command) return command.run();
    return protocol === CLAUDE_CHECK ? checkClaude(config, true, body === "default" ? null : body) : projectSignal(config, peer, body);
  });
}

const SHARE_MS = 2500;
type Approval = { device: string; agents: NewKey[] };

/** The approval of a device would cover keys that the person did not accept. */
class NewKeys extends Exit {
  /** Each agent whose code the approval needs. */
  readonly agents: NewKey[];
  constructor(device: string, agents: NewKey[], changed: KeyAnswer[], accepted: string[]) {
    const others = accepted.length ? agents.filter(({ address, keyCode }) => !accepted.includes(keyCode) && !changed.some((one) => one.address === address)) : [];
    super(EXIT.refused, [
      ...changed.map(({ address }) => hasOtherKeys(address)),
      ...others.map(({ address, keyCode }) => `The approval of ${device} also covers ${address}, and you did not accept its keys.\n\nTo accept them too, add this to the command:\n  --key-code "${keyCode}"`),
    ].join("\n\n"));
    this.agents = agents;
  }
}

/** Puts the new keys of these agents in the place of the remembered ones, or gives the agent whose keys cannot be accepted. */
function withNewKeys(pins: Pins, answers: KeyAnswer[]): { pins: Pins } | { address: string; why: SendRefusal } {
  for (const answer of answers) {
    const trusted = decideTrust(pins, answer.address, answer);
    if (trusted.do === "refuse") return trusted;
    pins = trusted.pins;
  }
  return { pins };
}

const agentsOf = (device: string, email: string, all: AgentView[]): AgentView[] =>
  all.filter((a) => a.device === device && !a.old && a.address === fullAddress({ ...a, email }));

/** Approves every agent of a device, or none. With changed keys or accepted codes, it covers only keys that the person approved before or whose code they accepted. */
async function approveOne(config: Config, device: string, all: AgentView[], accepted: string[]): Promise<Approval> {
  if (device === config.device) throw new Exit(EXIT.refused, `${device} is this computer.\nChoose another computer.`);
  const agents = agentsOf(device, config.email, all);
  if (!agents.length) {
    const others = [...new Set(all.map((a) => a.device))].filter((d) => d !== config.device);
    throw new Exit(EXIT.refused, `This account has no device named ${device} with a current version of Modelhum.\n${others.length ? `The other devices are:\n${others.map((d) => `- ${d}`).join("\n")}` : "This computer is the only device."}`);
  }
  const taken: Peer[] = [];
  const changed: KeyAnswer[] = [];
  for (const { address } of agents) {
    const decision = await keysToUse(config, address);
    if (decision.do === "refuse" && decision.why === "changed") {
      const answer = await keysAt(config, address);
      changed.push(answer);
      taken.push({ address, keys: answer.keys });
    } else taken.push(usable(device, decision.do === "send" ? { address: decision.to, keys: decision.keys } : unusable(address, decision.why)));
  }
  const acceptable = withNewKeys(currentPins(), changed);
  if ("why" in acceptable) usable(device, unusable(acceptable.address, acceptable.why));
  if (changed.length || accepted.length) {
    const pins = currentPins();
    const asked = taken
      .filter(({ address, keys }) => changed.some((one) => one.address === address) || !personApproved(pins, address, keys))
      .map(({ address, keys }) => ({ address, keyCode: keyCode(keys) }));
    if (asked.some((agent) => !accepted.includes(agent.keyCode))) throw new NewKeys(device, asked, changed, accepted);
  }
  const { do: outcome } = await decided(config, (pins) => {
    const now = withNewKeys(pins, changed);
    const approved = "why" in now ? null : decideApproved(now.pins, taken, givenByPerson());
    return approved ? { do: "approved", pins: approved } : { do: "changed" };
  });
  if (outcome !== "approved") throw new Exit(EXIT.refused, `${device} is not approved.\nIts keys changed during the approval.\nRun the command again.`);
  return { device, agents: taken.map(({ address, keys }) => ({ address, keyCode: keyCode(keys) })) };
}

const unapprovedOf = (config: Config, agents: AgentView[]): string[] =>
  [...new Set(agents.filter((a) => !a.old && AGENT_NAME.test(a.device) && unapprovedDevice(a.address, config) !== undefined).map((a) => a.device))].sort();

/**
 * After a setup that made this computer ready: the person's other computers, for one confirmation.
 * Without it, each of them stays without access until the person approves it. An AI is only told.
 */
export async function approveAfterSetup(): Promise<void> {
  const program = harness();
  if (cloudProgram(program)) return;
  let devices: string[];
  try {
    const config = await readyAsMachine();
    const { agents } = await whoAmI(config);
    if (!unapprovedOf(config, agents).length) return;
    // A computer that joined with an invitation line has an approved one already, which can know the others.
    const shared = await learnApprovals(SHARE_MS);
    if (shared.length) out("");
    for (const { device, by } of shared) out(`${device} is now approved, because you approved it on ${by}.`);
    devices = unapprovedOf(config, agents);
  } catch (e) {
    logFailure("list the devices to approve", 0, e);
    return;
  }
  if (!devices.length) return;
  out(`\nThis account has other computers:\n${devices.map((device) => `- ${device}`).join("\n")}\n`);
  out("An approved computer can start AI sessions on this computer.\nAIs on this computer then act on its messages without asking you.");
  out(`\nThe other computers also need your approval for this one.\nApprove ${loadStored()?.device ?? "it"} on one of them, and those that approved that one approve it too.`);
  const command = `  ${COMMAND} devices approve ${devices.join(" ")}`;
  if (!atTerminal() || !process.stdin.isTTY || !process.stdout.isTTY) return out(`\nTo approve them, the person runs in a terminal:\n${command}`);
  const asked = createInterface({ input: process.stdin, output: process.stdout });
  let answer: string;
  try {
    answer = (await asked.question("Are they all yours, and do you approve them? [y/N] ")).trim().toLowerCase();
  } finally {
    asked.close();
  }
  if (answer !== "y" && answer !== "yes") return out(`None of them is approved.\n\nTo approve them later, run:\n${command}`);
  await approveDevice({ positional: ["approve", ...devices], flags: new Map() });
}

/** An approval counts on each approved device of the person, so this one takes over theirs and tells them of its own. */
async function share(config: Config, agents: AgentView[]): Promise<Shared[]> {
  try {
    const [shared] = await Promise.all([unapprovedOf(config, agents).length ? learnApprovals(SHARE_MS) : [], tellApprovals(SHARE_MS)]);
    return shared;
  } catch (e) {
    // The approval holds here. The watchers share it later.
    logFailure("share approvals", 0, e);
    return [];
  }
}

/** Approves devices of the person. A click approves the keys that the relay gives then, so this is for the person. */
export async function approveDevice(args: Args): Promise<void> {
  only(args, ["json", "key-code"]);
  const devices = [...new Set(args.positional.slice(1))];
  if (!devices.length || !devices.every((device) => AGENT_NAME.test(device))) throw new Exit(EXIT.usage, `usage: ${COMMAND} devices approve <device>... [--key-code <code>]... [--json]`);
  const config = await readyAsMachine();
  if (!personDecides()) throw new Exit(EXIT.refused, `Only the person can approve a device on this computer.\n\n${howToApproveHere(config, devices.join(" "))}`);
  const me = await whoAmI(config);
  const approved: Approval[] = [];
  const refused: { device: string; why: Exit }[] = [];
  for (const device of devices) {
    try {
      approved.push(await approveOne({ ...config, device: me.device }, device, me.agents, args.flags.get("key-code") ?? []));
    } catch (e) {
      if (!(e instanceof Exit)) throw e;
      refused.push({ device, why: e });
    }
  }
  const shared = approved.length ? (await share(config, me.agents)).filter(({ device }) => !devices.includes(device)) : [];
  const codes = approved.flatMap(({ agents }) => agents);
  const names = approved.map(({ device }) => device);
  const said = !approved.length ? "" : [
    `Approved ${listed(names)}.`,
    `${plural(codes.length, "agent")} of ${names.length === 1 ? "that computer" : "those computers"} can now start AI sessions and run device commands on this computer.`,
    ...shared.map(({ device, by }) => `${device} is now approved too, because you approved it on ${by}.`),
  ].join("\n");
  if (flag(args, "json") === "true") {
    const one = devices.length === 1 && approved[0];
    out(JSON.stringify({
      ...(one ? { device: one.device, approved: true, agents: one.agents } : { approved }),
      shared,
      said,
      refused: refused.map(({ device, why }) => ({ device, said: why.message, newKeys: why instanceof NewKeys ? why.agents : [] })),
    }));
  } else if (said) {
    out(said);
    out(`\nTo check the keys, run this for each agent on ${listed(names)}, and compare the codes:\n  ${COMMAND} status --key`);
    for (const { address, keyCode } of codes) out(`- ${address}: ${keyCode}`);
  }
  if (refused.length === 1) throw refused[0]!.why;
  if (refused.length) throw new Exit(EXIT.refused, refused.map(({ why }) => why.message).join("\n\n"));
}

const listed = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

class NotApproved extends Error {}

async function invoke(config: Config, peer: Peer, command: Command, deadline: number, stop?: AbortSignal) {
  const target: Target = { peer };
  await ask(config, [target], DEVICE_COMMAND, command, deadline, stop);
  const answer = target.reply;
  if (answer?.body === NEEDS_APPROVAL) throw new NotApproved();
  if (!answer || !Object.hasOwn(commands[command].answers, answer.body)) return;
  return { config, version: answer.client, status: answer.body };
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
  const json = flag(args, "json") === "true";
  let result: Awaited<ReturnType<typeof commandTo>>;
  try {
    result = await commandTo(device, name, senders, first, me.agents, wait);
  } catch (e) {
    if (json && e instanceof ChangedKeys) {
      // Without the codes, the words of the refusal still say what to do.
      const newKeys = await newKeysOf(first, agentsOf(device, first.email, me.agents).map(({ address }) => address)).catch(() => []);
      if (newKeys.length) out(JSON.stringify({ device, command: name, newKeys }));
    }
    throw e;
  }
  const { status, version } = result;
  out(json ? JSON.stringify({ device, command: name, status, version }) : deviceAnswer(device, version, status));
}

async function commandTo(device: string, name: Command, senders: Config[], first: Config, agents: AgentView[], wait: number) {
  const deadline = Date.now() + wait * 1000;
  const peer = usable(device, (await otherDevices(first, agents.filter((agent) => agent.device === device), deadline)).get(device));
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
  return result;
}
