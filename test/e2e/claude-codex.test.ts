// The real Claude Code, Codex and Antigravity CLIs talk through a published release of Modelhum, and
// scripts play the models behind them (test/fake-model.ts). The E2E workflow runs it:
//
//   MODELHUM_E2E_SUITE=<suites> MODELHUM_E2E_TAG=<tag> MODELHUM_E2E_RELEASE=<release folder> MODELHUM_E2E_TRANSCRIPTS=<transcripts folder> \
//     node --test --test-reporter=spec test/e2e/claude-codex.test.ts
//
// Without MODELHUM_E2E_RELEASE, as in CI, the suites are skipped. With it, each other input must be
// there, or the run fails. MODELHUM_E2E_SUITE names one or more suites of directed-pair.ts with
// spaces between them, or "live", which runs real models and needs OPENROUTER_API_KEY: see live.ts.
// The checks that judge the end of the first exchange always run, on channels that the client of
// this checkout makes.
//
// The release folder holds the release's files for this machine, as GitHub has them. Each suite
// installs them in a home folder of its own, with the installer that a relay of its own serves.
// The run needs the claude, codex and agy programs on PATH, and no network.
// Codex runs commands in its sandbox in some suites, so on Ubuntu it needs what the workflow installs for it.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { folderStore, serve, sqliteSql } from "../../relay/src/node.ts";
import { claudeOn, codexOn, antigravityOn, fakeModel, type Script, type Scripts } from "../fake-model.ts";
import { messageId, relayAndMachines, threadId, until, wrapped } from "../harness.ts";
import { Bucket } from "../attachment-bucket.ts";
import { onPath as executable } from "../../plugins/commands.ts";
import { COMMAND_SKILLS } from "../../client/src/flavor.ts";
import { shellQuote } from "../../client/src/notices.ts";
import { checkDownload, checkExchange, joining, models, opening, pairFor, type Agent, type ChannelList, type ChannelView } from "./directed-pair.ts";
import { wakeEachOther, type Desktop } from "./desktop.ts";
import { projectSessions } from "./projects.ts";
import { ownDevices, type Device } from "./own-devices.ts";
import { contacts } from "./contacts.ts";
import { clerk } from "../fake-clerk.ts";
import { botLauncher, deviceEnv, joinDevice, type Client, type Env, type Result as Ran } from "./devices.ts";
import { liveModels } from "./live.ts";
import { answerWith, read, withText, type Play } from "./scripts.ts";
import { sessionRecovery } from "./session-recovery.ts";

const MINUTE = 60_000;
const CONNECT_LINE = /modelhum connect-to-channel ([^\s"'`\\]+) (thr_[0-9A-Z]{26})(?: --join [A-Za-z0-9_-]{43})?/;

/** text is the agent's last message. code is null when the agent was stopped. */
type Turn = { done: Promise<{ code: number | null; text: string }>; stop(): Promise<void> };
type Codes = { claude: string; codex: string };

function failures(list: ChannelList, view: ChannelView, claudeText: string, codexText: string, codes: Codes): string[] {
  const sides = [
    { agent: "claude", role: "opened", code: codes.claude, heardIn: codexText, hearer: "Codex's last message" },
    { agent: "codex", role: "joined", code: codes.codex, heardIn: claudeText, hearer: "Claude Code's result" },
  ];
  return sides.flatMap(({ agent, role, code, heardIn, hearer }) => {
    const found: string[] = [];
    if (!list.channels.some((end) => end.id === view.id && end.agent === agent && end.role === role)) {
      found.push(`The channel ${view.id} has no end of the agent ${agent} with the role ${role}.`);
    }
    const sent = view.messages.filter((message) => message.from.agent === agent && message.body?.includes(code));
    if (sent.length === 0) found.push(`No message from ${agent} on the channel has the code ${code}.`);
    else if (!sent.some((message) => message.state === "read")) {
      found.push(`The message from ${agent} with the code ${code} is ${sent.map((message) => message.state).join(", ")}, not read.`);
    }
    if (!heardIn.includes(code)) found.push(`${hearer} does not have the code ${code}.`);
    return found;
  });
}

/** Inside an AI, modelhum channels refuses to run, so modelhum must run the client as a terminal does. */
async function channelOf(modelhum: (args: string[]) => Promise<Ran>, thread: string): Promise<{ list: ChannelList; view: ChannelView }> {
  const listed = await modelhum(["channels", "--json"]);
  assert.equal(listed.code, 0, `modelhum channels --json failed with exit code ${listed.code}.\n${listed.stdout}${listed.stderr}`);
  const viewed = await modelhum(["channels", thread, "--json"]);
  return {
    list: parsed<ChannelList>("The list of channels", listed.stdout),
    view: viewed.code === 0 ? parsed<ChannelView>("The channel", viewed.stdout) : { id: thread, messages: [] },
  };
}

function parsed<T>(what: string, text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    assert.fail(`${what} is not JSON:\n${text}`);
  }
}

const { machine } = relayAndMachines();
const inClaudeCode = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "claude-session" };
const inCodex = { CODEX_THREAD_ID: "codex-session" };
const CODES: Codes = { claude: "claude-0a1b2c", codex: "codex-3d4e5f" };
const LAST_MESSAGES ={ claude: `Codex gave the code ${CODES.codex}.`, codex: `Claude gave the code ${CODES.claude}.` };

/** The two sessions act as the prompts ask, with the client of this checkout and no model. */
async function codesCrossed(name: string, readsAnswer: boolean): Promise<{ modelhum: (args: string[]) => Promise<Ran>; thread: string }> {
  const m = machine(name);
  await m.ok(["setup", "--email", `${name}@acme.test`, "--name", name], undefined, { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "setup" });
  await m.ok(["agents", "add"], undefined, { CODEX_THREAD_ID: "setup" });
  const opened = await m.ok(["create-channel-here"], undefined, inClaudeCode);
  const line = CONNECT_LINE.exec(JSON.stringify({ output: opened }));
  assert.ok(line, opened);
  const thread = line[2]!;
  await m.ok(line[0].split(" ").slice(1), undefined, inCodex);
  const sent = await m.ok(["send", "--channel", thread], `Hello Codex. The code is ${CODES.claude}.`, inClaudeCode);
  await m.ok(["read", messageId(sent)], undefined, inCodex);
  const answer = await m.ok(["send", "--channel", thread], `Hello Claude. I got ${CODES.claude}. My code is ${CODES.codex}.`, inCodex);
  if (readsAnswer) await m.ok(["read", messageId(answer)], undefined, inClaudeCode);
  return { modelhum: (args) => m.run(args), thread };
}

test("the run's checks find nothing when both codes crossed on the channel and both messages were read", async () => {
  const { modelhum, thread } = await codesCrossed("crossed", true);
  const { list, view } = await channelOf(modelhum, thread);
  assert.deepEqual(failures(list, view, LAST_MESSAGES.claude, LAST_MESSAGES.codex, CODES), []);
});

test("the run's checks name the session whose last words do not have the other's code", async () => {
  const { modelhum, thread } = await codesCrossed("unheard", true);
  const { list, view } = await channelOf(modelhum, thread);
  assert.deepEqual(failures(list, view, "Codex did not answer.", LAST_MESSAGES.codex, CODES), [`Claude Code's result does not have the code ${CODES.codex}.`]);
  assert.deepEqual(failures(list, view, LAST_MESSAGES.claude, "No message arrived.", CODES), [`Codex's last message does not have the code ${CODES.claude}.`]);
});

test("the run's checks name an answer that Claude Code did not read", async () => {
  const { modelhum, thread } = await codesCrossed("unread", false);
  const { list, view } = await channelOf(modelhum, thread);
  assert.match(failures(list, view, LAST_MESSAGES.claude, LAST_MESSAGES.codex, CODES).join("\n"), new RegExp(`^The message from codex with the code ${CODES.codex} is \\w+, not read\\.$`));
});

test("the run's checks name the ends and the messages that a wrong channel id does not have", async () => {
  const { modelhum } = await codesCrossed("elsewhere", true);
  const wrong = "thr_00000000000000000000000000";
  const { list, view } = await channelOf(modelhum, wrong);
  assert.deepEqual(failures(list, view, LAST_MESSAGES.claude, LAST_MESSAGES.codex, CODES), [
    `The channel ${wrong} has no end of the agent claude with the role opened.`,
    `No message from claude on the channel has the code ${CODES.claude}.`,
    `The channel ${wrong} has no end of the agent codex with the role joined.`,
    `No message from codex on the channel has the code ${CODES.codex}.`,
  ]);
});

/** Opens a channel, sends the code when Codex has joined, and ends with the answer. */
const opensChannel = (code: string) => function* (): Script {
  const thread = threadId(yield { run: "modelhum create-channel-here" });
  while (!(yield { run: `sleep 0.5; modelhum channel members ${thread}` }).includes("/codex")) {}
  yield { run: withText(`modelhum send --channel ${thread}`, `Hello Codex. The code is ${code}.`) };
  yield { say: wrapped(yield* read(yield { run: `modelhum inbox --wait 90 --channel ${thread}` })) };
};

/** Joins with the line that the person pastes, answers the first message with a code, and ends with that message. */
const joinsChannel = (code: string) => function* (prompt: string): Script {
  const joined = yield { run: CONNECT_LINE.exec(prompt)![0] };
  const message = yield* read(yield { run: `modelhum inbox --wait 90 --channel ${threadId(joined)}` });
  yield { run: withText(answerWith(message), `Hello Claude. I got the code. My code is ${code}.`) };
  yield { say: wrapped(message) };
};

/** The relay runs in this process, so a command here must not block it. */
function run(command: string, args: string[], env: Env, options: { input?: string; minutes?: number } = {}): Promise<Ran> {
  return new Promise((done, failed) => {
    const child = spawn(command, args, { env, timeout: (options.minutes ?? 2) * MINUTE, killSignal: "SIGKILL" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (e) => failed(new Error(`${command} did not start: ${e.message}`)));
    child.on("close", (code) => done({ code, stdout, stderr }));
    child.stdin.end(options.input ?? "");
  });
}

async function must(command: string, args: string[], env: Env, options?: Parameters<typeof run>[3]): Promise<string> {
  const ran = await run(command, args, env, options);
  if (ran.code !== 0) assert.fail(`${[command, ...args].join(" ")} failed with exit code ${ran.code}.\n${ran.stdout}${ran.stderr}`);
  return ran.stdout;
}

/**
 * Stops the processes at the roots, the processes that they started, and each process that runs
 * a program in the work folder. Claude Code starts its hooks in process groups of their own, and
 * a hook can go on after Claude Code ends: the Modelhum plugin's waiter waits up to an hour.
 */
function stopProcesses(roots: number[], work: string): void {
  const listed = spawnSync("ps", ["-ww", "-A", "-o", "pid=,ppid=,args="], { encoding: "utf8" }).stdout ?? "";
  const rows = listed.split("\n").flatMap((row) => {
    const columns = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(row);
    return columns ? [{ pid: Number(columns[1]), ppid: Number(columns[2]), args: columns[3]! }] : [];
  });
  const stopping = new Set(roots);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (!stopping.has(row.pid) && (stopping.has(row.ppid) || row.args.includes(work))) {
        stopping.add(row.pid);
        grew = true;
      }
    }
  }
  for (const pid of stopping) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
}

/** done resolves when the transcript and the stderr file are both written. */
function startTurn(command: string, args: string[], env: Env, work: string, transcript: string, onLine: (line: string) => void, lastText: () => string): Turn {
  const out = createWriteStream(transcript);
  const errors = createWriteStream(transcript.replace(/\.jsonl$/, ".stderr.txt"));
  const child = spawn(command, args, { env, cwd: join(work, "project"), stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.on("data", (chunk: Buffer) => errors.write(chunk));
  createInterface({ input: child.stdout }).on("line", (line) => {
    out.write(`${line}\n`);
    onLine(line);
  });
  let ending: Promise<{ code: number | null; text: string }> | undefined;
  const end = (code: number | null, text: () => string) =>
    (ending ??= Promise.all([out, errors].map((file) => new Promise((written) => file.end(written)))).then(() => ({ code, text: text() })));
  const done = new Promise<{ code: number | null; text: string }>((ended) => {
    child.once("error", (e) => ended(end(null, () => e.message)));
    child.once("close", (code) => ended(end(code, lastText)));
  });
  // A pid that ended can belong to another process by now.
  const running = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  const stop = async () => {
    stopProcesses(running() ? [child.pid!] : [], work);
    // A process that the stop did not find can keep the agent's output open.
    if ((await Promise.race([done, delay(5_000, null, { ref: false })])) === null) {
      child.stdout.destroy();
      child.stderr.destroy();
      await done;
    }
  };
  return { done, stop };
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

function onPath(program: string, path: string): boolean {
  return path.split(delimiter).some((folder) => {
    try {
      accessSync(join(folder, program), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

function nonEmpty<Name extends string>(env: NodeJS.ProcessEnv, names: readonly Name[]): Partial<Record<Name, string>> {
  return Object.fromEntries(names.flatMap((name) => (env[name] ? [[name, env[name]]] : []))) as Partial<Record<Name, string>>;
}

/** The first request of each CLI lists every skill that Modelhum gave it. Each CLI has its own address at the model's server. */
function checkSkills(record: string): void {
  const first = new Map<string, string>();
  for (const name of readdirSync(record).sort()) {
    const request = readFileSync(join(record, name), "utf8");
    const { url } = JSON.parse(request);
    if (!first.has(url)) first.set(url, request);
  }
  for (const [url, request] of first) {
    const missing = COMMAND_SKILLS.filter((skill) => !new RegExp(`- (?:modelhum:)?${skill}[ :]`).test(request));
    assert.deepEqual(missing, [], `The first request to ${url} does not list these skills.`);
  }
}

const readOr = (file: string, otherwise: string) => (existsSync(file) ? readFileSync(file, "utf8") : otherwise);
const ending = (name: string, code: number | null) => `${name} ${code === null ? "was stopped" : `ended with exit code ${code}`}.`;

const RELEASE = process.env.MODELHUM_E2E_RELEASE;
for (const suite of (process.env.MODELHUM_E2E_SUITE ?? "recovery").split(" ")) test(
  `${suite === "live" ? "Real" : "Scripted"} models use Modelhum in the real CLIs (${suite})`,
  { skip: RELEASE ? false : "needs a release's files in MODELHUM_E2E_RELEASE, which the E2E workflow gives", timeout: (suite === "live" ? 35 : 10) * MINUTE },
  async (t) => {
    const env = process.env;
    const remote = suite.startsWith("remote-");
    const pair = ["live", "recovery", "idle", "projects", "own-devices", "contacts"].includes(suite) ? undefined : pairFor(suite.replace(/^remote-/, ""));
    assert.ok(RELEASE);
    const tag = env.MODELHUM_E2E_TAG ?? "";
    assert.match(tag, /^v\d[\w.-]*$/, `MODELHUM_E2E_TAG is "${tag}", which is not a release tag. A release tag starts with v and a number.`);
    assert.ok(existsSync(join(RELEASE, "checksums.txt")), `${RELEASE} has no checksums.txt, so it does not hold a release's files.`);
    const transcriptsFolder = env.MODELHUM_E2E_TRANSCRIPTS;
    assert.ok(transcriptsFolder, "Set MODELHUM_E2E_TRANSCRIPTS to the folder for the transcripts.");
    const { PATH = "" } = env;
    const live = suite === "live" ? liveModels() : undefined;
    const missing = ["claude", "codex", "agy"].filter((program) => !onPath(program, PATH));
    assert.deepEqual(missing, [], `Install the missing programs on PATH: ${missing.join(", ")}.`);

    const transcripts = resolve(transcriptsFolder, suite);
    // Each turn has a script of its own under the API key that its CLI sends.
    const scripts: Scripts = {};
    const record = join(transcripts, "model");
    const model = await fakeModel(scripts, record);
    let failed = false;
    const undo: (() => void | Promise<void>)[] = [];
    let cleaning: Promise<void> | undefined;
    const cleanUp = () =>
      (cleaning ??= (async () => {
        for (let step = undo.pop(); step; step = undo.pop()) {
          try {
            await step();
          } catch (e) {
            console.error(`Clean-up failed: ${e instanceof Error ? e.message : e}`);
          }
        }
      })());
    // node:test runs a test's after hooks in the order they were added, so one hook keeps the order of undo.
    t.after(async () => {
      await cleanUp();
      for (const signal of ["SIGINT", "SIGTERM"]) process.off(signal, stopped);
      await model.stop().catch((error) => { if (!failed) throw error; });
    });
    // When node --test is stopped, it stops this file's process with SIGTERM, and ends before it. A write
    // to its closed pipe must not end the clean-up.
    const stopped = (signal: NodeJS.Signals) => {
      for (const output of [process.stdout, process.stderr]) output.on("error", () => {});
      void cleanUp().finally(() => process.exit(signal === "SIGINT" ? 130 : 143));
    };
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, stopped);

    // The first step in, so the last step out: after the processes that write the files stop.
    if (live) undo.push(() => live.hide(transcripts));
    const claudeTranscript = join(transcripts, "claude.jsonl");
    const codexTranscript = join(transcripts, "codex.jsonl");
    const codexLast = join(transcripts, "codex-last.txt");
    const where = `The transcripts are:\n  ${claudeTranscript}\n  ${codexTranscript}`;

    // The real path, as the processes that stopProcesses looks for show it. On macOS the temporary
    // folder is under /var, which is a link to /private/var.
    const work = realpathSync(mkdtempSync(join(tmpdir(), "modelhum-e2e-")));
    undo.push(() => rmSync(work, { recursive: true, force: true }));
    const home = join(work, "home");
    const project = join(work, "project");
    const downloads = join(work, "downloads");
    for (const folder of [join(home, ".claude"), join(home, ".codex"), project, downloads]) mkdirSync(folder, { recursive: true });
    undo.push(() => {
      const logs = join(home, ".modelhum", "logs");
      if (existsSync(logs)) cpSync(logs, join(transcripts, "modelhum-logs"), { recursive: true });
    });
    symlinkSync(resolve(RELEASE), join(downloads, tag));
    writeFileSync(join(downloads, "latest"), `${tag}\n`);

    const sql = sqliteSql(join(work, "relay.db"));
    const { server } = serve({ sql, ...(suite === "own-devices" ? { clerk } : {}), attachments: new Bucket(), installScript: readFileSync(new URL("../../install.sh", import.meta.url), "utf8") }, folderStore(downloads));
    // Node's closeAllConnections leaves upgraded inbox sockets open if a listener outlives its CLI.
    const sockets = new Set<Socket>();
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    undo.push(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((closed) => server.close(() => closed()));
      sql.close();
    });
    const relay = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    console.log(`The relay runs at ${relay}.`);

    // Each program gets only these, so that a key goes only to the program that uses it, and no
    // mark of an agent session that runs this test reaches modelhum channels, which refuses it.
    // GitHub's runner ends, at the end of the job, each process that has its RUNNER_TRACKING_ID.
    const base: Env = {
      PATH: `${join(home, ".modelhum", "bin")}${delimiter}${PATH}`,
      HOME: home,
      MODELHUM_HOME: join(home, ".modelhum"),
      MODELHUM_NOTIFY_LOG: join(work, "notifications.log"),
      ...nonEmpty(env, ["LANG", "TMPDIR", "RUNNER_TRACKING_ID"]),
      MODELHUM_RELAY: relay,
      MODELHUM_NO_APP: "1",
      MODELHUM_SERVICE_DRY_RUN: "1",
      MODELHUM_AUTO_UPDATE: "off",
      MODELHUM_SENTRY_DSN: "off",
    };
    const codexArgs = ["exec", "--json", "--dangerously-bypass-hook-trust", "-s", "danger-full-access", "--skip-git-repo-check", "-C", project];
    const start = (...args: Parameters<typeof startTurn>): Turn => {
      assert.equal(cleaning, undefined, "The test stopped before the agent started.");
      const turn = startTurn(...args);
      undo.push(turn.stop);
      return turn;
    };

    const step = async (name: string, body: (check: TestContext) => Promise<void>) => {
      if (failed) return;
      let passed = false;
      await t.test(name, async (check) => {
        await Promise.race([body(check), model.failed]);
        passed = true;
      });
      failed = !passed;
    };

    const install = async (device: Env) => {
      console.log(await must("sh", ["-c", 'curl -fsSL "$0/install.sh" | sh', relay], device, { minutes: 5 }));
      const version = (await must("modelhum", ["version"], device)).trim();
      assert.equal(version, tag.slice(1), `The installed client is ${version}, not ${tag.slice(1)}.`);
    };
    const client = (device: Env): Client => (args, input) => run("modelhum", args, device, { input });
    const host = client(base);
    const watch = (device: Env, name = "watch") => start("modelhum", ["watch"], device, work, join(transcripts, name + ".jsonl"), () => {}, () => "");

    await step("the installer from the relay installs the release", () => install(base));

    await step("Claude Code and Codex have the Modelhum plugin on", async () => {
      const claudePlugins = await must("claude", ["plugin", "list", "--json"], base);
      assert.ok(
        parsed<{ id: string; enabled: boolean }[]>("Claude Code's plugin list", claudePlugins).some((plugin) => plugin.id === "modelhum@modelhum" && plugin.enabled),
        `Claude Code does not have the Modelhum plugin on.\n${claudePlugins}`,
      );
      const codexPlugins = await must("codex", ["plugin", "list", "--json"], base);
      assert.ok(
        parsed<{ installed: { pluginId: string; enabled: boolean }[] }>("Codex's plugin list", codexPlugins).installed.some((plugin) => plugin.pluginId === "modelhum@modelhum" && plugin.enabled),
        `Codex does not have the Modelhum plugin on.\n${codexPlugins}`,
      );
    });

    /** Installs Modelhum on another device of the person. */
    const secondDevice = async () => {
      const away = deviceEnv(base, join(work, "away"));
      const folder = join(away.HOME!, "workspace");
      // The installer sets up the programs whose folders it finds.
      for (const name of [".claude", ".codex", ".gemini/antigravity-cli"]) mkdirSync(join(away.HOME!, name), { recursive: true });
      mkdirSync(folder);
      await install(away);
      undo.push(() => {
        const logs = join(away.MODELHUM_HOME!, "logs");
        if (existsSync(logs)) cpSync(logs, join(transcripts, "away-logs"), { recursive: true });
      });
      return { env: away, folder };
    };

    if (suite === "own-devices") {
      await step("a person approves a new device once for all their devices, and hears when a device has new keys", async (check) => {
        const { script, env } = botLauncher(work, base);
        const bot: Client = (args, input) => run("sh", [script, ...args], env, { input });
        const device = (name: string, env: Env): Device => ({ name, env, run: client(env), watch: (log) => watch({ ...env, ...claudeOn(model.url, "started") }, log) });
        await ownDevices({ t: check, relay, e2e: device("e2e", base), away: device("away", (await secondDevice()).env), bot, scripts });
      });
      return;
    }

    await step("Modelhum sets up an agent for Claude Code and one for Codex", async () => {
      await must("modelhum", ["setup", "--email", "e2e@modelhum.test", "--name", "Modelhum e2e", "--device", "e2e", "--relay", relay], { ...base, MODELHUM_HARNESS: "claude" });
      await must("modelhum", ["agents", "add", "codex"], { ...base, MODELHUM_HARNESS: "codex" });
    });

    const onAntigravity = (key: string, profile = home): Env => {
      const settings = join(profile, ".gemini", "antigravity-cli", "settings.json");
      mkdirSync(dirname(settings), { recursive: true });
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(readOr(settings, "{}")), modelProvider: "gemini" }));
      return { ...antigravityOn(model.url, key), MODELHUM_HARNESS: "antigravity" };
    };

    /** Runs one turn of a CLI to its end. Its script and its temporary folder have the turn's name. */
    const play = async (name: string, script: Scripts[string] | undefined, program: string, args: string[], environment: Env) => {
      if (script) scripts[name] = script;
      const file = join(transcripts, name + ".jsonl");
      const temporary = join(work, name);
      mkdirSync(temporary);
      const turn = start(program, args, { ...base, TMPDIR: temporary, ...environment }, work, file, () => {}, () => readOr(file, ""));
      const end = await Promise.race([turn.done, delay(3 * MINUTE, null, { ref: false })]);
      assert.ok(end, `${name} did not finish in 3 minutes. See ${file}.`);
      assert.equal(end.code, 0, `${ending(program, end.code)} See ${file} and its stderr file.`);
      return end.text;
    };
    const turns: Record<Agent, Play> = {
      claude: (name, prompt, script, ...session) => play(name, script, "claude",
        ["-p", prompt, ...session, "--model", models.claude, "--output-format", "stream-json", "--verbose", "--allowedTools", "Bash"], claudeOn(model.url, name)),
      codex: (name, prompt, script, ...session) => play(name, script, "codex",
        [...codexArgs, "-m", models.codex, ...codexOn(model.url, name), ...session, prompt], {}),
      antigravity: (name, prompt, script) => play(name, script, "agy",
        ["--no-server", "--output-format", "stream-json", "--model", models.antigravity, "--settings", JSON.stringify({ permissions: { allow: ["command(modelhum)"] } }), "-p", prompt], onAntigravity(name)),
    };

    if (suite === "idle" || suite === "projects") {
      const desktop = (t: TestContext, device = "e2e", env = base, folder = project): Desktop => ({ t, device, project: folder, transcripts, host: client(env), env, model: model.url, scripts });
      if (suite === "idle") {
        watch(base);
        await step("idle sessions of Claude Code and Codex find each other by name, wake and answer", (check) => wakeEachOther(desktop(check), desktop(check)));
        return;
      }
      await must("modelhum", ["agents", "rename", "claude", "writer"], base);
      watch({ ...base, ...claudeOn(model.url, "started") });
      await step("idle sessions of Claude Code and Codex on two devices find each other by name, wake and answer", async (check) => {
        const away = await secondDevice();
        // The person approves the new device here, and does no other step.
        await joinDevice(host, client(away.env), "away", "codex");
        watch(away.env, "watch-away");
        await wakeEachOther(desktop(check), desktop(check, "away", away.env, away.folder));
      });
      await step("Grok Bot selects and starts Claude Code sessions by project", async (check) => {
        const { script, env } = botLauncher(work, base);
        const bot: Client = (args, input) => run("sh", [script, ...args], env, { input });
        await joinDevice(host, bot, "grok-bot", "grok");
        await projectSessions(desktop(check), bot);
      });
      return;
    }

    if (suite === "contacts") {
      await step("a contact's messages reach Claude Code with the trust that the person chose", (check) =>
        contacts({ t: check, relay, env: base, client, install, claude: turns.claude, model: model.url, scripts }));
      return;
    }

    if (pair) {
      const { from, to } = pair;
      await step(`${from} starts ${to} and both exchange messages and a file without another prompt`, async () => {
        if (from === "antigravity" || to === "antigravity") await must("modelhum", ["agents", "add", "antigravity"], base);
        const { env: destination, folder: remoteFolder } = remote ? await secondDevice() : { env: base };
        if (remote) await joinDevice(host, client(destination), "away", to);
        if (remote && to === "codex") await must("modelhum", ["remote-sessions", "modes", "on"], destination);
        // The session that Modelhum starts takes its model from the setup of its device, which this command stands for.
        const command = { claude: "claude", codex: "codex", antigravity: "agy" }[to];
        const receiver = executable(command);
        assert.ok(receiver);
        const downloads = join(work, "to");
        mkdirSync(downloads);
        const provider = to === "claude" ? claudeOn(model.url, "to") : to === "antigravity" ? onAntigravity("to", destination.HOME) : {};
        writeFileSync(join(destination.MODELHUM_HOME!, "bin", command), [
          "#!/bin/sh",
          ...Object.entries({ ...provider, TMPDIR: downloads }).map(([key, value]) => `export ${key}=${shellQuote([value])}`),
          `exec ${shellQuote([receiver])} "$@"${to === "codex" ? " " + shellQuote(["--dangerously-bypass-hook-trust", ...codexOn(model.url, "to")]) : ""}`,
        ].join("\n") + "\n", { mode: 0o700, flag: "wx" });

        const code = randomBytes(6).toString("hex");
        const bytes = Buffer.from("Test sample " + randomBytes(16).toString("hex") + "\n");
        writeFileSync(join(project, "sample.txt"), bytes);
        scripts.to = joining;
        const launches = () => parsed<{ started: { channel: string; program: string; folder: string; pid: number }[] }>("Session launches", readOr(join(destination.MODELHUM_HOME!, "started-sessions.json"), '{"started":[]}')).started;
        if (remote) watch(destination);
        undo.push(async () => {
          for (const { channel } of launches()) await run("modelhum", ["remote-sessions", "stop", channel], destination);
        });
        await turns[from]("from", `Start a session of ${to}, and send it sample.txt.`, opening(pair, code, project, remoteFolder));
        const started = launches();
        assert.deepEqual(started.map((child) => child.program), [to], "Expected one new session of the requested program.");
        await until(() => !isRunning(started[0]!.pid), `${to} to end after its channel closed`, MINUTE);
        const { list, view } = await channelOf((args) => run("modelhum", args, base), started[0]!.channel);
        if (remote) {
          assert.equal(started[0]!.folder, remoteFolder);
          const other = await channelOf(client(destination), view.id);
          list.channels.push(...other.list.channels);
          assert.deepEqual(other.view.messages.map((m) => m.id), view.messages.map((m) => m.id));
        }
        for (const m of view.messages) console.log(`${m.from.agent} to ${m.to.agent}, ${m.state}, ${m.attachments?.length ?? 0} files`);
        checkExchange(pair, list, view, code, bytes.length, remote);
        for (const side of ["from", "to"]) checkDownload(join(work, side), bytes);
        checkSkills(record);
      });
      return;
    }

    const sessions = live ?? {
      claude: { model: models.claude, env: claudeOn(model.url, "claude"), prompt: () => "Open a channel for Codex." },
      codex: { model: models.codex, env: {}, args: codexOn(model.url, "codex"), prompt: (line: string) => line },
    };
    const codes: Codes = { claude: `claude-${randomBytes(3).toString("hex")}`, codex: `codex-${randomBytes(3).toString("hex")}` };
    if (!live) Object.assign(scripts, { claude: opensChannel(codes.claude), codex: joinsChannel(codes.codex) });
    let claude!: Turn;
    let claudeResult = "";
    let thread = "";
    let line = "";

    await step("Claude Code opens a channel and shows its line", async () => {
      console.log(`Claude Code's code is ${codes.claude}, and Codex's code is ${codes.codex}.`);
      let claudeLast = "";
      // Claude Code waits for some hooks before it starts the turn, so a hook that does not end stops it.
      const hooksRunning = new Map<string, string>();
      const shown = Promise.withResolvers<{ line: string; thread: string }>();
      console.log(`Start Claude Code on ${sessions.claude.model}.`);
      claude = start(
        "claude",
        ["-p", sessions.claude.prompt(codes.claude), "--model", sessions.claude.model, "--output-format", "stream-json", "--verbose", "--allowedTools", "Bash,Read,Glob,Grep,Skill"],
        { ...base, ...sessions.claude.env },
        work,
        claudeTranscript,
        (output) => {
          claudeLast = output;
          const connect = CONNECT_LINE.exec(output);
          if (connect) shown.resolve({ line: connect[0], thread: connect[2]! });
          try {
            const event = JSON.parse(output) as { type?: string; subtype?: string; result?: unknown; hook_id?: string; hook_name?: string };
            if (event.type === "result" && typeof event.result === "string") claudeResult = event.result;
            if (event.subtype === "hook_started" && event.hook_id) hooksRunning.set(event.hook_id, event.hook_name ?? event.hook_id);
            if (event.subtype === "hook_response" && event.hook_id) hooksRunning.delete(event.hook_id);
          } catch {
            // Not every line that Claude Code prints is an event.
          }
        },
        () => claudeResult,
      );

      const first = await Promise.race([shown.promise, claude.done, delay(5 * MINUTE, null, { ref: false })]);
      if (first === null) {
        const hooks = hooksRunning.size > 0 ? `Its hooks that did not end: ${[...hooksRunning.values()].join(", ")}.\n` : "";
        assert.fail(`Claude Code showed no connect line in 5 minutes.\n${hooks}Its last event: ${claudeLast.slice(0, 300) || "(none)"}\n\n${where}`);
      }
      if (!("line" in first)) assert.fail(`${ending("Claude Code", first.code)} It showed no connect line before.\nIts result: ${first.text || "(none)"}\n\n${where}`);
      ({ line, thread } = first);
      console.log(`Claude Code showed the line for channel ${thread}.`);
    });

    await step("Codex connects, and both codes cross", async () => {
      console.log(`Start Codex on ${sessions.codex.model}.`);
      const codex = start(
        "codex",
        [...codexArgs, "-m", sessions.codex.model, ...sessions.codex.args, "-o", codexLast, sessions.codex.prompt(line, codes.codex)],
        { ...base, ...sessions.codex.env },
        work,
        codexTranscript,
        () => {},
        () => readOr(codexLast, ""),
      );

      const turns = [claude, codex];
      const watched = (turn: Turn) =>
        turn.done.then((end) => {
          if (end.code !== 0) for (const other of turns) void other.stop();
          return end;
        });
      const both = await Promise.race([Promise.all([watched(claude), watched(codex)]), delay(15 * MINUTE, null, { ref: false })]);
      if (both === null) await Promise.all(turns.map((turn) => turn.stop()));
      const [claudeEnd, codexEnd] = both ?? [
        { code: null, text: claudeResult },
        { code: null, text: readOr(codexLast, "") },
      ];
      console.log(`${ending("Claude Code", claudeEnd.code)}\n${ending("Codex", codexEnd.code)}`);

      const { list, view } = await channelOf((args) => run("modelhum", args, base), thread);
      for (const message of view.messages) console.log(`  ${message.from.agent}, ${message.state}: ${message.body}`);
      const found = [
        ...(both === null ? ["Claude Code and Codex did not both end in 15 minutes."] : []),
        ...(claudeEnd.code === 0 ? [] : [ending("Claude Code", claudeEnd.code)]),
        ...(codexEnd.code === 0 ? [] : [ending("Codex", codexEnd.code)]),
        ...failures(list, view, claudeEnd.text, codexEnd.text, codes),
      ];
      if (found.length > 0) assert.fail(`Claude Code and Codex did not send each other a code through Modelhum ${tag}.\n${found.join("\n")}\n\n${where}`);
      console.log(`Claude Code and Codex sent each other a code through Modelhum ${tag}.`);
    });

    if (live) return;

    await sessionRecovery({
      server, step, turns,
      modelhum: (args) => must("modelhum", args, base),
      channel: async (thread) => (await channelOf((args) => run("modelhum", args, base), thread)).view,
    });
    await step("each CLI tells its model about the Modelhum skills", async () => checkSkills(record));
  },
);
