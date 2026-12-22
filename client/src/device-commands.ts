import { ask, CLAUDE_CHECK, DEVICE_COMMAND, otherDevices, responder, type Peer, type Target } from "./device-signals.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";
import { actingAgent, AGENT_NAME, Exit, EXIT, flag, harness, identities, markedBy, NOT_SET_UP, only, out, settle, whoAmI, type Args, type Config } from "./lib.ts";
import { checkClaude, remoteSessions } from "./start-session.ts";
import { projectSignal } from "./projects.ts";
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
const noReply = (device: string) => new Exit(EXIT.network, `No reply from ${device}.\nCheck that its watcher is running, supports device commands and has verified your keys.`);

export function deviceSignalResponder(agent: string, token: string) {
  return responder(agent, token, async (config, protocol, body, peer) => {
    if (protocol === CLAUDE_CHECK) {
      if (!remoteSessions().on) return;
      return checkClaude(config, true, body === "default" ? null : body);
    }
    if (protocol === DEVICE_COMMAND && known(body)) return commands[body].run();
    if (protocol === DEVICE_COMMAND && remoteSessions().on) return projectSignal(config, peer, body);
  });
}

async function invoke(config: Config, peer: Peer, command: Command, deadline: number, stop?: AbortSignal) {
  const target: Target = { peer };
  await ask(config, [target], DEVICE_COMMAND, command, deadline, stop);
  const answer = target.reply;
  const answers: Record<string, string> = commands[command].answers;
  if (!answer || !Object.hasOwn(answers, answer.body)) return;
  return { config, version: answer.client, status: answer.body, message: answers[answer.body]! };
}

// Verification is per agent. Probe for a verified return address before sending a change once.
async function findSender(senders: Config[], peer: Peer, deadline: number) {
  const stop = new AbortController();
  try {
    return await Promise.any(senders.map(async (config) => {
      const result = await invoke(config, peer, "version", deadline, stop.signal);
      if (!result) throw new Error("No reply");
      return result;
    }));
  } catch {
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
  const peer = (await otherDevices(first, me.agents.filter((agent) => agent.device === device), deadline)).get(device);
  if (peer === undefined) throw new Exit(EXIT.refused, `This account has no device named ${device}.`);
  if (!peer) throw new Exit(EXIT.refused, `Compare the agent keys on both computers before you send a command to ${device}.`);
  let sender = first;
  let result: Awaited<ReturnType<typeof invoke>>;
  if (senders.length > 1) {
    const route = await findSender(senders, peer, deadline);
    if (!route) throw noReply(device);
    sender = route.config;
    if (name === "version") result = route;
  }
  result ??= await invoke(sender, peer, name, deadline);
  if (!result) throw noReply(device);
  const { status, version, message } = result;
  if (flag(args, "json") === "true") return out(JSON.stringify({ device, command: name, status, version }));
  out([`${device} reported Modelhum ${version}.`, message].filter(Boolean).join("\n"));
}
