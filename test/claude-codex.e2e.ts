// A Claude Code session and a Codex session talk through a published release of Handoff:
//
//   node test/claude-codex.e2e.ts <tag> <release folder> <transcripts folder>
//
// The release folder holds the release's files for this machine, as GitHub has them. They are
// installed with the installer that a relay of this script's own serves, in a home folder of
// their own. Claude Code opens a channel, and Codex connects to it with the line that Claude
// Code shows. Each sends the other a random code, which only Handoff carries. It needs the
// claude and codex programs on PATH, OPENAI_API_KEY for Codex, and for Claude Code either
// ANTHROPIC_API_KEY or the variables of workload identity federation. The E2E workflow runs it.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, cpSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { folderStore, serve, sqliteSql } from "../relay/src/node.ts";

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
type Turn = { done: Promise<{ code: number | null; text: string }>; kill(): void };
type Codes = { claude: string; codex: string };
/** What handoff channels --json and handoff channels <thread> --json print, as far as the checks read it. */
type ChannelList = { channels: { id: string; agent: string; role: string }[] };
type ChannelView = { id: string; messages: { from: { agent: string | null }; state: string; body: string | null }[] };

/** A problem that ends the run, with what to say. */
class Stop extends Error {}

/** Every claim of the test that does not hold. */
export function failures(list: ChannelList, view: ChannelView, claudeText: string, codexText: string, codes: Codes): string[] {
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

/** What the run leaves behind, undone last first. The run's end and a signal both undo it. */
const undo: (() => void)[] = [];
function cleanUp(): void {
  for (let step = undo.pop(); step; step = undo.pop()) {
    try {
      step();
    } catch (e) {
      console.error(`Clean-up failed: ${e instanceof Error ? e.message : e}`);
    }
  }
}

const sleep = (ms: number) => new Promise<null>((done) => setTimeout(done, ms, null).unref());

/** Runs a command to its end. The relay runs in this process, so nothing here may block it. */
function run(command: string, args: string[], env: Env, options: { input?: string; minutes?: number } = {}): Promise<Ran> {
  return new Promise((done, failed) => {
    const child = spawn(command, args, { env, timeout: (options.minutes ?? 2) * MINUTE, killSignal: "SIGKILL" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (e) => failed(new Stop(`${command} did not start: ${e.message}`)));
    child.on("close", (code) => done({ code, stdout, stderr }));
    child.stdin.end(options.input ?? "");
  });
}

async function must(what: string, command: string, args: string[], env: Env, options?: Parameters<typeof run>[3]): Promise<string> {
  console.log(what);
  const ran = await run(command, args, env, options);
  if (ran.code !== 0) throw new Stop(`${what} failed with exit code ${ran.code}.\n${ran.stdout}${ran.stderr}`);
  return ran.stdout;
}

function parsed<T>(what: string, text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Stop(`${what} is not JSON:\n${text}`);
  }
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
    } catch {
      // It ended meanwhile.
    }
  }
}

/**
 * Starts an agent in the project folder of the work folder. Its stdout goes to the transcript,
 * line by line, and its stderr to a file next to it.
 */
function startTurn(command: string, args: string[], env: Env, work: string, transcript: string, onLine: (line: string) => void, lastText: () => string): Turn {
  const out = createWriteStream(transcript);
  const child = spawn(command, args, { env, cwd: join(work, "project"), stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.pipe(createWriteStream(transcript.replace(/\.jsonl$/, ".stderr.txt")));
  createInterface({ input: child.stdout }).on("line", (line) => {
    out.write(`${line}\n`);
    onLine(line);
  });
  const done = new Promise<{ code: number | null; text: string }>((ended) => {
    child.on("error", (e) => out.end(() => ended({ code: null, text: e.message })));
    child.on("close", (code) => out.end(() => ended({ code, text: lastText() })));
  });
  // A pid that ended can belong to another process by now.
  const running = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  return { done, kill: () => stopProcesses(running() ? [child.pid!] : [], work) };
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

async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const [tag, releaseFolder, transcriptsFolder] = argv;
  if (argv.length !== 3 || !tag || !releaseFolder || !transcriptsFolder) {
    throw new Stop("usage: node test/claude-codex.e2e.ts <tag> <release folder> <transcripts folder>");
  }
  if (!/^v\d[\w.-]*$/.test(tag)) throw new Stop(`${tag} is not a release tag. A release tag starts with v and a number.`);
  if (!existsSync(join(releaseFolder, "checksums.txt"))) throw new Stop(`${releaseFolder} has no checksums.txt, so it does not hold a release's files.`);
  const { OPENAI_API_KEY, PATH = "" } = env;
  const claudeSignIn = setIn(env, CLAUDE_SIGN_IN);
  const federated = claudeSignIn.ANTHROPIC_FEDERATION_RULE_ID && claudeSignIn.ANTHROPIC_ORGANIZATION_ID && (claudeSignIn.ANTHROPIC_IDENTITY_TOKEN_FILE || claudeSignIn.ANTHROPIC_IDENTITY_TOKEN);
  if (!claudeSignIn.ANTHROPIC_API_KEY && !federated) {
    throw new Stop(
      "Claude Code has nothing to sign in with.\nSet one of these:\n- ANTHROPIC_API_KEY\n- ANTHROPIC_FEDERATION_RULE_ID, ANTHROPIC_ORGANIZATION_ID, and ANTHROPIC_IDENTITY_TOKEN_FILE or ANTHROPIC_IDENTITY_TOKEN",
    );
  }
  if (!OPENAI_API_KEY) throw new Stop("Set OPENAI_API_KEY.\nCodex signs in with it.");
  const missing = ["claude", "codex"].filter((program) => !onPath(program, PATH));
  if (missing.length > 0) throw new Stop(`${missing.join(" and ")} is not on PATH.\nInstall the Claude Code and Codex CLIs first.`);

  const transcripts = resolve(transcriptsFolder);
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
  symlinkSync(resolve(releaseFolder), join(downloads, tag));
  writeFileSync(join(downloads, "latest"), `${tag}\n`);

  const sql = sqliteSql(join(work, "relay.db"));
  const { server } = serve({ sql, installScript: readFileSync(new URL("../install.sh", import.meta.url), "utf8") }, folderStore(downloads));
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  undo.push(() => {
    server.closeAllConnections();
    server.close();
    sql.close();
  });
  const relay = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  console.log(`The relay runs at ${relay}.`);

  // Each program gets only these, so that a key goes only to the program that uses it, and no
  // mark of an agent session that runs this script reaches handoff channels, which refuses it.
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

  console.log(await must("Install Handoff with the relay's installer.", "sh", ["-c", 'curl -fsSL "$0/install.sh" | sh', relay], base, { minutes: 5 }));
  const version = (await must("Check the client's version.", "handoff", ["version"], base)).trim();
  if (version !== tag.slice(1)) throw new Stop(`The installed client is ${version}, not ${tag.slice(1)}.`);
  const claudePlugins = await must("List Claude Code's plugins.", "claude", ["plugin", "list", "--json"], base);
  if (!parsed<{ id: string; enabled: boolean }[]>("Claude Code's plugin list", claudePlugins).some((plugin) => plugin.id === "handoff@handoff" && plugin.enabled)) {
    throw new Stop(`Claude Code does not have the Handoff plugin on.\n${claudePlugins}`);
  }
  const codexPlugins = await must("List Codex's plugins.", "codex", ["plugin", "list", "--json"], base);
  if (!parsed<{ installed: { pluginId: string; enabled: boolean }[] }>("Codex's plugin list", codexPlugins).installed.some((plugin) => plugin.pluginId === "handoff@handoff" && plugin.enabled)) {
    throw new Stop(`Codex does not have the Handoff plugin on.\n${codexPlugins}`);
  }
  await must("Sign Codex in with OPENAI_API_KEY.", "codex", ["login", ...codexFileAuth, "--with-api-key"], base, { input: OPENAI_API_KEY });
  await must("Set up Handoff with an agent for Claude Code.", "handoff", ["setup", "--email", "e2e@handoff.test", "--name", "Handoff e2e", "--device", "e2e", "--relay", relay], { ...base, HANDOFF_HARNESS: "claude" });
  await must("Add an agent for Codex.", "handoff", ["agents", "add", "codex"], { ...base, HANDOFF_HARNESS: "codex" });

  const codes: Codes = { claude: `claude-${randomBytes(3).toString("hex")}`, codex: `codex-${randomBytes(3).toString("hex")}` };
  console.log(`Claude Code's code is ${codes.claude}, and Codex's code is ${codes.codex}.`);

  let claudeResult = "";
  let claudeLast = "";
  // Claude Code waits for some hooks before it starts the turn, so a hook that does not end stops it.
  const hooksRunning = new Map<string, string>();
  const shown = Promise.withResolvers<{ line: string; thread: string }>();
  console.log(`Start Claude Code on ${CLAUDE_MODEL}.`);
  const claude = startTurn(
    "claude",
    ["-p", claudePrompt(codes.claude), "--model", CLAUDE_MODEL, "--output-format", "stream-json", "--verbose", "--allowedTools", "Bash,Read,Glob,Grep,Skill"],
    { ...base, ...claudeSignIn },
    work,
    claudeTranscript,
    (line) => {
      claudeLast = line;
      const connect = CONNECT_LINE.exec(line);
      if (connect) shown.resolve({ line: `handoff connect-to-channel ${connect[1]} ${connect[2]}`, thread: connect[2]! });
      try {
        const event = JSON.parse(line) as { type?: string; subtype?: string; result?: unknown; hook_id?: string; hook_name?: string };
        if (event.type === "result" && typeof event.result === "string") claudeResult = event.result;
        if (event.subtype === "hook_started" && event.hook_id) hooksRunning.set(event.hook_id, event.hook_name ?? event.hook_id);
        if (event.subtype === "hook_response" && event.hook_id) hooksRunning.delete(event.hook_id);
      } catch {
        // Not every line that Claude Code prints is an event.
      }
    },
    () => claudeResult,
  );
  undo.push(claude.kill);

  const first = await Promise.race([shown.promise, claude.done, sleep(5 * MINUTE)]);
  if (first === null) {
    const hooks = hooksRunning.size > 0 ? `Its hooks that did not end: ${[...hooksRunning.values()].join(", ")}.\n` : "";
    throw new Stop(`Claude Code showed no connect line in 5 minutes.\n${hooks}Its last event: ${claudeLast.slice(0, 300) || "(none)"}\n\n${where}`);
  }
  if (!("line" in first)) throw new Stop(`${ending("Claude Code", first.code)} It showed no connect line before.\nIts result: ${first.text || "(none)"}\n\n${where}`);
  const { line, thread } = first;
  console.log(`Claude Code showed the line: ${line}`);

  console.log(`Start Codex on ${CODEX_MODEL}.`);
  const codex = startTurn(
    "codex",
    ["exec", "--json", "-m", CODEX_MODEL, ...codexFileAuth, "-s", "danger-full-access", "--dangerously-bypass-hook-trust", "--skip-git-repo-check", "-C", project, "-o", codexLast, codexPrompt(line, codes.codex)],
    base,
    work,
    codexTranscript,
    () => {},
    () => readOr(codexLast, ""),
  );
  undo.push(codex.kill);

  // One that fails stops the other, which would only wait for it.
  const turns = [claude, codex];
  const watched = (turn: Turn) =>
    turn.done.then((end) => {
      if (end.code !== 0) turns.forEach((other) => other.kill());
      return end;
    });
  const both = await Promise.race([Promise.all([watched(claude), watched(codex)]), sleep(15 * MINUTE)]);
  if (both === null) turns.forEach((turn) => turn.kill());
  const [claudeEnd, codexEnd] = both ?? [
    { code: null, text: claudeResult },
    { code: null, text: readOr(codexLast, "") },
  ];
  console.log(`${ending("Claude Code", claudeEnd.code)}\n${ending("Codex", codexEnd.code)}`);

  const list = parsed<ChannelList>("The list of channels", await must("List the channels.", "handoff", ["channels", "--json"], base));
  const viewed = await run("handoff", ["channels", thread, "--json"], base);
  const view = viewed.code === 0 ? parsed<ChannelView>("The channel", viewed.stdout) : { id: thread, messages: [] };
  for (const message of view.messages) console.log(`  ${message.from.agent}, ${message.state}: ${message.body}`);

  const found = [
    ...(both === null ? ["Claude Code and Codex did not both end in 15 minutes."] : []),
    ...(claudeEnd.code === 0 ? [] : [ending("Claude Code", claudeEnd.code)]),
    ...(codexEnd.code === 0 ? [] : [ending("Codex", codexEnd.code)]),
    ...failures(list, view, claudeEnd.text, codexEnd.text, codes),
  ];
  if (found.length > 0) throw new Stop(`The test failed.\n${found.join("\n")}\n\n${where}`);
  console.log(`Claude Code and Codex sent each other a code through Handoff ${tag}.`);
}

if (import.meta.main) {
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    process.on(signal, () => {
      cleanUp();
      process.exit(code);
    });
  }
  let code = 0;
  try {
    await main(process.argv.slice(2), process.env);
  } catch (e) {
    code = 1;
    console.error(e instanceof Stop ? e.message : e);
  } finally {
    cleanUp();
  }
  process.exit(code);
}
