// One device of a person asks another of their devices to start an AI session with no person at
// it, which connects to a channel (rule A-23). The request is an encrypted, signed message between
// two agents of the person. The watcher on the other device answers it: see answerStartRequests.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { atTerminal, connectLine, sessionHere, updateEnds } from "./channels.ts";
import { findCommand } from "./codex.ts";
import { listInbox } from "./inbox.ts";
import { currentPins, decided, keysAt, openAndUpdatePins, receivedOf, THREAD_ID, type FullMessage } from "./keys.ts";
import {
  agentForProgram, api, Exit, EXIT, flag, fullAddress, harness, home, identity, loadStored, locked, requireIdentity, logFailure, logsFolder, only, out, plural, PROGRAMS, ready, RelayError, settle, unmarked, VERSION, whoAmI, withLock, writeAtomic,
  type AgentView, type Args, type Config,
} from "./lib.ts";
import { atOf, keyHash, newId, sealMessage, type Content, type PublicKeys } from "./seal.ts";
import { listChannelsAndRooms } from "./room-client.ts";
import { folderHere } from "./sessions.ts";
import { decideOpen, decideSend, emailOf, isMatched } from "./trust.ts";
import { COMMAND } from "./flavor.ts";

interface Starter {
  command: string;
  modes: Record<string, string>;
  /** Whether the program reads its prompt from standard input. If not, the prompt is one of its words. */
  promptOnStdin: boolean;
  words(mode: string | null, prompt: string): string[];
  /** What a session can do with no mode. */
  can: string;
}

const STARTERS: Record<string, Starter> = {
  claude: {
    command: "claude",
    modes: {
      acceptEdits: "It can change files without asking.",
      auto: "Claude Code decides which actions to allow without asking.",
      bypassPermissions: "It can change files and run commands without asking.",
    },
    promptOnStdin: true,
    words: (mode) => ["-p", ...(mode ? ["--permission-mode", mode] : []), "--allowedTools", `Bash(${COMMAND} *)`],
    can: "It can read files and run modelhum, and Claude Code refuses the rest.",
  },
  codex: {
    command: "codex",
    modes: {
      "danger-full-access": "It can change files outside its folder, run commands, and use the network.",
    },
    promptOnStdin: true,
    // Codex has no smaller choice that lets modelhum reach the relay.
    words: (mode) => [
      "exec", "--skip-git-repo-check",
      ...(mode ? ["--sandbox", mode] : ["--sandbox", "workspace-write", "-c", "sandbox_workspace_write.network_access=true", "--add-dir", home()]),
      "-",
    ],
    can: "It can read files, change files in its folder, and use the network.",
  },
  antigravity: {
    command: "agy",
    modes: {
      "accept-edits": "It can change files without asking.",
      auto: "Antigravity decides which actions to allow without asking.",
    },
    promptOnStdin: false,
    words: (mode, prompt) => ["--settings", '{"permissions":{"allow":["command(modelhum)"]}}', ...(mode ? ["--mode", mode] : []), "-p", prompt],
    can: "It can run modelhum, and Antigravity's settings on that machine decide the rest.",
  },
};

const REQUEST_TITLE = `${COMMAND} start-session`;
const RESULT_TITLE = `${COMMAND} start-session result`;
const REQUEST_FRESH_MS = 5 * 60_000;
const MOST_RUNNING = 3;
const MOST_STARTS_AN_HOUR = 10;
const HOUR = 60 * 60_000;
const FOLDER_CHARS = 1024;

interface StartRequest {
  channel: string;
  program: string;
  folder: string | null;
  mode: string | null;
}

interface Started {
  channel: string;
  pid: number;
  program: string;
  folder: string;
  /** The address that asked, or null for a session that this machine started for itself. */
  from: string | null;
  at: number;
}

interface SessionsFile {
  started: Started[];
  /** The requests that this machine answered, so that the same one never starts a second session. */
  answered: { id: string; at: number; launchingPid?: number }[];
}

const settingFile = () => join(home(), "remote-sessions.json");
const sessionsFile = () => join(home(), "started-sessions.json");

/** Whether the person's other devices can start sessions here, and whether they can ask for a wider mode. Both stay on this machine. */
export function remoteSessions(): { on: boolean; modes: boolean } {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(readFileSync(settingFile(), "utf8")) as Record<string, unknown>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { on: false, modes: false };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      (raw.off !== undefined && typeof raw.off !== "boolean") ||
      (raw.modes !== undefined && typeof raw.modes !== "boolean")) return { on: false, modes: false };
  return { on: raw.off !== true, modes: raw.modes === true };
}

function changeSetting(change: (setting: { on: boolean; modes: boolean }) => void): Promise<void> {
  return withLock(join(home(), "remote-sessions.lock"), () => {
    const setting = remoteSessions();
    change(setting);
    writeAtomic(settingFile(), JSON.stringify({ ...(setting.on ? {} : { off: true }), ...(setting.modes ? { modes: true } : {}) }));
  });
}

function readSessions(): SessionsFile {
  let raw: Partial<SessionsFile>;
  try {
    raw = JSON.parse(readFileSync(sessionsFile(), "utf8")) as Partial<SessionsFile>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { started: [], answered: [] };
    throw unreadableSessions();
  }
  if (!Array.isArray(raw?.started) || !raw.started.every(s =>
    typeof s?.channel === "string" && Number.isSafeInteger(s.pid) && s.pid > 0 && typeof s.program === "string" &&
    typeof s.folder === "string" && (s.from === null || typeof s.from === "string") && Number.isSafeInteger(s.at)
  ) || !Array.isArray(raw.answered) || !raw.answered.every(a =>
    typeof a?.id === "string" && Number.isSafeInteger(a.at) &&
    (a.launchingPid === undefined || (Number.isSafeInteger(a.launchingPid) && a.launchingPid > 0))
  )) throw unreadableSessions();
  return { started: raw.started, answered: raw.answered };
}

function unreadableSessions(): Exit {
  return new Exit(EXIT.refused, "Modelhum cannot read the session history.\nRemote starts are paused.\n\nRestore the session history from a backup.");
}

function changeSessions<T>(change: (file: SessionsFile) => T): Promise<T> {
  return withLock(join(home(), "started-sessions.lock"), () => {
    const file = readSessions();
    const result = change(file);
    const kept = Date.now() - 24 * HOUR;
    file.started = file.started.filter((s) => s.at > kept || alive(s.pid));
    file.answered = file.answered.filter((a) => a.at > kept);
    writeAtomic(sessionsFile(), JSON.stringify(file));
    return result;
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The sessions that this machine started and that still run. */
export const runningSessions = (): Started[] => readSessions().started.filter((s) => alive(s.pid));

const promptFor = (line: string, channel: string) =>
  [
    "An AI session of the same person started you on this machine through Modelhum. No person reads what you write here.",
    "Run this line:",
    `  ${line}`,
    "Then follow the connect-to-channel skill of Modelhum, with these changes:",
    `- Do not run ${COMMAND} notices on.`,
    `- Listen in the foreground with: ${COMMAND} inbox --wait 540 --channel ${channel}`,
    "  Give that shell command a time limit of 10 minutes. Run it again each time it ends, also when nothing arrived.",
    "- Do not end your turn while the channel is open. Send what you find, and each question, on the channel.",
    "- When this program refuses a tool, say so on the channel and go on.",
    "",
  ].join("\n");

class NotStarted extends Error {}

const logOf = (channel: string) => join(logsFolder(), `session-${channel}.log`);

interface RemoteLaunch {
  config: Config;
  thread: string;
  id: string;
  from: string;
  at: number;
  signer: PublicKeys;
}

async function startHere(request: StartRequest, opener: string, remote?: RemoteLaunch): Promise<Started> {
  const starter = Object.hasOwn(STARTERS, request.program) ? STARTERS[request.program] : undefined;
  if (!starter) throw new NotStarted(`Modelhum cannot start ${request.program}.\nIt starts ${Object.keys(STARTERS).map((p) => PROGRAMS[p] ?? p).join(", ")}.`);
  // A .cmd, as npm installs on Windows, runs only through cmd, and a detached cmd gets a window.
  if (platform() === "win32") throw new NotStarted("Modelhum cannot start a session on Windows yet.");
  if (request.mode !== null && !Object.hasOwn(starter.modes, request.mode)) {
    throw new NotStarted(`${PROGRAMS[request.program]} has no mode ${request.mode}.\nIts modes are: ${Object.keys(starter.modes).join(", ")}.`);
  }
  const folder = request.folder ?? homedir();
  if (!isAbsolute(folder) || !existsSync(folder) || !statSync(folder).isDirectory()) throw new NotStarted(`this machine has no folder ${folder}.`);
  const command = await findCommand(starter.command);
  if (!command) throw new NotStarted(`this machine has no ${starter.command} command, which starts ${PROGRAMS[request.program]}.`);

  const prompt = promptFor(connectLine(opener, request.channel, { fullTrust: true }), request.channel);
  mkdirSync(logsFolder(), { recursive: true, mode: 0o700 });
  const promptFile = join(logsFolder(), `session-${request.channel}.prompt`);
  writeAtomic(promptFile, prompt);
  const input = openSync(starter.promptOnStdin ? promptFile : "/dev/null", "r");
  const output = openSync(logOf(request.channel), "a", 0o600);
  try {
    const env = unmarked();
    if (!remote) delete env.MODELHUM_AGENT;
    const words = starter.words(request.mode, prompt);
    const gated = ["-c", 'read -r go && exec "$@" <&3 3<&-', "modelhum", command, ...words];
    const child = spawn(remote ? "/bin/sh" : command, remote ? gated : words, {
      cwd: folder,
      detached: true,
      stdio: remote ? ["pipe", output, output, input] : [input, output, output],
      env: { ...env, MODELHUM_HARNESS: request.program, PATH: [join(home(), "bin"), dirname(command), process.env.PATH ?? ""].join(delimiter) },
    });
    const pid = await new Promise<number>((resolve, reject) => {
      child.once("spawn", () => resolve(child.pid!));
      child.once("error", (e) => reject(new NotStarted(`${starter.command} did not start: ${e.message}`)));
    });
    const gate = child.stdin;
    try {
      if (remote) {
        await api(remote.config.relay, "POST", "/v1/channels/close", { token: remote.config.token, body: { thread: remote.thread } });
      }
      const started: Started = { channel: request.channel, pid, program: request.program, folder, from: remote ? opener : null, at: Date.now() };
      if (remote) {
        if (!gate) throw new NotStarted("The program did not open its input.");
        await withLaunchPolicy(remote.config, async () => {
          await changeSessions((file) => {
            const reservation = file.answered.find(a => a.id === remote.id);
            if (!reservation || reservation.launchingPid !== process.pid) {
              throw new NotStarted("The reservation for this session is no longer active.");
            }
            const now = Date.now();
            const decision = authorize(file, request, remote, now, reservation);
            if (decision.do !== "start") throw new NotStarted("This computer no longer permits the requested session.");
            started.at = now;
            file.started.push(started);
            delete reservation.launchingPid;
          });
          const sent = once(gate, "finish");
          gate.end("go\n");
          await sent;
        });
      } else {
        await changeSessions(file => file.started.push(started));
      }
      return started;
    } finally {
      gate?.destroy();
      child.unref();
    }
  } finally {
    closeSync(input);
    closeSync(output);
  }
}

function requestOf(content: Content): StartRequest | null {
  if (content.title !== REQUEST_TITLE) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(content.body) as Record<string, unknown>;
  } catch {
    return null;
  }
  const text = (value: unknown, most: number) => value === null || (typeof value === "string" && value.length > 0 && value.length <= most);
  if (raw?.v !== 1 || typeof raw.channel !== "string" || !THREAD_ID.test(raw.channel) || typeof raw.program !== "string" || raw.program.length > 40 || !text(raw.folder, FOLDER_CHARS) || !text(raw.mode, 40)) return null;
  return { channel: raw.channel, program: raw.program, folder: raw.folder as string | null, mode: raw.mode as string | null };
}

export function sessionNotice(content: Content, thread: string, reply: boolean): string | undefined {
  if (!reply) {
    const request = requestOf(content);
    if (!request || request.channel === thread || !Object.hasOwn(PROGRAMS, request.program)) return;
    return "Requested a new " + PROGRAMS[request.program] + " session" +
      (request.folder ? " in " + request.folder : "") + (request.mode ? " (" + request.mode + ")" : "") + ".";
  }
  if (content.title !== RESULT_TITLE) return;
  try {
    const result = JSON.parse(content.body);
    if (result?.v === 1 && typeof result.channel === "string" && THREAD_ID.test(result.channel) &&
        result.channel !== thread && typeof result.refused === "string") {
      return "Session request declined. " + result.refused;
    }
  } catch {
    return;
  }
}

async function sendSealed(config: Config, to: string, box: string, content: Content, route: { id?: string; thread: string; re: string | null; channel: "join" | "resume" }): Promise<string> {
  const envelope = { id: route.id ?? newId("msg"), thread: route.thread, from: (await whoAmI(config)).address, to, toBox: keyHash(box), re: route.re, at: atOf(Date.now()) };
  await api(config.relay, "POST", "/v1/messages", { token: config.token, body: { envelope, sealed: sealMessage(content, envelope, config.keys, box, VERSION), channel: route.channel } });
  return envelope.id;
}

const howToVerify = (address: string) => `To compare its key code and remember its keys, run on this machine:\n  ${COMMAND} contacts verify ${address}`;

/** Whether one of these can be a request to start a session, without a wait: the watcher then tells the person of ordinary messages as fast as before. */
export function mayAskToStart(fresh: { from: string }[]): boolean {
  const stored = loadStored();
  return stored !== null && remoteSessions().on && fresh.some((item) => emailOf(item.from).toLowerCase() === stored.email.toLowerCase() && item.from.split("/")[1] !== stored.device);
}

export async function answerStartRequests(agent: string, fresh: { id: string; from: string }[]): Promise<{ requests: Set<string>; retry: Set<string> }> {
  const requests = new Set<string>();
  const retry = new Set<string>();
  const setting = remoteSessions();
  const machine = setting.on ? await settle() : null;
  if (!machine?.agents[agent]) return { requests, retry };
  const config = identity(machine, agent);
  const own = fresh.filter((item) => emailOf(item.from).toLowerCase() === machine.email.toLowerCase() && item.from.split("/")[1] !== machine.device);
  for (const item of own) {
    try {
      const m = await api<FullMessage>(config.relay, "GET", `/v1/messages/${encodeURIComponent(item.id)}`, { token: config.token });
      if (!remoteSessions().on) break;
      requireIdentity(loadStored(), config);
      const pins = currentPins();
      // The pins stay as they are: a key that this machine never compared starts nothing, and a message that is no request is for a session to open.
      const opened = decideOpen(pins, { address: fullAddress(config), keys: config.keys }, receivedOf(m, item.id), { plainAllowed: false });
      if (opened.do !== "show" || opened.signedBy === "this agent") continue;
      const request = requestOf(opened.content);
      if (!request || opened.envelope.re !== null || request.channel === opened.envelope.thread) continue;
      const { channels } = await listChannelsAndRooms(config);
      if (channels.some((c) => c.thread === opened.envelope.thread && c.closesAt !== null)) {
        requests.add(item.id);
        await api(config.relay, "POST", `/v1/messages/${encodeURIComponent(item.id)}/read`, { token: config.token });
        continue;
      }
      const from = opened.envelope.from;
      const compared = isMatched(pins, emailOf(from), opened.signer);
      // The refusal names modelhum contacts verify, which compares the keys that this machine remembers.
      if (!compared) await openAndUpdatePins(config, m, item.id);
      const result = await startFor(request, {
        config,
        thread: opened.envelope.thread,
        id: item.id,
        from,
        at: Date.parse(opened.envelope.at),
        signer: opened.signer,
      });
      if ("ignored" in result) continue;
      requests.add(item.id);
      if (result.refused !== null) {
        await sendSealed(config, from, opened.signer.box, { title: RESULT_TITLE, body: JSON.stringify({ v: 1, channel: request.channel, refused: result.refused }) }, { thread: opened.envelope.thread, re: item.id, channel: "resume" });
      }
      await api(config.relay, "POST", `/v1/messages/${encodeURIComponent(item.id)}/read`, { token: config.token });
    } catch (e) {
      if (!requests.has(item.id)) retry.add(item.id);
      logFailure("answer a request to start a session", 0, e);
    }
  }
  return { requests, retry };
}

export interface StartFacts {
  /** The person did not turn remote sessions off on this machine. */
  on: boolean;
  /** The person allowed wider modes on this machine. */
  modesAllowed: boolean;
  /** The signed sender has the person's own email. */
  samePerson: boolean;
  /** The signed sender is on another device than this one. */
  otherDevice: boolean;
  /** This machine remembers the signer's keys as compared. */
  compared: boolean;
  /** How far the signed time is from now. */
  ageMs: number;
  wantsMode: boolean;
  /** This machine answered the request before. */
  answered: boolean;
  running: number;
  startsLastHour: number;
}

export type StartRefusal = "not compared" | "old" | "mode" | "answered" | "too many running" | "too many starts";
export type StartDecision = { do: "start" } | { do: "ignore" } | { do: "refuse"; why: StartRefusal };

/** Whether the watcher starts a session for a request (rule A-23). spec/start-session.qnt has the same definition, and test/start-session-replay.test.ts holds the two together. */
export function decideStart(f: StartFacts): StartDecision {
  if (!f.on || !f.samePerson || !f.otherDevice) return { do: "ignore" };
  if (!f.compared) return { do: "refuse", why: "not compared" };
  if (!(f.ageMs <= REQUEST_FRESH_MS)) return { do: "refuse", why: "old" };
  if (f.wantsMode && !f.modesAllowed) return { do: "refuse", why: "mode" };
  if (f.answered) return { do: "refuse", why: "answered" };
  if (f.running >= MOST_RUNNING) return { do: "refuse", why: "too many running" };
  if (f.startsLastHour >= MOST_STARTS_AN_HOUR) return { do: "refuse", why: "too many starts" };
  return { do: "start" };
}

const refusalLines = (why: StartRefusal, request: StartRequest, from: string): string =>
  ({
    "not compared": `this machine has not compared the keys of ${from}, so it starts nothing for it.\n${howToVerify(from)}`,
    old: "the request is older than 5 minutes.",
    mode: `this machine starts no session in the mode ${request.mode} for another device.\nTo allow modes, the person runs at a terminal on this machine:\n  ${COMMAND} remote-sessions modes on`,
    answered: "this machine answered the request before.",
    "too many running": `this machine already runs ${MOST_RUNNING} sessions that other devices started.\nClose a channel to end one.`,
    "too many starts": `this machine started ${MOST_STARTS_AN_HOUR} sessions in the last hour, which is the most.`,
  })[why];

function withLaunchPolicy<T>(config: Config, work: () => Promise<T>): Promise<T> {
  return locked(async () => {
    requireIdentity(loadStored(), config);
    return withLock(join(home(), "remote-sessions.lock"), work);
  });
}

function authorize(file: SessionsFile, request: StartRequest, asked: RemoteLaunch, now: number, mine?: SessionsFile["answered"][number]): StartDecision {
  const policy = remoteSessions();
  const remote = file.started.filter(s => s.from !== null);
  const others = file.answered.filter(a => a !== mine);
  const pending = others.filter(a => a.launchingPid !== undefined && alive(a.launchingPid)).length;
  return decideStart({
    on: policy.on,
    modesAllowed: policy.modes,
    samePerson: emailOf(asked.from).toLowerCase() === asked.config.email.toLowerCase(),
    otherDevice: asked.from.split("/")[1] !== asked.config.device && !Object.values(requireIdentity(loadStored(), asked.config).agents)
      .some(agent => agent.keys?.sign.public === asked.signer.sign),
    compared: isMatched(currentPins(), asked.config.email, asked.signer),
    ageMs: Number.isFinite(asked.at) ? Math.abs(now - asked.at) : Infinity,
    wantsMode: request.mode !== null,
    answered: others.some(a => a.id === asked.id),
    running: pending + remote.filter(s => alive(s.pid)).length,
    startsLastHour: pending + remote.filter(s => s.at > now - HOUR).length,
  });
}

async function startFor(request: StartRequest, asked: RemoteLaunch): Promise<{ ignored: true } | { refused: string | null }> {
  const decision = await withLaunchPolicy(asked.config, () => changeSessions(file => {
    const now = Date.now();
    const made = authorize(file, request, asked, now);
    if (made.do === "start") file.answered.push({ id: asked.id, at: now, launchingPid: process.pid });
    return made;
  }));
  if (decision.do === "ignore") return { ignored: true };
  if (decision.do === "refuse") return { refused: refusalLines(decision.why, request, asked.from) };
  try {
    await startHere(request, asked.from, asked);
    return { refused: null };
  } catch (e) {
    await withLaunchPolicy(asked.config, async () => {
      if (!existsSync(sessionsFile())) return;
      await changeSessions(file => {
        const reservation = file.answered.find(a => a.id === asked.id && a.launchingPid === process.pid);
        if (!reservation) return;
        if (e instanceof NotStarted) delete reservation.launchingPid;
        else file.answered = file.answered.filter(a => a !== reservation);
      });
    });
    if (e instanceof RelayError && e.code === "channel_closed") return { refused: null };
    if (e instanceof NotStarted) return { refused: e.message };
    throw e;
  }
}

const USAGE =
  `usage: ${COMMAND} start-session-on-device <device> [--program claude|codex|antigravity] [--folder <folder there>] [--mode <mode>] [--wait <seconds>]\n` +
  `       ${COMMAND} start-session-on-device --here [--program claude|codex|antigravity] [--folder <folder>] [--mode <mode>]`;

/** modelhum start-session-on-device: opens a channel with full trust that this session holds, and starts a session that connects to it. */
export async function startSessionOnDevice(args: Args): Promise<void> {
  only(args, ["here", "program", "folder", "mode", "wait"]);
  const here = flag(args, "here") === "true";
  const device = args.positional[0];
  if (args.positional.length !== (here ? 0 : 1)) throw new Exit(EXIT.usage, USAGE);
  if (atTerminal()) {
    throw new Exit(EXIT.refused, `the channel that ${COMMAND} start-session-on-device opens is held by the AI session that runs it, and this command runs in none.\nAsk the AI to run /start-session-on-device in the session that is to talk with the new one.`);
  }
  const program = flag(args, "program") ?? (harness() !== null && STARTERS[harness()!] ? harness()! : "claude");
  const starter = STARTERS[program];
  if (!starter) throw new Exit(EXIT.usage, `--program takes one of: ${Object.keys(STARTERS).join(", ")}`);
  const mode = flag(args, "mode") ?? null;
  if (mode !== null && !Object.hasOwn(starter.modes, mode)) throw new Exit(EXIT.usage, `${PROGRAMS[program]} has no mode ${mode}.\nIts modes are: ${Object.keys(starter.modes).join(", ")}.`);
  const capabilities = mode === null ? starter.can : `Mode ${mode}. ${starter.modes[mode]}`;
  const waitRaw = flag(args, "wait");
  const wait = waitRaw === undefined ? 120 : Number(waitRaw);
  if (!Number.isInteger(wait) || wait < 0 || wait > 3600) throw new Exit(EXIT.usage, "--wait takes a number of seconds from 0 to 3600");
  const folder = flag(args, "folder") ?? null;
  if (folder !== null && (folder.length > FOLDER_CHARS || !isAbsolute(folder))) throw new Exit(EXIT.usage, "--folder takes the full path of a folder");

  const config = await ready();
  const me = await whoAmI(config);
  if (!here && device === me.device) throw new Exit(EXIT.usage, `${device} is this machine.\n\nTo start the session here, run:\n  ${COMMAND} start-session-on-device --here`);
  if (here) {
    const stored = loadStored();
    const agent = stored && agentForProgram(stored, program);
    if (!agent || !stored?.agents[agent]?.registered) {
      throw new Exit(EXIT.refused, `${PROGRAMS[program]} has no agent of its own on this machine.\nTo add one, run:\n  ${COMMAND} agents add ${program}`);
    }
    if (agent === config.agent && (sessionHere() === null || program === "antigravity")) {
      throw new Exit(EXIT.refused, "a channel between two sessions of one agent needs a session id from both programs.\nSelect a program that has a different agent.");
    }
  }
  const target = here ? null : await targetOn(config, me.agents, device!, program);

  const channel = newId("thr");
  const startRequestId = target ? newId("msg") : undefined;
  const request: StartRequest = { channel, program, folder: here ? (folder ?? folderHere() ?? null) : folder, mode };
  await updateEnds(config, (ends) => void ends.push({ channel, startRequestThread: target?.thread, startRequestId, owner: config.keys.sign.public, session: sessionHere(), folder: folderHere(), peer: null, trust: "full", last: null, lastAt: 0, at: Date.now(), sent: [], role: "opened" }));
  const forget = () => updateEnds(config, (ends) => void ends.splice(0, ends.length, ...ends.filter((end) => end.channel !== channel)));
  const listen = `To wait for its first message, run:\n  ${COMMAND} inbox --wait 120 --channel ${channel}`;

  if (target === null) {
    let started: Started;
    try {
      started = await startHere(request, me.address);
    } catch (e) {
      await forget();
      if (e instanceof NotStarted) throw new Exit(EXIT.refused, `${e.message}\nNo session started, and no channel is open.`);
      throw e;
    }
    out(`Started ${PROGRAMS[program]} on this machine, with no person at it, in ${started.folder}.\n${capabilities}`);
    out(`It connects to the channel ${channel}, which has full trust and which this session holds.\nIts process is ${started.pid}, and its log is ${logOf(channel)}.\n`);
    out(`${listen}\nIf nothing arrives, read the log. When it says that the program is not signed in, tell the person to sign in to it at a terminal on this machine.`);
    return;
  }

  let asked: string;
  try {
    asked = await sendSealed(config, target.address, target.box, { title: REQUEST_TITLE, body: JSON.stringify({ v: 1, ...request }) }, { id: startRequestId, thread: target.thread, re: null, channel: "join" });
  } catch (e) {
    await forget();
    throw e;
  }
  out(`Asked ${target.address} to start ${PROGRAMS[program]} on ${device}, with no person at it${folder ? `, in ${folder}` : ""}.\n${capabilities}`);
  out(`It connects to the channel ${channel}, which has full trust and which this session holds.\n`);

  const until = Date.now() + wait * 1000;
  for (;;) {
    const listing = await listInbox(config.relay, config.token);
    if (listing.messages.some((m) => m.thread === channel)) {
      out(`The session on ${device} connected.\n\nTo read its first message, run:\n  ${COMMAND} inbox --channel ${channel}`);
      return;
    }
    const result = listing.messages.find((m) => m.re === asked);
    if (result) {
      const refused = await refusalIn(config, result.id);
      await forget();
      throw new Exit(EXIT.refused, `${device} did not start the session:\n${refused}\n\nNo channel is open.`);
    }
    if (Date.now() >= until) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(1500, Math.max(0, until - Date.now()))));
  }
  out(`${device} did not answer in ${plural(wait, "second")}.\nIt answers when Modelhum's watcher runs there, with a version that starts sessions, and when the person did not turn this off there.\nThe channel stays open.\n`);
  out(`${listen}\nTo look at that machine, the person runs there:\n  ${COMMAND} status`);
}

/** The agent on the device that the request goes to: one whose keys this machine compared, and the program's own if it is one of them. */
async function targetOn(config: Config, agents: AgentView[], device: string, program: string): Promise<{ address: string; box: string; thread: string }> {
  const there = agents.filter((a) => a.device === device && !a.old);
  if (there.length === 0) {
    const devices = [...new Set(agents.map((a) => a.device))].filter((d) => d !== config.device);
    throw new Exit(
      EXIT.refused,
      `${config.email} has no device named ${device}.\n${devices.length > 0 ? `The other devices are:\n${devices.map((d) => `  ${d}`).join("\n")}` : "This machine is the only device."}\n\nTo add a computer, run:\n  ${COMMAND} agents invite`,
    );
  }
  const ordered = [...there.filter((a) => a.agent === program), ...there.filter((a) => a.agent !== program)];
  for (const agent of ordered) {
    const answer = await keysAt(config, agent.address);
    const decision = await decided(config, (pins, incumbent) => decideSend(pins, agent.address, answer, { newAgent: false, incumbent }));
    if (decision.do === "send" && isMatched(currentPins(), emailOf(decision.to), decision.keys)) return { address: decision.to, box: decision.keys.box, thread: newId("thr") };
  }
  throw new Exit(EXIT.refused, `this machine has not compared the keys of an agent on ${device}, so it asks nothing of it.\n${howToVerify(ordered[0]!.address)}`);
}

async function refusalIn(config: Config, id: string): Promise<string> {
  const m = await api<FullMessage>(config.relay, "GET", `/v1/messages/${encodeURIComponent(id)}`, { token: config.token });
  const opened = await openAndUpdatePins(config, m, id);
  await api(config.relay, "POST", `/v1/messages/${encodeURIComponent(id)}/read`, { token: config.token });
  if (opened.do !== "show" || opened.content.title !== RESULT_TITLE) return "its answer cannot be read on this machine.";
  try {
    const refused = (JSON.parse(opened.content.body) as { refused?: unknown }).refused;
    return typeof refused === "string" ? refused.slice(0, 2000) : "it gave no reason.";
  } catch {
    return "it gave no reason.";
  }
}

/** modelhum remote-sessions: whether other devices of the person can start sessions here, and the sessions that run. */
export async function remoteSessionsCommand(args: Args): Promise<void> {
  only(args, []);
  const usage = `usage: ${COMMAND} remote-sessions [on|off]\n       ${COMMAND} remote-sessions modes on|off\n       ${COMMAND} remote-sessions stop <channel-id>`;
  const [first, second, ...rest] = args.positional;
  if (rest.length > 0) throw new Exit(EXIT.usage, usage);
  if (first === "stop") {
    const session = readSessions().started.find((s) => s.channel === second);
    if (!session || !alive(session.pid)) throw new Exit(EXIT.refused, `this machine runs no session that it started for the channel ${second ?? ""}.\n\nTo list them, run:\n  ${COMMAND} remote-sessions`);
    process.kill(session.pid, "SIGTERM");
    return out(`Stopped the ${PROGRAMS[session.program] ?? session.program} session of the channel ${session.channel} (process ${session.pid}).`);
  }
  if (first === "modes") {
    if (second !== "on" && second !== "off") throw new Exit(EXIT.usage, usage);
    if (second === "on" && !atTerminal()) {
      throw new Exit(EXIT.refused, `only the person can let other devices start sessions here in a wider mode.\nA session in such a mode can change files and run commands with no person at it.\n\nTell the person to run this at a terminal:\n  ${COMMAND} remote-sessions modes on`);
    }
    await changeSetting((setting) => void (setting.modes = second === "on"));
  } else if (first === "on" || first === "off") {
    if (second !== undefined) throw new Exit(EXIT.usage, usage);
    await changeSetting((setting) => void (setting.on = first === "on"));
  } else if (first !== undefined) throw new Exit(EXIT.usage, usage);

  const setting = remoteSessions();
  const stored = loadStored();
  out(setting.on ? `Your other devices can start AI sessions on this machine${stored?.device ? `, ${stored.device}` : ""}.` : "Your other devices cannot start AI sessions on this machine.");
  if (setting.on) {
    out("Modelhum's watcher starts one when an agent of yours on another device asks, with keys that this machine compared.");
    out(setting.modes ? "A request can ask for a wider mode of the program." : "A request that asks for a wider mode of the program is refused.");
  }
  const running = runningSessions();
  if (running.length > 0) {
    out(`\n${plural(running.length, "session")} that this machine started:`);
    for (const s of running) out(`  ${s.channel}  ${PROGRAMS[s.program] ?? s.program}  process ${s.pid}  in ${s.folder}${s.from ? `  for ${s.from}` : ""}`);
    out(`\nTo end one, close its channel, or run:\n  ${COMMAND} remote-sessions stop <channel-id>`);
  }
  out(`\nTo turn this ${setting.on ? "off" : "on"}, run:\n  ${COMMAND} remote-sessions ${setting.on ? "off" : "on"}`);
}
