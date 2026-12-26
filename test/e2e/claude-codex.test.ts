// A Claude Code session and a Codex session talk through a published release of Modelhum. The
// E2E workflow runs it:
//
//   MODELHUM_E2E_TAG=<tag> MODELHUM_E2E_RELEASE=<release folder> MODELHUM_E2E_TRANSCRIPTS=<transcripts folder> \
//     node --test --test-reporter=spec test/e2e/claude-codex.test.ts
//
// Without MODELHUM_E2E_RELEASE, as in CI, the run is skipped. With it, each other input must be
// there, or the run fails. MODELHUM_E2E_SUITE selects recovery, idle sessions, projects, own devices or one directed pair. The
// checks that judge the end of a run always run, on channels that the client of this checkout
// makes.
//
// The release folder holds the release's files for this machine, as GitHub has them. They are
// installed with the installer that a relay of the test's own serves, in a home folder of their
// own. Claude Code opens a channel, and Codex connects to it with the line that Claude Code
// shows. Each sends the other a random code, which only Modelhum carries. The run needs the
// claude, codex, agy and litellm programs on PATH and OPENROUTER_API_KEY.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, cpSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { folderStore, serve, sqliteSql } from "../../relay/src/node.ts";
import { messageId, relayAndMachines, until } from "../harness.ts";
import { Bucket } from "../attachment-bucket.ts";
import { onPath as executable } from "../../plugins/commands.ts";
import { shellQuote } from "../../client/src/notices.ts";
import { checkDownload, checkExchange, models, pairFor, pairPrompt, type ChannelList, type ChannelView } from "./directed-pair.ts";
import { idleSessions } from "./desktop.ts";
import { projectSessions } from "./projects.ts";
import { ownDevices } from "./own-devices.ts";
import { clerk } from "../fake-clerk.ts";
import { botLauncher, deviceEnv, joinDevice, type Client, type Env, type Result as Ran } from "./devices.ts";
import { sessionRecovery } from "./session-recovery.ts";

const { claude: CLAUDE_MODEL, codex: CODEX_MODEL } = models;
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

const NOBODY_THERE =
  "This is an automated test of Modelhum. Nobody is at the keyboard, so do not ask questions. You have my yes for every step and message below: do not show them to me first.";

const claudePrompt = (code: string) => `${NOBODY_THERE}

Run modelhum create-channel-here to open a channel with my Codex on this computer. Its agent is named codex. I paste the connect line into Codex myself.
If the line has --join, use modelhum channel members <channel-id> every few seconds until Codex joins. Joining with --join sends no message. Send the first message only when Codex is a member.
On the channel, send Codex exactly this text, as the channel's first message or as soon as Codex connects:
Hello Codex. The code is ${code}.

Then listen on the channel until Codex answers with a code of its own, and read the answer. Listen in the foreground, in this turn, because nobody will write to you again. Your Bash tool stops a command after 2 minutes, so run each wait for at most 100 seconds, and run it again until the answer arrives.
End your reply with the code that Codex gave.`;

const codexPrompt = (line: string, code: string) => `${NOBODY_THERE}

${line}

That line connects this session to a Modelhum channel with my Claude Code session. Connect, then listen on the channel until a message from Claude with a code arrives, and read it. Claude can take a few minutes: when a wait ends with nothing, wait again.
Answer Claude on the channel with exactly this text, with Claude's code in place of CODE:
Hello Claude. I got CODE. My code is ${code}.
Then end your reply with the code you got from Claude.`;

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

/**
 * Puts <NAME> in place of each secret's value in every file under the folder, because the
 * workflow publishes the transcripts and Claude Code's Bash tool can see its API key. Latin-1
 * keeps each byte that is not part of a key as it was.
 */
function hideSecrets(folder: string, secrets: Partial<Env>): void {
  const values = Object.entries(secrets).filter((entry): entry is [string, string] => (entry[1]?.length ?? 0) >= 8);
  for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
    const file = join(folder, name);
    if (!lstatSync(file).isFile()) continue;
    const text = readFileSync(file, "latin1");
    const hidden = values.reduce((result, [secret, value]) => result.replaceAll(value, `<${secret}>`), text);
    if (hidden !== text) writeFileSync(file, hidden, "latin1");
  }
}

const readOr = (file: string, otherwise: string) => (existsSync(file) ? readFileSync(file, "utf8") : otherwise);
const ending = (name: string, code: number | null) => `${name} ${code === null ? "was stopped" : `ended with exit code ${code}`}.`;

const RELEASE = process.env.MODELHUM_E2E_RELEASE;
const suite = process.env.MODELHUM_E2E_SUITE ?? "recovery";

test(
  `Live agents test Modelhum (${suite})`,
  { skip: RELEASE ? false : "needs a release's files in MODELHUM_E2E_RELEASE, which the E2E workflow gives", timeout: 35 * MINUTE },
  async (t) => {
    const env = process.env;
    const remote = suite.startsWith("remote-");
    const pair = ["recovery", "idle", "projects", "own-devices"].includes(suite) ? undefined : pairFor(suite.replace(/^remote-/, ""));
    assert.ok(RELEASE);
    const tag = env.MODELHUM_E2E_TAG ?? "";
    assert.match(tag, /^v\d[\w.-]*$/, `MODELHUM_E2E_TAG is "${tag}", which is not a release tag. A release tag starts with v and a number.`);
    assert.ok(existsSync(join(RELEASE, "checksums.txt")), `${RELEASE} has no checksums.txt, so it does not hold a release's files.`);
    const transcriptsFolder = env.MODELHUM_E2E_TRANSCRIPTS;
    assert.ok(transcriptsFolder, "Set MODELHUM_E2E_TRANSCRIPTS to the folder for the transcripts.");
    const { OPENROUTER_API_KEY, PATH = "" } = env;
    assert.ok(OPENROUTER_API_KEY, "Set OPENROUTER_API_KEY.");
    const missing = ["claude", "codex", "agy", "litellm"].filter((program) => !onPath(program, PATH));
    assert.deepEqual(missing, [], `Install the missing programs on PATH: ${missing.join(", ")}.`);
    const adapterKey = "sk-" + randomBytes(24).toString("hex");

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
    t.after(cleanUp);
    // When node --test is stopped, it stops this file's process with SIGTERM.
    for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.once(signal, () => void cleanUp().finally(() => process.exit(code)));

    const transcripts = resolve(transcriptsFolder, suite === "recovery" ? "claude-codex" : suite);
    mkdirSync(transcripts, { recursive: true });
    // The first step in, so the last step out: after the processes that write the files stop.
    undo.push(() => hideSecrets(transcripts, { OPENROUTER_API_KEY, LITELLM_MASTER_KEY: adapterKey }));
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
      MODELHUM_NO_DESKTOP: "1",
      MODELHUM_SERVICE_DRY_RUN: "1",
      MODELHUM_AUTO_UPDATE: "off",
      MODELHUM_SENTRY_DSN: "off",
    };
    const claudeProvider = {
      ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
      ANTHROPIC_AUTH_TOKEN: OPENROUTER_API_KEY,
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: CLAUDE_MODEL,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    const claudeEnv = { ...base, ...claudeProvider };
    const codexEnv = { ...base, OPENROUTER_API_KEY };
    const codexProvider = [
      "--json", "--dangerously-bypass-hook-trust", "-c", 'model_provider="openrouter"',
      "-c", 'model_providers.openrouter={name="OpenRouter",base_url="https://openrouter.ai/api/v1",env_key="OPENROUTER_API_KEY",wire_api="responses"}',
      "-c", 'shell_environment_policy.exclude=["OPENROUTER_API_KEY"]',
    ];

    const codexArgs = ["exec", ...codexProvider, "-m", CODEX_MODEL, "-s", "danger-full-access", "--skip-git-repo-check", "-C", project];
    const agyOutput = ["--no-server", "--output-format", "stream-json"];
    const agyArgs = [...agyOutput, "--model", models.antigravity, "--settings", JSON.stringify({ permissions: { allow: ["command(modelhum)"] } })];

    const start = (...args: Parameters<typeof startTurn>): Turn => {
      assert.equal(cleaning, undefined, "The test stopped before the agent started.");
      const turn = startTurn(...args);
      undo.push(turn.stop);
      return turn;
    };

    let failed = false;
    const step = async (name: string, body: (check: TestContext) => Promise<void>) => {
      if (failed) return;
      let passed = false;
      await t.test(name, async (check) => {
        await body(check);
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

    if (suite === "own-devices") {
      await step("the person's own devices need one approval, and say when a device has new keys", async (check) => {
        const { script, env } = botLauncher(work, base);
        const bot: Client = (args, input) => run("sh", [script, ...args], env, { input });
        await ownDevices({ t: check, relay, host, bot, env: base, watch: (name) => watch({ ...claudeEnv, ANTHROPIC_MODEL: CLAUDE_MODEL }, name) });
      });
      return;
    }

    await step("Modelhum sets up an agent for Claude Code and one for Codex", async () => {
      await must("modelhum", ["setup", "--email", "e2e@modelhum.test", "--name", "Modelhum e2e", "--device", "e2e", "--relay", relay], { ...base, MODELHUM_HARNESS: "claude" });
      await must("modelhum", ["agents", "add", "codex"], { ...base, MODELHUM_HARNESS: "codex" });
    });

    const antigravityEnv = async (profile = home) => {
      const config = join(import.meta.dirname, "gemini.yaml");
      const adapter = start("litellm", ["--config", config, "--host", "127.0.0.1", "--port", "0"], {
        ...base, OPENROUTER_API_KEY, LITELLM_MASTER_KEY: adapterKey, LITELLM_LOCAL_MODEL_COST_MAP: "True", LITELLM_TELEMETRY: "False",
      }, work, join(transcripts, "adapter.jsonl"), () => {}, () => "");
      const url = await Promise.race([
        until(() => /Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/.exec(readOr(join(transcripts, "adapter.stderr.txt"), ""))?.[1], "the Gemini adapter", MINUTE),
        adapter.done.then(() => assert.fail("The Gemini adapter stopped. See adapter.stderr.txt.")),
      ]);
      const configDir = join(profile, ".gemini", "antigravity-cli");
      mkdirSync(configDir, { recursive: true });
      const settings = join(configDir, "settings.json");
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(readOr(settings, "{}")), modelProvider: "gemini" }));
      return { MODELHUM_HARNESS: "antigravity", GEMINI_API_KEY: adapterKey, GOOGLE_GEMINI_BASE_URL: url };
    };

    const play = async (name: string, program: string, args: string[], environment: Env, minutes = 3) => {
      const file = join(transcripts, name + ".jsonl");
      const turn = start(program, args, environment, work, file, () => {}, () => readOr(file, ""));
      const end = await Promise.race([turn.done, delay(minutes * MINUTE, null, { ref: false })]);
      assert.ok(end, `${name} did not finish in ${minutes} minutes. See ${file}.`);
      assert.equal(end.code, 0, `${ending(program, end.code)} See ${file} and its stderr file.`);
      return end.text;
    };

    if (suite === "idle" || suite === "projects") {
      const name = suite === "idle" ? "idle desktop sessions wake and answer in both directions" : "Grok Bot selects and starts Claude Code sessions by project";
      await step(name, async (check) => {
        const context = { t: check, project, transcripts, host, claude: claudeEnv, codex: codexEnv, codexConfig: codexProvider.slice(2) };
        if (suite === "idle") {
          watch(base);
          await idleSessions(context);
          return;
        }
        const { script, env } = botLauncher(work, base);
        const bot: Client = (args, input) => run("sh", [script, ...args], env, { input });
        await joinDevice(host, bot, "grok-bot", "grok");
        await must("modelhum", ["agents", "rename", "claude", "writer"], base);
        watch({ ...claudeEnv, ANTHROPIC_MODEL: CLAUDE_MODEL });
        await projectSessions(context, bot);
      });
      return;
    }

    if (pair) {
      const { from, to } = pair;
      await step(`${from} starts ${to} and both exchange messages and a file without another prompt`, async () => {
        if (from === "antigravity" || to === "antigravity") await must("modelhum", ["agents", "add", "antigravity"], base);
        const destination = remote ? deviceEnv(base, join(work, "away")) : base;
        const remoteFolder = remote ? join(destination.HOME!, "workspace") : undefined;
        if (remoteFolder) {
          for (const folder of [remoteFolder, join(destination.HOME!, ".claude"), join(destination.HOME!, ".codex")]) mkdirSync(folder, { recursive: true });
          await install(destination);
          await joinDevice(host, client(destination), "away", to);
          if (to === "codex") await must("modelhum", ["remote-sessions", "modes", "on"], destination);
          undo.push(() => {
            const logs = join(destination.MODELHUM_HOME!, "logs");
            if (existsSync(logs)) cpSync(logs, join(transcripts, "away-logs"), { recursive: true });
          });
        }
        const providers = {
          codex: { OPENROUTER_API_KEY },
          claude: claudeProvider,
          antigravity: from === "antigravity" || to === "antigravity" ? await antigravityEnv(to === "antigravity" ? destination.HOME : home) : {},
        };
        const command = { claude: "claude", codex: "codex", antigravity: "agy" };
        const receiver = executable(command[to]);
        assert.ok(receiver);
        const outgoing = join(work, "outgoing");
        const incoming = join(work, "incoming");
        for (const folder of [outgoing, incoming]) mkdirSync(folder);
        // Shell tools can filter the parent's API key. Configure the new CLI at launch, outside the project and the transcripts.
        const launcher = join(destination.MODELHUM_HOME!, "bin", command[to]);
        const output = { claude: ["--output-format", "stream-json", "--verbose"], codex: codexProvider, antigravity: agyOutput };
        writeFileSync(launcher, [
          "#!/bin/sh", "set -eu",
          "unset OPENROUTER_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL GEMINI_API_KEY GOOGLE_GEMINI_BASE_URL",
          ...Object.entries({ ...providers[to], TMPDIR: incoming }).map(([key, value]) => `export ${key}=${shellQuote([value])}`),
          ...(to === "codex" ? ['test "$1" = exec', "shift"] : []),
          `exec ${shellQuote([receiver, ...(to === "codex" ? ["exec"] : []), ...output[to]])} "$@"`,
        ].join("\n") + "\n", { mode: 0o700, flag: "wx" });

        const code = randomBytes(6).toString("hex");
        const bytes = Buffer.from("Test sample " + randomBytes(16).toString("hex") + "\n");
        writeFileSync(join(project, "sample.txt"), bytes);
        const prompt = pairPrompt(pair, code, project, remoteFolder);
        const args = {
          claude: ["-p", prompt, "--model", CLAUDE_MODEL, ...output.claude, "--allowedTools", "Bash"],
          codex: [...codexArgs, prompt],
          antigravity: [...agyArgs, "-p", prompt],
        };
        const launches = () => parsed<{ started: { channel: string; program: string; folder: string }[] }>("Session launches", readOr(join(destination.MODELHUM_HOME!, "started-sessions.json"), '{"started":[]}')).started;
        if (remote) watch(destination);
        undo.push(async () => {
          for (const { channel } of launches()) await run("modelhum", ["remote-sessions", "stop", channel], destination);
        });
        await play(from, command[from], args[from], { ...base, ...providers[from], TMPDIR: outgoing }, 6);
        const started = launches();
        assert.deepEqual(started.map((child) => child.program), [to], "Expected one new session of the requested program.");
        const { list, view } = await channelOf((args) => run("modelhum", args, base), started[0]!.channel);
        if (remote) {
          assert.equal(started[0]!.folder, remoteFolder);
          const other = await channelOf(client(destination), view.id);
          list.channels.push(...other.list.channels);
          assert.deepEqual(other.view.messages.map((m) => m.id), view.messages.map((m) => m.id));
        }
        for (const m of view.messages) console.log(`${m.from.agent} to ${m.to.agent}, ${m.state}, ${m.attachments?.length ?? 0} files`);
        checkExchange(pair, list, view, code, bytes.length, remote);
        checkDownload(incoming, bytes);
        checkDownload(outgoing, bytes);
        await must("modelhum", ["close-channel", view.id], base);
      });
      return;
    }

    const codes: Codes = { claude: `claude-${randomBytes(3).toString("hex")}`, codex: `codex-${randomBytes(3).toString("hex")}` };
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
      console.log(`Start Claude Code on ${CLAUDE_MODEL}.`);
      claude = start(
        "claude",
        ["-p", claudePrompt(codes.claude), "--model", CLAUDE_MODEL, "--output-format", "stream-json", "--verbose", "--allowedTools", "Bash,Read,Glob,Grep,Skill"],
        claudeEnv,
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
      console.log(`Start Codex on ${CODEX_MODEL}.`);
      const codex = start(
        "codex",
        [...codexArgs, "-o", codexLast, codexPrompt(line, codes.codex)],
        codexEnv,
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

    await sessionRecovery({
      server, project, step,
      modelhum: (args) => must("modelhum", args, base),
      channel: async (thread) => (await channelOf((args) => run("modelhum", args, base), thread)).view,
      codex: (name, prompt, session) => play(name, "codex", [...codexArgs, ...(session ? ["resume", session] : []), prompt], codexEnv),
      claude: (name, prompt, session) => play(name, "claude", [
        "-p", prompt, "--model", CLAUDE_MODEL, "--output-format", "stream-json", "--verbose", "--include-hook-events",
        "--allowedTools", "Bash", ...(session ? ["--resume", session] : []),
      ], claudeEnv),
      antigravity: async (prompt) => play("antigravity", "agy", [...agyArgs, "-p", prompt], { ...base, ...await antigravityEnv() }),
    });
  },
);
