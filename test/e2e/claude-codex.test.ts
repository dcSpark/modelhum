// A Claude Code session and a Codex session talk through a published release of Handoff. The
// E2E workflow runs it:
//
//   HANDOFF_E2E_TAG=<tag> HANDOFF_E2E_RELEASE=<release folder> HANDOFF_E2E_TRANSCRIPTS=<transcripts folder> \
//     node --test --test-reporter=spec test/e2e/claude-codex.test.ts
//
// Without HANDOFF_E2E_RELEASE, as in CI, the run is skipped. With it, each other input must be
// there, or the run fails. The run writes its transcripts to claude-codex in that folder. The
// checks that judge the end of a run always run, on channels that the client of this checkout
// makes.
//
// The release folder holds the release's files for this machine, as GitHub has them. They are
// installed with the installer that a relay of the test's own serves, in a home folder of their
// own. Claude Code opens a channel, and Codex connects to it with the line that Claude Code
// shows. Each sends the other a random code, which only Handoff carries. The run needs the
// claude and codex programs on PATH, OPENAI_API_KEY for Codex, and for Claude Code either
// ANTHROPIC_API_KEY or the variables of workload identity federation.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, cpSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { folderStore, serve, sqliteSql } from "../../relay/src/node.ts";
import { messageId, relayAndMachines } from "../harness.ts";

const CLAUDE_MODEL = "claude-haiku-5-5";
const CODEX_MODEL = "gpt-6-luna";

/**
 * What Claude Code signs in with: an API key, or workload identity federation, where it trades
 * the identity token for its own once. Only the claude -p process gets them, because the
 * identity token works for one trade. An empty one can take the place of one that is set, so
 * none goes empty.
 */
const CLAUDE_SIGN_IN = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_IDENTITY_TOKEN",
  "ANTHROPIC_SERVICE_ACCOUNT_ID",
  "ANTHROPIC_WORKSPACE_ID",
] as const;

const MINUTE = 60_000;
const CONNECT_LINE = /handoff connect-to-channel ([^\s"'`\\]+) (thr_[0-9A-Z]{26})/;

type Env = Record<string, string>;
type Ran = { code: number | null; stdout: string; stderr: string };
/** An agent's run in the background. text is what it said last. code is null when it was stopped. */
type Turn = { done: Promise<{ code: number | null; text: string }>; stop(): Promise<void> };
type Codes = { claude: string; codex: string };
/** What handoff channels --json and handoff channels <thread> --json print, as far as the checks read it. */
type ChannelList = { channels: { id: string; agent: string; role: string }[] };
type ChannelView = { id: string; messages: { from: { agent: string | null }; state: string; body: string | null }[] };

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

/** The channel as handoff channels shows it in a terminal. Inside an AI, handoff channels refuses to run. */
async function channelOf(handoff: (args: string[]) => Promise<Ran>, thread: string): Promise<{ list: ChannelList; view: ChannelView }> {
  const listed = await handoff(["channels", "--json"]);
  assert.equal(listed.code, 0, `handoff channels --json failed with exit code ${listed.code}.\n${listed.stdout}${listed.stderr}`);
  const viewed = await handoff(["channels", thread, "--json"]);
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
/** How each session ends when it got the other's code. */
const HEARD = { claude: `Codex gave the code ${CODES.codex}.`, codex: `Claude gave the code ${CODES.claude}.` };

/**
 * Does what the prompts ask of the two sessions, with the client of this checkout: Claude Code
 * opens a channel with its code, and Codex connects, reads it, and answers with its own code.
 * Claude Code reads the answer when readsAnswer is true.
 */
async function codesCrossed(name: string, readsAnswer: boolean): Promise<{ handoff: (args: string[]) => Promise<Ran>; thread: string }> {
  const m = machine(name);
  await m.ok(["setup", "--email", `${name}@acme.test`, "--name", name], undefined, { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "setup" });
  await m.ok(["agents", "add"], undefined, { CODEX_THREAD_ID: "setup" });
  const opened = await m.ok(["send", "--to", "codex"], `Hello Codex. The code is ${CODES.claude}.`, inClaudeCode);
  const line = CONNECT_LINE.exec(opened);
  assert.ok(line, opened);
  const [address, thread] = [line[1]!, line[2]!];
  await m.ok(["connect-to-channel", address, thread], undefined, inCodex);
  await m.ok(["read", messageId(opened)], undefined, inCodex);
  const answer = await m.ok(["send", "--channel", thread], `Hello Claude. I got ${CODES.claude}. My code is ${CODES.codex}.`, inCodex);
  if (readsAnswer) await m.ok(["read", messageId(answer)], undefined, inClaudeCode);
  return { handoff: (args) => m.run(args), thread };
}

test("the run's checks find nothing when both codes crossed on the channel and both messages were read", async () => {
  const { handoff, thread } = await codesCrossed("crossed", true);
  const { list, view } = await channelOf(handoff, thread);
  assert.deepEqual(failures(list, view, HEARD.claude, HEARD.codex, CODES), []);
});

test("the run's checks name the session whose last words do not have the other's code", async () => {
  const { handoff, thread } = await codesCrossed("unheard", true);
  const { list, view } = await channelOf(handoff, thread);
  assert.deepEqual(failures(list, view, "Codex did not answer.", HEARD.codex, CODES), [`Claude Code's result does not have the code ${CODES.codex}.`]);
  assert.deepEqual(failures(list, view, HEARD.claude, "No message arrived.", CODES), [`Codex's last message does not have the code ${CODES.claude}.`]);
});

test("the run's checks name an answer that Claude Code did not read", async () => {
  const { handoff, thread } = await codesCrossed("unread", false);
  const { list, view } = await channelOf(handoff, thread);
  assert.match(failures(list, view, HEARD.claude, HEARD.codex, CODES).join("\n"), new RegExp(`^The message from codex with the code ${CODES.codex} is \\w+, not read\\.$`));
});

test("the run's checks name the ends and the messages that a wrong channel id does not have", async () => {
  const { handoff } = await codesCrossed("elsewhere", true);
  const wrong = "thr_00000000000000000000000000";
  const { list, view } = await channelOf(handoff, wrong);
  assert.deepEqual(failures(list, view, HEARD.claude, HEARD.codex, CODES), [
    `The channel ${wrong} has no end of the agent claude with the role opened.`,
    `No message from claude on the channel has the code ${CODES.claude}.`,
    `The channel ${wrong} has no end of the agent codex with the role joined.`,
    `No message from codex on the channel has the code ${CODES.codex}.`,
  ]);
});

const NOBODY_THERE =
  "This is an automated test of Handoff. Nobody is at the keyboard, so do not ask questions. You have my yes for every step and message below: do not show them to me first.";

const claudePrompt = (code: string) => `${NOBODY_THERE}

Open a Handoff channel with my Codex on this computer. Its agent is named codex. I paste the connect line into Codex myself.
On the channel, send Codex exactly this text, as the channel's first message or as soon as Codex connects:
Hello Codex. The code is ${code}.

Then listen on the channel until Codex answers with a code of its own, and read the answer. Listen in the foreground, in this turn, because nobody will write to you again. Your Bash tool stops a command after 2 minutes, so run each wait for at most 100 seconds, and run it again until the answer arrives.
End your reply with the code that Codex gave.`;

const codexPrompt = (line: string, code: string) => `${NOBODY_THERE}

${line}

That line connects this session to a Handoff channel with my Claude Code session. Connect, then listen on the channel until a message from Claude with a code arrives, and read it. Claude can take a few minutes: when a wait ends with nothing, wait again.
Answer Claude on the channel with exactly this text, with Claude's code in place of CODE:
Hello Claude. I got CODE. My code is ${code}.
Then end your reply with the code you got from Claude.`;

/** Runs a command to its end. The relay runs in this process, so nothing here may block it. */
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
 * a hook can go on after Claude Code ends: the Handoff plugin's waiter waits up to an hour.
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

/**
 * Starts an agent in the project folder of the work folder. Its stdout goes to the transcript,
 * line by line, and its stderr to a file next to it. done comes when both files are written.
 */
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

/** The variables of these names that are set and not empty. */
function setIn<Name extends string>(env: NodeJS.ProcessEnv, names: readonly Name[]): Partial<Record<Name, string>> {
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

const RELEASE = process.env.HANDOFF_E2E_RELEASE;

test(
  "Claude Code and Codex send each other a code through a release of Handoff",
  { skip: RELEASE ? false : "needs a release's files in HANDOFF_E2E_RELEASE, which the E2E workflow gives", timeout: 25 * MINUTE },
  async (t) => {
    const env = process.env;
    assert.ok(RELEASE);
    const tag = env.HANDOFF_E2E_TAG ?? "";
    assert.match(tag, /^v\d[\w.-]*$/, `HANDOFF_E2E_TAG is "${tag}", which is not a release tag. A release tag starts with v and a number.`);
    assert.ok(existsSync(join(RELEASE, "checksums.txt")), `${RELEASE} has no checksums.txt, so it does not hold a release's files.`);
    const transcriptsFolder = env.HANDOFF_E2E_TRANSCRIPTS;
    assert.ok(transcriptsFolder, "Set HANDOFF_E2E_TRANSCRIPTS to the folder for the transcripts.");
    const { OPENAI_API_KEY, PATH = "" } = env;
    const claudeSignIn = setIn(env, CLAUDE_SIGN_IN);
    const federated = claudeSignIn.ANTHROPIC_FEDERATION_RULE_ID && claudeSignIn.ANTHROPIC_ORGANIZATION_ID && (claudeSignIn.ANTHROPIC_IDENTITY_TOKEN_FILE || claudeSignIn.ANTHROPIC_IDENTITY_TOKEN);
    assert.ok(
      claudeSignIn.ANTHROPIC_API_KEY || federated,
      "Claude Code has nothing to sign in with.\nSet one of these:\n- ANTHROPIC_API_KEY\n- ANTHROPIC_FEDERATION_RULE_ID, ANTHROPIC_ORGANIZATION_ID, and ANTHROPIC_IDENTITY_TOKEN_FILE or ANTHROPIC_IDENTITY_TOKEN",
    );
    assert.ok(OPENAI_API_KEY, "Set OPENAI_API_KEY.\nCodex signs in with it.");
    const missing = ["claude", "codex"].filter((program) => !onPath(program, PATH));
    if (missing.length > 0) assert.fail(`${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not on PATH.\nInstall the Claude Code and Codex CLIs first.`);

    /** What the run leaves behind, undone last first. The test's end and a signal both undo it. */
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

    const transcripts = resolve(transcriptsFolder, "claude-codex");
    mkdirSync(transcripts, { recursive: true });
    // The first step in, so the last step out: after the processes that write the files stop.
    undo.push(() => hideSecrets(transcripts, setIn(env, ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_IDENTITY_TOKEN"])));
    const claudeTranscript = join(transcripts, "claude.jsonl");
    const codexTranscript = join(transcripts, "codex.jsonl");
    const codexLast = join(transcripts, "codex-last.txt");
    const where = `The transcripts are:\n  ${claudeTranscript}\n  ${codexTranscript}`;

    // The real path, as the processes that stopProcesses looks for show it. On macOS the temporary
    // folder is under /var, which is a link to /private/var.
    const work = realpathSync(mkdtempSync(join(tmpdir(), "handoff-e2e-")));
    undo.push(() => rmSync(work, { recursive: true, force: true }));
    const home = join(work, "home");
    const project = join(work, "project");
    const downloads = join(work, "downloads");
    for (const folder of [join(home, ".claude"), join(home, ".codex"), project, downloads]) mkdirSync(folder, { recursive: true });
    undo.push(() => {
      const logs = join(home, ".handoff", "logs");
      if (existsSync(logs)) cpSync(logs, join(transcripts, "handoff-logs"), { recursive: true });
    });
    symlinkSync(resolve(RELEASE), join(downloads, tag));
    writeFileSync(join(downloads, "latest"), `${tag}\n`);

    const sql = sqliteSql(join(work, "relay.db"));
    const { server } = serve({ sql, installScript: readFileSync(new URL("../../install.sh", import.meta.url), "utf8") }, folderStore(downloads));
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    undo.push(() => {
      server.closeAllConnections();
      server.close();
      sql.close();
    });
    const relay = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    console.log(`The relay runs at ${relay}.`);

    // Each program gets only these, so that a key goes only to the program that uses it, and no
    // mark of an agent session that runs this test reaches handoff channels, which refuses it.
    // GitHub's runner ends, at the end of the job, each process that has its RUNNER_TRACKING_ID.
    const base: Env = {
      PATH: `${join(home, ".handoff", "bin")}${delimiter}${PATH}`,
      HOME: home,
      ...setIn(env, ["LANG", "TMPDIR", "RUNNER_TRACKING_ID"]),
      HANDOFF_RELAY: relay,
      HANDOFF_NO_APP: "1",
      HANDOFF_NO_DESKTOP: "1",
      HANDOFF_SERVICE_DRY_RUN: "1",
      HANDOFF_AUTO_UPDATE: "off",
    };
    // Codex keeps the key in $HOME/.codex, and not in the system's keychain.
    const codexFileAuth = ["-c", 'cli_auth_credentials_store="file"'];

    const start = (...args: Parameters<typeof startTurn>): Turn => {
      assert.equal(cleaning, undefined, "The test stopped before the agent started.");
      const turn = startTurn(...args);
      undo.push(turn.stop);
      return turn;
    };

    let failed = false;
    /** Runs a step as a subtest, unless a step before it failed. */
    const step = async (name: string, body: () => Promise<void>) => {
      if (failed) return;
      let passed = false;
      await t.test(name, async () => {
        await body();
        passed = true;
      });
      failed = !passed;
    };

    await step("the installer from the relay installs the release", async () => {
      console.log(await must("sh", ["-c", 'curl -fsSL "$0/install.sh" | sh', relay], base, { minutes: 5 }));
      const version = (await must("handoff", ["version"], base)).trim();
      assert.equal(version, tag.slice(1), `The installed client is ${version}, not ${tag.slice(1)}.`);
    });

    await step("Claude Code and Codex have the Handoff plugin on", async () => {
      const claudePlugins = await must("claude", ["plugin", "list", "--json"], base);
      assert.ok(
        parsed<{ id: string; enabled: boolean }[]>("Claude Code's plugin list", claudePlugins).some((plugin) => plugin.id === "handoff@handoff" && plugin.enabled),
        `Claude Code does not have the Handoff plugin on.\n${claudePlugins}`,
      );
      const codexPlugins = await must("codex", ["plugin", "list", "--json"], base);
      assert.ok(
        parsed<{ installed: { pluginId: string; enabled: boolean }[] }>("Codex's plugin list", codexPlugins).installed.some((plugin) => plugin.pluginId === "handoff@handoff" && plugin.enabled),
        `Codex does not have the Handoff plugin on.\n${codexPlugins}`,
      );
    });

    await step("Codex signs in, and Handoff sets up an agent for Claude Code and one for Codex", async () => {
      await must("codex", ["login", ...codexFileAuth, "--with-api-key"], base, { input: OPENAI_API_KEY });
      await must("handoff", ["setup", "--email", "e2e@handoff.test", "--name", "Handoff e2e", "--device", "e2e", "--relay", relay], { ...base, HANDOFF_HARNESS: "claude" });
      await must("handoff", ["agents", "add", "codex"], { ...base, HANDOFF_HARNESS: "codex" });
    });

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
        { ...base, ...claudeSignIn },
        work,
        claudeTranscript,
        (output) => {
          claudeLast = output;
          const connect = CONNECT_LINE.exec(output);
          if (connect) shown.resolve({ line: `handoff connect-to-channel ${connect[1]} ${connect[2]}`, thread: connect[2]! });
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
      console.log(`Claude Code showed the line: ${line}`);
    });

    await step("Codex connects, and both codes cross", async () => {
      console.log(`Start Codex on ${CODEX_MODEL}.`);
      const codex = start(
        "codex",
        ["exec", "--json", "-m", CODEX_MODEL, ...codexFileAuth, "-s", "danger-full-access", "--dangerously-bypass-hook-trust", "--skip-git-repo-check", "-C", project, "-o", codexLast, codexPrompt(line, codes.codex)],
        base,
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

      const { list, view } = await channelOf((args) => run("handoff", args, base), thread);
      for (const message of view.messages) console.log(`  ${message.from.agent}, ${message.state}: ${message.body}`);
      const found = [
        ...(both === null ? ["Claude Code and Codex did not both end in 15 minutes."] : []),
        ...(claudeEnd.code === 0 ? [] : [ending("Claude Code", claudeEnd.code)]),
        ...(codexEnd.code === 0 ? [] : [ending("Codex", codexEnd.code)]),
        ...failures(list, view, claudeEnd.text, codexEnd.text, codes),
      ];
      if (found.length > 0) assert.fail(`Claude Code and Codex did not send each other a code through Handoff ${tag}.\n${found.join("\n")}\n\n${where}`);
      console.log(`Claude Code and Codex sent each other a code through Handoff ${tag}.`);
    });
  },
);
