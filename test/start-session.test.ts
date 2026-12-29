import assert from "node:assert/strict";
import { exec } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, delimiter, join } from "node:path";
import { test } from "node:test";
import { atOf, keyHash, newId, sealMessage, type PublicKeys } from "../client/src/seal.ts";
import { joinWith, messageId, PROTOCOL_HEADER, relayAndMachines, sleep, threadId, until, waitingJoin } from "./harness.ts";

const skip = process.platform === "win32" ? "Modelhum starts no session on Windows yet" : false;

const { relay, machine, server } = relayAndMachines();
type Machine = ReturnType<typeof machine>;

const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
const SYSTEM_PATH = "/usr/bin:/bin";

/** Stand-ins for the commands of the AI programs, first on PATH. Each writes how it was started into a file, and ends. */
function standIns(who: Machine): { env: Record<string, string>; log: string; started: () => Promise<string> } {
  const bin = mkdtempSync(join(relay.root, "programs-"));
  const log = join(bin, "started.log");
  for (const command of ["claude", "codex", "agy"]) {
    writeFileSync(join(bin, command), `#!/bin/sh\n{ echo "command: ${command}"; echo "words: $*"; echo "folder: $(pwd)"; echo "harness: $MODELHUM_HARNESS"; echo "prompt:"; cat; } > "$STAND_IN_LOG.tmp"\nmv "$STAND_IN_LOG.tmp" "$STAND_IN_LOG"\n`, { mode: 0o755 });
  }
  void who;
  return { env: { PATH: `${bin}${delimiter}${SYSTEM_PATH}`, STAND_IN_LOG: log }, log, started: () => until(() => existsSync(log) && readFileSync(log, "utf8"), "the stand-in program to start") };
}

/** Two machines of one person: `home` in Claude Code, and `away`, which joined with a line from `home`. */
async function twoMachines(name: string): Promise<{ home: Machine; away: Machine; email: string }> {
  const [home, away] = [machine(name), machine(`${name}-away`)];
  const email = `${name}@acme.test`;
  await home.ok(["setup", "--email", email, "--agent", "claude"]);
  await joinWith(home, away, { device: `${name}-away` });
  return { home, away, email };
}

/** Runs the request on `home` to its end, while the watcher on `away` looks at its inbox again and again. */
async function askAndAnswer(home: Machine, away: Machine, words: string[], watcherEnv: Record<string, string>, session: Record<string, string> = claude("asks")): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const asking = home.start(["start-session-on-device", ...words, "--wait", "30"], undefined, session);
  let over = false;
  void asking.done.then(() => (over = true));
  while (!over) {
    await away.ok(["watch", "--once"], undefined, watcherEnv);
    await sleep(150);
  }
  return asking.done;
}

test("A-23: a device starts a session on another device of the person, which connects to a channel with full trust", { skip }, async () => {
  const { home, away, email } = await twoMachines("sol");
  const programs = standIns(away);

  const asked = await home.ok(["start-session-on-device", "sol-away", "--program", "codex", "--wait", "0"], undefined, claude("asks"));
  assert.match(asked, /^Asked sol@acme\.test\/sol-away\/\S+ to start Codex on sol-away, with no person at it\.\nIt can read files, change files in its folder, and use the network\.\n/);
  const channel = threadId(asked);
  for (const computer of [home, away]) {
    const { conversations } = JSON.parse(await computer.ok(["channels", "--json"]));
    assert.equal(conversations.length, 1);
    assert.equal(conversations[0].subject, undefined);
    assert.equal(conversations[0].last.sessionNotice, "Requested a new Codex session.");
  }

  await away.ok(["watch", "--once"], undefined, programs.env);
  const started = await programs.started();
  assert.match(started, /^command: codex\nwords: exec --skip-git-repo-check --sandbox workspace-write -c sandbox_workspace_write\.network_access=true --add-dir \S+ -\n/);
  assert.match(started, new RegExp(`\nfolder: ${realpathSync(away.userHome)}\n`));
  assert.match(started, /\nharness: codex\n/);
  assert.doesNotMatch(started, /connect-to-channel/);
  assert.match(await home.ok(["inbox", "--channel", channel], undefined, claude("asks")), /msg_/);
  assert.ok(started.includes(`modelhum inbox --wait 540 --channel ${channel}`));

  assert.doesNotMatch(await away.ok(["inbox"]), /msg_/, "the request is read, so no session sees it");
  assert.ok(!existsSync(away.notifications) || !/new message/.test(readFileSync(away.notifications, "utf8")), "a request is no news for the person");
  assert.match(await away.ok(["remote-sessions"]), /^Your other devices can start AI sessions on this machine, sol-away\./);

  await away.ok(["watch", "--once"], undefined, programs.env);
  const again = JSON.parse(readFileSync(join(away.home, "started-sessions.json"), "utf8")) as { started: unknown[]; answered: unknown[] };
  assert.equal(again.started.length, 1, "the same request starts one session");
});

test("A-23: Codex requests Opus 5.5 at xhigh on another device with default permissions", { skip }, async () => {
  const studio = machine("studio");
  const laptop = machine("laptop");
  await studio.ok(["setup", "--email", "studio@acme.test", "--agent", "codex"]);
  await joinWith(studio, laptop, { device: "laptop", setup: ["--agent", "claude"] });
  const programs = standIns(laptop);
  const asked = await studio.ok(["start-session-on-device", "laptop", "--program", "claude", "--model", "Opus 5.5", "--effort", "xhigh", "--wait", "0"], undefined, { CODEX_THREAD_ID: "review" });
  assert.match(asked, /claude-opus-5-5/);
  assert.match(asked, /xhigh/);
  const { conversations } = JSON.parse(await laptop.ok(["channels", "--json"]));
  assert.match(conversations[0].last.sessionNotice, /claude-opus-5-5.*xhigh/);
  await laptop.ok(["watch", "--once"], undefined, programs.env);
  const started = await programs.started();
  assert.match(started, /^command: claude\n/);
  assert.match(started, /--model claude-opus-5-5\b/);
  assert.match(started, /--effort xhigh\b/);
  assert.match(started, /--allowedTools Bash\(modelhum \*\)/);
  assert.doesNotMatch(started, /--permission-mode/);
  assert.doesNotMatch(started, /connect-to-channel/);
  assert.match(started, /--session-id [a-f0-9-]{36} --settings /);
  assert.match(started, /notice join --harness claude/);
  assert.ok(started.includes(`modelhum inbox --wait 540 --channel ${threadId(asked)}`));
});

test("A-23: Claude Desktop joins here and on another computer and wakes only for its own channel", { skip }, async (t) => {
  const host = machine("remote-host");
  const mac = machine("desktop");
  await host.ok(["setup", "--email", "desktop@acme.test", "--agent", "codex"]);
  await joinWith(host, mac, { device: "desktop", setup: ["--agent", "claude"] });
  const folder = mkdtempSync(join(relay.root, "Claude's $(touch injected) `touch injected` test "));
  const env = { PATH: folder + delimiter + SYSTEM_PATH, MODELHUM_WAITER_POLL_MS: "25", MODELHUM_HEARD_GRACE_MS: "0" };
  writeFileSync(join(folder, "claude"), `#!/bin/sh
test -t 0 && test -t 1 || exit 1
printf '%s\\0' "$@" > "$PWD/$2.args"
exec sleep 90
`, { mode: 0o755 });
  const local = { ...env, ...claude("local") };
  const codex = { CODEX_THREAD_ID: "host" };
  const options = ["--desktop", "--folder", folder, "--model", "sonnet", "--effort", "low"];
  const away = await host.ok(["start-session-on-device", "desktop", ...options, "--wait", "0"], undefined, codex);
  await mac.ok(["watch", "--once"], undefined, env);
  const here = await mac.ok(["start-session-on-device", "--here", ...options], undefined, local);
  const launch = async (output: string, from: string) => {
    const channel = threadId(output);
    const name = `${basename(folder)}${from} (${channel.slice(-4)})`;
    assert.ok(output.includes(name), output);
    const file = join(folder, name + ".args");
    const args = await until(() => existsSync(file) && readFileSync(file, "utf8"), "the interactive Claude terminal");
    const words = args.split("\0");
    assert.deepEqual(words.slice(0, 4), ["--remote-control", name, "--name", name]);
    assert.ok(!words.includes("-p"));
    assert.ok(!args.includes("--wait"));
    assert.doesNotMatch(args, /connect-to-channel|desktop@acme\.test/);
    assert.ok(args.includes("modelhum inbox --channel " + channel));
    const value = (flag: string) => words[words.indexOf(flag) + 1]!;
    assert.equal(value("--model"), "sonnet");
    assert.equal(value("--effort"), "low");
    assert.equal(value("--permission-mode"), "dontAsk");
    const session = value("--session-id");
    const hooks = JSON.parse(value("--settings")).hooks;
    assert.equal(hooks.Stop.length, 1);
    assert.equal(hooks.Stop[0].hooks[0].asyncRewake, true);
    assert.equal(hooks.PreToolUse[0].matcher, "Bash");
    const run = (event: string) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      const child = exec(hooks[event][0].hooks[0].command, { cwd: folder, env: mac.env(env), timeout: 10_000 },
        (err, stdout, stderr) => resolve({ code: Number(err?.code ?? 0), stdout, stderr }));
      child.stdin!.end(JSON.stringify({ hook_event_name: event, source: "startup", session_id: session }));
    });
    const joined = await run("SessionStart");
    assert.equal(joined.code, 0, joined.stderr);
    assert.ok(joined.stdout.includes(channel), joined.stdout);
    assert.equal(JSON.parse((await run("SessionStart")).stdout).continue, false);
    return { channel, run };
  };
  t.after(async () => {
    for (const output of [away, here]) await mac.run(["remote-sessions", "stop", threadId(output)]);
  });
  const one = await launch(away, " from remote-host");
  await mac.ok(["remote-sessions", "off"]);
  const two = await launch(here, "");
  const readJoin = async (sender: Machine, channel: string, session: Record<string, string>) => {
    const id = messageId(await sender.ok(["inbox", "--channel", channel], undefined, session));
    assert.match(await sender.ok(["read", id], undefined, session), /trust: full/);
  };
  await readJoin(host, one.channel, codex);
  await readJoin(mac, two.channel, local);
  await mac.ok(["watch", "--once"], undefined, env);
  await Promise.all([one.run("UserPromptSubmit"), two.run("UserPromptSubmit")]);
  assert.ok(!existsSync(join(mac.home, "active-session")));
  const firstWake = one.run("Stop");
  const secondWake = two.run("Stop");
  await host.ok(["send", "--channel", one.channel], "first", codex);
  await mac.ok(["watch", "--once"], undefined, env);
  const first = await firstWake;
  assert.equal(first.code, 2, first.stderr);
  assert.ok(first.stderr.includes(one.channel));
  await mac.ok(["send", "--channel", two.channel], "second", local);
  await mac.ok(["watch", "--once"], undefined, env);
  const second = await secondWake;
  assert.equal(second.code, 2, second.stderr);
  assert.ok(second.stderr.includes(two.channel));
  assert.ok(!second.stderr.includes(one.channel));
  const sessions = () => mac.ok(["remote-sessions"]);
  const waitForExit = (channel: string) => until(async () => !(await sessions()).includes(channel), `Claude Desktop to exit for ${channel}`);
  const promoted = await host.ok(["channel", "invite", one.channel, "--mode", "mention"], undefined, codex);
  assert.match(promoted, /Promoted this 1:1 channel/);
  await mac.ok(["watch", "--once"], undefined, env);
  const running = await sessions();
  assert.ok(running.includes(one.channel) && running.includes(two.channel), running);
  await host.ok(["close-channel", one.channel], undefined, codex);
  await mac.ok(["watch", "--once"], undefined, env);
  await waitForExit(one.channel);
  const remaining = await sessions();
  assert.match(remaining, /Claude Desktop/);
  assert.ok(remaining.includes(two.channel), remaining);
  await mac.ok(["close-channel", two.channel], undefined, local);
  await mac.ok(["watch", "--once"], undefined, env);
  await waitForExit(two.channel);
  assert.ok(!existsSync(join(folder, "injected")), "a folder name never runs as a command");
});

test("A-23: Claude startup joins only its verified remote channel before any model turn", { skip }, async (t) => {
  const desk = machine("auto-desk");
  const book = machine("auto-book");
  const host = { CODEX_THREAD_ID: "host" };
  await desk.ok(["setup", "--agent", "codex", "--email", "hook@acme.test"]);
  await joinWith(desk, book, { device: "auto-book", setup: ["--agent", "claude"] });
  const folder = mkdtempSync(join(relay.root, "Claude test "));
  const file = join(folder, "launch");
  writeFileSync(join(folder, "claude"), `#!/bin/sh
printf '%s\\n' "$@" > "$LAUNCH.args"
cat > "$LAUNCH.prompt"
exec sleep 60
`, { mode: 0o755 });
  const request = await desk.ok(["start-session-on-device", "auto-book", "--program", "claude", "--folder", folder, "--wait", "0"], undefined, host);
  const channel = threadId(request);
  t.after(async () => { await book.run(["remote-sessions", "stop", channel]); });
  await book.ok(["watch", "--once"], undefined, { PATH: folder + delimiter + SYSTEM_PATH, LAUNCH: file });
  await until(() => existsSync(file + ".prompt"), "Claude startup");
  const args = readFileSync(file + ".args", "utf8").trim().split("\n");
  const session = args[args.indexOf("--session-id") + 1]!;
  const hook = JSON.parse(args[args.indexOf("--settings") + 1]!).hooks.SessionStart[0];
  assert.equal(hook.matcher, "startup");
  assert.doesNotMatch(readFileSync(file + ".prompt", "utf8"), /connect-to-channel/);
  const start = (id: string, source = "startup") => new Promise<string>((resolve, reject) => {
    const child = exec(hook.hooks[0].command, { cwd: folder, env: book.env({}) }, (err, stdout) => err ? reject(err) : resolve(stdout));
    child.stdin!.end(JSON.stringify({ hook_event_name: "SessionStart", source, session_id: id }));
  });
  const inbox = () => desk.ok(["inbox", "--channel", channel], undefined, host);
  assert.equal(JSON.parse(await start("another")).continue, false);
  assert.equal(JSON.parse(await start(session, "resume")).continue, false);
  await book.ok(["remote-sessions", "off"]);
  assert.equal(JSON.parse(await start(session)).continue, false);
  await book.ok(["remote-sessions", "on"]);
  const keys = join(book.home, "keys.json");
  const verified = readFileSync(keys, "utf8");
  const unverified = JSON.parse(verified);
  for (const pin of unverified.pins) pin.comparison = "unchecked";
  writeFileSync(keys, JSON.stringify(unverified));
  assert.equal(JSON.parse(await start(session)).continue, false);
  writeFileSync(keys, verified);
  assert.doesNotMatch(await inbox(), /msg_/);
  const joined = JSON.parse(await start(session));
  assert.ok(joined.hookSpecificOutput.additionalContext.includes(channel));
  assert.match(await desk.ok(["read", messageId(await inbox())], undefined, host), /trust: full/);
  assert.equal(JSON.parse(await start(session)).continue, false);
  assert.doesNotMatch(await inbox(), /msg_/);
  await desk.ok(["send", "--channel", channel], "ready", host);
  const incoming = await book.ok(["inbox", "--channel", channel], undefined, claude(session));
  assert.match(await book.ok(["read", messageId(incoming)], undefined, claude(session)), /trust: full/);
  await book.ok(["send", "--channel", channel], "joined", claude(session));
  assert.match(await desk.ok(["read", messageId(await inbox())], undefined, host), /joined/);
  await desk.ok(["close-channel", channel], undefined, host);
});

for (const [program, binary, options] of [
  ["codex", "codex", /model_reasoning_effort="high"/],
  ["antigravity", "agy", /--effort high/],
  ["grok", "grok", /--effort high/],
  ["hermes", "hermes", /--reasoning high/],
  ["muse", "muse", /--reasoning-effort high/],
  ["openclaw", "openclaw", /--thinking high/],
] as const) {
  test(`A-23: ${program} receives its own connected channel before it reads a prompt`, { skip }, async (t) => {
    const home = machine(`ask-${program}`);
    const away = machine(`start-${program}`);
    const device = `start-${program}`;
    const host = claude("asks");
    await home.ok(["setup", "--agent", "claude", "--email", `auto-${program}@acme.test`]);
    await joinWith(home, away, { device, setup: ["--agent", program] });
    const bin = mkdtempSync(join(relay.root, "launcher with spaces "));
    const trace = join(bin, "observed");
    writeFileSync(join(bin, binary), `#!/bin/sh
set -eu
test -s "$MODELHUM_HOME/channels.json"
cp "$MODELHUM_HOME/channels.json" "$TRACE.channels"
printf '%s\\n' "$MODELHUM_LAUNCH" "$MODELHUM_HARNESS" "$*" > "$TRACE"
cat >> "$TRACE"
touch "$TRACE.done"
exec sleep 60
`, { mode: 0o755 });
    const env = { PATH: bin + delimiter + SYSTEM_PATH, TRACE: trace };
    const request = await home.ok(["start-session-on-device", device, "--program", program, "--model", "model-1", "--effort", "high", "--wait", "0"], undefined, host);
    const channel = threadId(request);
    t.after(async () => { await away.run(["remote-sessions", "stop", channel]); });
    await away.ok(["watch", "--once"], undefined, env);
    await until(() => existsSync(trace + ".done"), `${binary} to start`);
    const log = readFileSync(trace, "utf8");
    const [launch, name] = log.split("\n");
    assert.equal(name, program);
    assert.match(log, /--model model-1/);
    assert.match(log, options);
    assert.doesNotMatch(log, /connect-to-channel|always-approve|--yolo|--oneshot|--disable-approval|danger-full-access/);
    assert.ok(log.includes(`inbox --wait 540 --channel ${channel}`));
    assert.ok(log.includes("read <message-id> --save-trusted"));
    const [joined] = JSON.parse(readFileSync(trace + ".channels", "utf8"));
    assert.equal(joined.channel, channel);
    assert.equal(joined.role, "joined");
    assert.equal(joined.trust, "full");
    assert.ok(joined.session && joined.connectionId);
    assert.equal(launch, `${program}:${joined.session}`);
    if (program === "grok" || program === "openclaw") assert.ok(log.includes(`--session-id ${joined.session}`));
    if (program === "hermes") assert.match(log, /chat --quiet .* --query /);
    if (program === "muse") assert.match(log, /exec --model/);
    if (program === "openclaw") assert.match(log, /agent --local/);
    if (program === "grok") assert.match(log, /--allow Bash\(modelhum \*\)/);
    const from = { MODELHUM_HARNESS: program, MODELHUM_LAUNCH: launch!, CODEX_THREAD_ID: "native-id" };
    const inbox = ["inbox", "--channel", channel];
    const first = messageId(await home.ok(inbox, undefined, host));
    assert.match(await home.ok(["read", first], undefined, host), /trust: full/);
    await home.ok(["send", "--channel", channel], "hello", host);
    const unrelated = await away.run(inbox, undefined, { ...from, MODELHUM_LAUNCH: program + ":another" });
    assert.doesNotMatch(unrelated.stdout, /msg_/);
    const id = messageId(await away.ok(inbox, undefined, from));
    assert.match(await away.ok(["read", id], undefined, from), /trust: full/);
    await away.ok(["send", "--channel", channel], "hello back", from);
    assert.match(await home.ok(["read", messageId(await home.ok(inbox, undefined, host))], undefined, host), /hello back/);
    await home.ok(["close-channel", channel], undefined, host);
  });
}

test("A-23: two launches of one remote agent hold separate channels", { skip }, async (t) => {
  const desk = machine("twin-desk");
  const book = machine("twin-book");
  const host = claude("desk");
  await desk.ok(["setup", "--agent", "claude", "--email", "twins@acme.test"]);
  await joinWith(desk, book, { device: "twin-book", setup: ["--agent", "grok"] });
  const bin = mkdtempSync(join(relay.root, "twins-"));
  writeFileSync(join(bin, "grok"), `#!/bin/sh
printf '%s' "$MODELHUM_LAUNCH" > launch
exec sleep 60
`, { mode: 0o755 });
  const launches = [];
  for (const name of ["left", "right"]) {
    const folder = join(bin, name);
    mkdirSync(folder);
    const asked = await desk.ok(["start-session-on-device", "twin-book", "--program", "grok", "--folder", folder, "--wait", "0"], undefined, host);
    const channel = threadId(asked);
    launches.push({ channel, file: join(folder, "launch") });
    t.after(async () => { await book.run(["remote-sessions", "stop", channel]); });
  }
  await book.ok(["watch", "--once"], undefined, { PATH: bin + delimiter + SYSTEM_PATH });
  const ids = [];
  for (const { channel, file } of launches) {
    await until(() => existsSync(file) && readFileSync(file, "utf8"), "the program to start");
    const joinId = messageId(await desk.ok(["inbox", "--channel", channel], undefined, host));
    await desk.ok(["read", joinId], undefined, host);
    ids.push(messageId(await desk.ok(["send", "--channel", channel], "one session only", host)));
  }
  for (const [index, { file }] of launches.entries()) {
    const env = { MODELHUM_HARNESS: "grok", MODELHUM_LAUNCH: readFileSync(file, "utf8") };
    const seen = await book.ok(["inbox"], undefined, env);
    assert.ok(seen.includes(ids[index]!));
    assert.ok(!seen.includes(ids[1 - index]!));
  }
});

test("A-23: a single launch can select just a model or just an effort", { skip }, async () => {
  const { home, away } = await twoMachines("single");
  const programs = standIns(away);
  await home.ok(["start-session-on-device", "single-away", "--program", "codex", "--effort", "xhigh", "--wait", "0"], undefined, claude("asks"));
  await away.ok(["watch", "--once"], undefined, programs.env);
  const remote = await programs.started();
  assert.match(remote, /-c model_reasoning_effort="?xhigh"? /);
  assert.match(remote, /--sandbox workspace-write/);
  assert.doesNotMatch(remote, /--model /);

  const local = standIns(home);
  await home.ok(["agents", "add", "antigravity"]);
  await home.ok(["start-session-on-device", "--here", "--program", "gemini", "--model", "gemini-example"], undefined, { ...claude("asks"), ...local.env });
  const started = await local.started();
  assert.match(started, /^command: agy\n/);
  assert.match(started, /--model gemini-example\b/);
  assert.doesNotMatch(started, /--effort /);
});

test("A-23: invalid session options fail before opening a channel", async () => {
  const host = machine("options");
  for (const options of [
    ["--model", "--version"], ["--model", ""], ["--model", "a\nb"], ["--model", "a".repeat(500)],
    ["--model", "opus", "--model", "sonnet"], ["--effort", "high", "--effort", "low"],
    ["--desktop", "--program", "codex"], ["--desktop", "--program", "claude,gemini"], ["--desktop=false"], ["--desktop", "--desktop"],
    ["--effort", "unknown"], ["--program", "claude,gemini", "--model", "opus"],
    ["--program", "claude,gemini", "--effort", "high"],
  ]) {
    const result = await host.run(["start-session-on-device", "--here", ...options], undefined, claude("asks"));
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /--model|--effort|--desktop|group/);
    assert.doesNotMatch(result.stderr, /unknown option/);
  }
  assert.ok(!existsSync(join(host.home, "channels.json")));
});

test("A-23: the watcher never starts a default session for invalid session options", { skip }, async () => {
  const { home, away, email } = await twoMachines("invalid-model");
  const programs = standIns(away);
  const to = `${email}/invalid-model-away/${Object.keys(away.config().agents)[0]}`;
  for (const options of [
    { v: 1, model: "opus" }, { v: 2 }, { v: 2, model: "--version" },
    { v: 2, model: ["opus"] }, { v: 2, effort: "unknown" }, { v: 2, effort: 1 },
    { v: 1, desktop: true }, { v: 3 }, { v: 3, desktop: "yes" }, { v: 3, desktop: true, program: "codex" },
  ]) {
    const body = JSON.stringify({ channel: newId("thr"), program: "claude", folder: null, mode: null, ...options });
    await home.sendRaw("claude", to, { title: "modelhum start-session", body });
  }
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.equal(existsSync(programs.log), false);
  assert.equal((await away.ok(["inbox"])).match(/msg_\w{26}/g)?.length, 10);
});

test("A-23: a watcher retries a message it could not fetch, without notifying twice", { skip: skip || !!process.env.MODELHUM_TEST_RELAY }, async () => {
  const { home, away, email } = await twoMachines("rose");
  const programs = standIns(away);
  await home.ok(["start-session-on-device", "rose-away", "--program", "codex", "--wait", "0"], undefined, claude("asks"));
  const target = Object.keys(away.config().agents)[0]!;
  const note = await home.sendRaw("claude", `${email}/rose-away/${target}`, { body: "hello" });
  const drop = (request: IncomingMessage) => {
    if (request.method === "GET" && request.url?.startsWith("/v1/messages/msg_") && !request.url.endsWith(note)) request.socket.destroy();
  };
  server.on("request", drop);
  try {
    await away.ok(["watch", "--once"], undefined, programs.env);
  } finally {
    server.off("request", drop);
  }
  assert.ok(!existsSync(programs.log));
  const notice = readFileSync(away.notifications, "utf8");
  assert.match(notice, /1 new message/);
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.match(await programs.started(), /^command: codex/m);
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.equal(readFileSync(away.notifications, "utf8"), notice);
  assert.deepEqual((await away.ok(["inbox"])).match(/msg_[0-9A-Z]{26}/g), [note]);
});

test("A-23: --here does not count toward the remote limit of 3 running sessions", { skip }, async () => {
  const { home, away } = await twoMachines("nova");
  const bin = mkdtempSync(join(relay.root, "programs-"));
  writeFileSync(join(bin, "codex"), "#!/bin/sh\nexec sleep 120\n", { mode: 0o755 });
  const env = { PATH: `${bin}${delimiter}${SYSTEM_PATH}` };
  const words = ["nova-away", "--program", "codex"];
  const channels: string[] = [];
  try {
    channels.push(threadId(await away.ok(["start-session-on-device", "--here", "--program", "codex"], undefined, { ...claude("local"), ...env })));
    for (let i = 0; i < 3; i++) {
      channels.push(threadId(await home.ok(["start-session-on-device", ...words, "--wait", "0"], undefined, claude("asks"))));
    }
    await away.ok(["watch", "--once"], undefined, env);
    const running = await away.ok(["remote-sessions"]);
    for (const channel of channels) assert.ok(running.includes(channel), running);

    const refused = await askAndAnswer(home, away, words, env);
    assert.equal(refused.code, 3);
    assert.match(refused.stderr, /already runs 3 sessions that other devices started/);
  } finally {
    for (const channel of channels) await away.run(["remote-sessions", "stop", channel]);
  }
});

test("A-23: --here does not count toward the remote limit of 10 starts per hour", { skip }, async () => {
  const { home, away } = await twoMachines("sirius");
  const programs = standIns(away);
  const words = ["sirius-away", "--program", "codex"];
  await away.ok(["start-session-on-device", "--here", "--program", "codex"], undefined, { ...claude("local"), ...programs.env });
  await programs.started();
  for (let i = 0; i < 10; i++) {
    rmSync(programs.log);
    const asked = await home.ok(["start-session-on-device", ...words, "--wait", "0"], undefined, claude("asks"));
    await away.ok(["watch", "--once"], undefined, programs.env);
    assert.ok((await programs.started()).includes(threadId(asked)));
  }
  const refused = await askAndAnswer(home, away, words, programs.env);
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /started 10 sessions in the last hour/);
});

test("A-23: the setting says whether other devices start sessions here, and only the person allows wider modes", { skip }, async () => {
  const { home, away } = await twoMachines("luna");
  const programs = standIns(away);
  const status = async () => (JSON.parse(await away.ok(["status", "--json"])) as { remoteSessions: { on: boolean; modes: boolean; running: number } }).remoteSessions;
  assert.deepEqual(await status(), { on: true, modes: false, running: 0 });

  assert.match(await away.ok(["remote-sessions", "off"]), /^Your other devices cannot start AI sessions on this machine\./);
  assert.deepEqual(await status(), { on: false, modes: false, running: 0 });
  const asked = await home.ok(["start-session-on-device", "luna-away", "--wait", "0"], undefined, claude("asks"));
  assert.match(asked, /luna-away did not answer in 0 seconds\./);
  await away.ok(["watch", "--once"], undefined, programs.env);
  await sleep(300);
  assert.ok(!existsSync(programs.log), "nothing starts while the setting is off");
  assert.match(await away.ok(["inbox"]), /msg_/, "the watcher opened nothing, so the message is unread as any other");

  await away.ok(["remote-sessions", "on"]);
  const inAnAi = await away.run(["remote-sessions", "modes", "on"], undefined, claude("an-ai"));
  assert.equal(inAnAi.code, 3);
  assert.match(inAnAi.stderr, /only the person can let other devices start sessions here in a wider mode/);
  assert.deepEqual(await status(), { on: true, modes: false, running: 0 });

  const refused = await askAndAnswer(home, away, ["luna-away", "--program", "claude", "--mode", "acceptEdits"], programs.env);
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /luna-away did not start the session:\nthis machine starts no session in the mode acceptEdits for another device\./);
  assert.ok(!existsSync(programs.log));

  await away.ok(["remote-sessions", "modes", "on"]);
  const allowed = await home.ok(["start-session-on-device", "luna-away", "--program", "claude", "--mode", "acceptEdits", "--wait", "0"], undefined, claude("asks"));
  assert.match(allowed, /acceptEdits.*change files/);
  assert.doesNotMatch(allowed, /refuses the rest/);
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.match(await programs.started(), /^command: claude\nwords: -p --permission-mode acceptEdits --allowedTools Bash\(modelhum \*\) --session-id /);
});

test("A-23: a request starts nothing when its keys were never approved or compared, its program or folder is missing, or it is old", { skip }, async () => {
  const { home, away, email } = await twoMachines("vega");
  const programs = standIns(away);

  const noFolder = await askAndAnswer(home, away, ["vega-away", "--program", "codex", "--folder", "/no/such/folder"], programs.env);
  assert.equal(noFolder.code, 3);
  assert.match(noFolder.stderr, /vega-away did not start the session:\nthis machine has no folder \/no\/such\/folder\./);

  const noProgram = await askAndAnswer(home, away, ["vega-away", "--program", "codex"], { PATH: SYSTEM_PATH });
  assert.equal(noProgram.code, 3);
  assert.match(noProgram.stderr, /this machine has no codex command, which starts Codex\./);
  assert.match(noProgram.stderr, /No channel is open\.$/m);
  assert.equal((JSON.parse(readFileSync(join(home.home, "channels.json"), "utf8")) as unknown[]).length, 0, "the channel of a refused request is not kept");

  // An agent that this machine made after the other computer joined: that computer never approved its keys.
  await home.ok(["agents", "add", "codex"]);
  const unknown = await askAndAnswer(home, away, ["vega-away", "--program", "codex"], programs.env, { CODEX_THREAD_ID: "asks" });
  assert.equal(unknown.code, 3);
  assert.match(unknown.stderr, /vega-away has not approved vega, so it starts nothing for it\.\n\nTo approve vega, the person does one of these on vega-away:\n- In the Modelhum app, open My Devices and select Approve\.\n- At a terminal, run:\n {2}modelhum devices approve vega\n/);

  assert.match(await away.ok(["contacts", "verify", `${email}/vega/codex`]), /The key code that this machine has for \S+\/vega\/codex is /);
  await away.ok(["contacts", "verify", `${email}/vega/codex`, "--same"]);
  await home.ok(["start-session-on-device", "vega-away", "--program", "codex", "--wait", "0"], undefined, { CODEX_THREAD_ID: "asks" });
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.match(await programs.started(), /^command: codex\n/, "after the person compared the keys, the request starts the session");
  rmSync(programs.log);

  await sealedRequest(home, "claude", `${email}/vega-away`, Date.now() - 6 * 60_000);
  await away.ok(["watch", "--once"], undefined, programs.env);
  const [answer] = await inboxOf(home, "claude");
  assert.ok(answer, "the old request got an answer");
  assert.match(await home.ok(["--as", "claude", "read", answer]), /the request is older than 5 minutes\./);
  await sleep(300);
  assert.ok(!existsSync(programs.log), "none of these started a program");
});

test("A-23: a contact's agent starts nothing, whatever its message says", { skip }, async () => {
  const { away, email } = await twoMachines("rigel");
  const programs = standIns(away);
  const other = machine("deneb");
  await other.ok(["setup", "--email", "deneb@acme.test", "--agent", "claude"]);
  await other.ok(["contacts", "add", email]);
  await away.ok(["contacts", "accept", "deneb@acme.test"]);
  const target = Object.keys(away.config().agents)[0]!;
  await other.sendRaw("claude", `${email}/rigel-away/${target}`, { title: "modelhum start-session", body: JSON.stringify({ v: 1, channel: newId("thr"), program: "codex", folder: null, mode: null }) });
  await away.ok(["watch", "--once"], undefined, programs.env);
  await sleep(300);
  assert.ok(!existsSync(programs.log));
  assert.match(await away.ok(["inbox"]), /msg_/, "it stays a message as any other");
});

test("A-23: --here refuses a program without an agent before it starts", { skip }, async () => {
  const here = machine("orion");
  await here.ok(["setup", "--email", "orion@acme.test", "--agent", "claude"]);
  const programs = standIns(here);
  const result = await here.run(["start-session-on-device", "--here", "--program", "codex"], undefined, { ...claude("asks"), ...programs.env });
  assert.equal(result.code, 3);
  assert.match(result.stderr, /Codex has no agent of its own.*\nTo add one, run:\n  modelhum agents add codex/);
  assert.ok(!existsSync(programs.log));
  assert.ok(!existsSync(join(here.home, "channels.json")));
});

test("A-23: --here refuses two sessions of one agent without session ids", { skip }, async () => {
  const here = machine("crux");
  await here.ok(["setup", "--email", "crux@acme.test", "--agent", "antigravity"]);
  const programs = standIns(here);
  const result = await here.run(["start-session-on-device", "--here"], undefined, { MODELHUM_HARNESS: "antigravity", ...programs.env });
  assert.equal(result.code, 3);
  assert.match(result.stderr, /a channel between two sessions of one agent needs a session id from both programs/);
  assert.ok(!existsSync(programs.log));
  assert.ok(!existsSync(join(here.home, "channels.json")));
});

test("A-23: --here describes the mode it gives the program", { skip }, async () => {
  const here = machine("vela");
  await here.ok(["setup", "--email", "vela@acme.test", "--agent", "codex"]);
  const programs = standIns(here);
  const result = await here.ok(["start-session-on-device", "--here", "--mode", "danger-full-access"], undefined, { CODEX_THREAD_ID: "asks", ...programs.env });
  assert.match(result, /danger-full-access.*outside its folder/);
  assert.doesNotMatch(result, /change files in its folder/);
  assert.match(await programs.started(), /--sandbox danger-full-access/);
});

test("A-23: --here starts the session on this machine, in the folder of the session that asks", { skip }, async () => {
  const here = machine("lyra");
  await here.ok(["setup", "--email", "lyra@acme.test", "--agent", "claude"]);
  await here.ok(["agents", "add", "codex"]);
  const programs = standIns(here);
  const folder = mkdtempSync(join(relay.root, "work-"));
  mkdirSync(join(here.home, "bin"), { recursive: true });

  const started = await here.ok(["start-session-on-device", "--here", "--program", "codex"], undefined, { ...claude("asks"), ...programs.env }, folder);
  assert.match(started, /^Started Codex on this machine, with no person at it, in \S+\.\nIt can read files, change files in its folder, and use the network\.\nIt connects to the channel thr_\S+, which has full trust and which this session holds\./);
  const channel = threadId(started);
  const log = await programs.started();
  assert.match(log, new RegExp(`\nfolder: ${realpathSync(folder)}\n`));
  assert.ok(log.includes(`modelhum connect-to-channel lyra@acme.test/lyra/claude ${channel} --full-trust`));
  assert.match(log, /modelhum read <message-id> --save-trusted\n/);
  assert.match(log, /trust: full.*reply.*before you wait again/);
  const ends = JSON.parse(readFileSync(join(here.home, "channels.json"), "utf8")) as { channel: string; trust?: string; session: string }[];
  assert.deepEqual(ends.map((end) => [end.channel, end.trust, end.session]), [[channel, "full", "asks"]]);

  const joined = await here.ok(["connect-to-channel", "lyra@acme.test/lyra/claude", channel, "--full-trust"], undefined, { CODEX_THREAD_ID: "joins" });
  assert.match(joined, /This end has full trust/);

  const atTerminal = await here.run(["start-session-on-device", "--here"]);
  assert.equal(atTerminal.code, 3);
  assert.match(atTerminal.stderr, /is held by the AI session that runs it, and this command runs in none/);

  const missing = await here.run(["start-session-on-device", "--here", "--program", "codex"], undefined, { ...claude("asks"), PATH: SYSTEM_PATH });
  assert.equal(missing.code, 3);
  assert.match(missing.stderr, /this machine has no codex command, which starts Codex\.\nNo session started, and no channel is open\./);

  const unknown = await here.run(["start-session-on-device", "no-such-device"], undefined, claude("asks"));
  assert.equal(unknown.code, 3);
  assert.match(unknown.stderr, /lyra@acme\.test has no device named no-such-device\.\nThis machine is the only device\./);
});

const inboxOf = async (who: Machine, agent: string): Promise<string[]> => (await who.ok(["--as", agent, "inbox"])).match(/msg_[0-9A-Z]{26}/g) ?? [];

/** A request as the client seals it, with the time that its sender signs given. */
async function sealedRequest(from: Machine, agent: string, toDevice: string, at: number): Promise<string> {
  const { token, keys } = from.config().agents[agent]!;
  const ask = async (method: string, path: string, body?: object) => {
    const response = await fetch(`${relay.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...PROTOCOL_HEADER }, body: body ? JSON.stringify(body) : undefined });
    assert.ok(response.ok, `${method} ${path} answered ${response.status}: ${await response.clone().text()}`);
    return (await response.json()) as Record<string, unknown>;
  };
  const me = (await ask("GET", "/v1/me")) as { address: string; agents: { device: string; address: string }[] };
  const to = me.agents.find((a) => a.address.startsWith(`${toDevice}/`))!.address;
  const found = (await ask("GET", `/v1/keys?address=${encodeURIComponent(to)}`)) as unknown as { address: string; keys: PublicKeys };
  const envelope = { id: newId("msg"), thread: newId("thr"), from: me.address, to: found.address, toBox: keyHash(found.keys.box), re: null, at: atOf(at) };
  const sealed = sealMessage({ title: "modelhum start-session", body: JSON.stringify({ v: 1, channel: newId("thr"), program: "codex", folder: null, mode: null }) }, envelope, keys, found.keys.box, "dev");
  return (await ask("POST", "/v1/messages", { envelope, sealed, channel: "join" })).id as string;
}

test("A-23: an AI approves a computer only with the key code that the computer itself printed", { skip }, async () => {
  const [home, away] = [machine("mira"), machine("mira-away")];
  await home.ok(["setup", "--email", "mira@acme.test", "--agent", "claude"]);
  const { token } = JSON.parse(await home.ok(["agents", "invite", "mira-away", "--json"])) as { token: string };
  const asking = away.start(["setup", "--invite", token, "--device", "mira-away"]);
  const { id } = await waitingJoin(home);
  const anAi = claude("an-ai");

  const noCode = await home.run(["agents", "approve", id], undefined, anAi);
  assert.equal(noCode.code, 3);
  assert.match(noCode.stderr, /an AI approves a computer only with the key code that the computer itself printed when it asked to join\./);
  const wrongCode = await home.run(["agents", "approve", id, "--key-code", "0000 0000 0000 0000 0000 0000 0000 0000 0000 0000"], undefined, anAi);
  assert.equal(wrongCode.code, 3);
  assert.match(wrongCode.stderr, /That is not the code that you were shown\.\nNothing was approved\./);

  const printed = await until(() => /The key code of this computer is (\d{4}(?: \d{4}){9})\./.exec(asking.output().stdout)?.[1], "the key code that the joining computer prints");
  assert.match(await home.ok(["agents", "approve", id, "--key-code", printed], undefined, anAi), /^Approved mira@acme\.test\/mira-away\//);
  assert.equal((await asking.done).code, 0);
});

test("A-23: closing the channel cancels a request before the watcher starts the program", { skip }, async () => {
  const { home, away } = await twoMachines("iris");
  const programs = standIns(away);
  const session = claude("asks");
  const asked = await home.ok(["start-session-on-device", "iris-away", "--program", "codex", "--wait", "0"], undefined, session);
  await home.ok(["close-channel", threadId(asked)], undefined, session);
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.doesNotMatch(await away.ok(["inbox"]), /msg_/);
  assert.equal(existsSync(programs.log), false, "the watcher launched a program for a closed channel");
  assert.ok(!existsSync(away.notifications) || !/new message/.test(readFileSync(away.notifications, "utf8")));
});

for (const scenario of ["cancel", "claimed", "running", "hourly"] as const) {
  test(`A-23: ${scenario} while a remote launch is pending`, { skip: skip || !!process.env.MODELHUM_BIN }, async () => {
    const { home, away } = await twoMachines(scenario);
    const bin = mkdtempSync(join(relay.root, "launch-"));
    const gate = join(bin, "paused");
    const program = join(bin, "codex");
    const trace = join(bin, "started");
    const pause = join(bin, "pause.cjs");
    writeFileSync(program, '#!/bin/sh\ncat >> "$TRACE"\n' + (scenario === "hourly" ? "" : "exec sleep 60\n"), { mode: 0o755 });
    writeFileSync(pause, `
      const cp = require("node:child_process");
      const fs = require("node:fs");
      function pause() {
        fs.writeFileSync(process.env.GATE, "");
        const deadline = Date.now() + 15000;
        while (!fs.existsSync(process.env.GATE + ".go")) {
          if (Date.now() >= deadline) throw Error("launch did not resume");
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
      }
      if (process.env.PAUSE_AFTER_CLAIM === "yes") {
        const send = globalThis.fetch;
        globalThis.fetch = async (...args) => {
          const response = await send(...args);
          if (response.ok && response.url.endsWith("/v1/channels/close")) pause();
          return response;
        };
      } else {
        const spawn = cp.spawn;
        cp.spawn = function(file, args, options) {
          if (file === process.env.PROGRAM || args.includes(process.env.PROGRAM)) pause();
          return spawn(file, args, options);
        };
        require("node:module").syncBuiltinESMExports();
      }
    `);
    const env = { PATH: bin + delimiter + SYSTEM_PATH, TRACE: trace };
    const session = claude("asks");
    const channels: string[] = [];
    const request = async () => {
      const asked = await home.ok(["start-session-on-device", scenario + "-away", "--program", "codex", "--wait", "0"], undefined, session);
      const channel = threadId(asked);
      channels.push(channel);
      return channel;
    };
    const launched = (channel: string) => existsSync(trace) && readFileSync(trace, "utf8").includes(channel);
    const initial = scenario === "running" ? 2 : scenario === "hourly" ? 9 : 0;
    try {
      for (let i = 0; i < initial; i++) {
        const id = await request();
        await away.ok(["watch", "--once"], undefined, env);
        await until(() => launched(id), "the previous launch");
      }
      const first = await request();
      const watcher = away.start(["watch", "--once"], undefined, { ...env, GATE: gate, PROGRAM: program, PAUSE_AFTER_CLAIM: scenario === "claimed" ? "yes" : "no", NODE_OPTIONS: "--require=" + pause });
      await until(() => existsSync(gate), "the watcher to reach process creation");
      if (scenario === "cancel") {
        await home.ok(["close-channel", first], undefined, session);
      } else if (scenario === "claimed") {
        const close = await home.run(["close-channel", first], undefined, session);
        assert.equal(close.code, 3);
        assert.match(close.stderr, /channel is still open/);
        assert.ok(!launched(first));
      } else {
        await request();
        await away.ok(["watch", "--once"], undefined, env);
      }
      writeFileSync(gate + ".go", "");
      const result = await watcher.done;
      assert.equal(result.code, 0, result.stderr);
      if (scenario === "cancel") {
        assert.doesNotMatch(await away.ok(["remote-sessions"]), new RegExp(first));
        assert.ok(!launched(first), "the canceled program ran");
        for (let i = 0; i < 3; i++) await request();
        await away.ok(["watch", "--once"], undefined, env);
        await until(() => channels.filter(launched).length === 3, "three launches after cancellation");
        assert.ok(!launched(first));
      } else if (scenario === "claimed") {
        await until(() => launched(first), "the committed launch");
        assert.match(await home.ok(["close-channel", first], undefined, session), /Closed the channel/);
      } else {
        await until(() => launched(first), "the reserved launch");
        assert.equal(channels.filter(launched).length, initial + 1);
      }
    } finally {
      writeFileSync(gate + ".go", "");
      for (const channel of channels) await away.run(["remote-sessions", "stop", channel]);
    }
  });
}

test("A-23: a renamed opener can still start a session with its verified keys", { skip }, async (t) => {
  const { home, away } = await twoMachines("rename");
  await home.ok(["devices", "rename", "new-name"]);
  const bin = mkdtempSync(join(relay.root, "rename-"));
  writeFileSync(join(bin, "codex"), "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 });
  const launch = await askAndAnswer(home, away, ["rename-away", "--program", "codex"], { PATH: bin + delimiter + SYSTEM_PATH });
  const channel = threadId(launch.stdout);
  t.after(async () => { await away.run(["remote-sessions", "stop", channel]); });
  assert.equal(launch.code, 0, launch.stderr);
  assert.match(launch.stdout, /channel on rename-away connected/);
  const [end] = JSON.parse(readFileSync(join(away.home, "channels.json"), "utf8"));
  assert.equal(end.peer, "rename@acme.test/new-name/claude");
  assert.equal(end.trust, "full");
});

test("A-23: the watcher reports an exit before the startup hook joins", { skip }, async () => {
  const { home, away } = await twoMachines("early-exit");
  const programs = standIns(away);
  const result = await askAndAnswer(home, away, ["early-exit-away", "--program", "claude"], programs.env);
  assert.equal(result.code, 3, result.stdout);
  assert.match(result.stderr, /Modelhum session alert for Claude Code/);
  assert.doesNotMatch(result.stdout, /did not answer|connected\./);
  const alert = messageId(result.stderr);
  assert.match(await home.ok(["read", alert], undefined, claude("asks")), /Claude Code could not join the channel/);
  await away.ok(["watch", "--once"], undefined, programs.env);
  assert.doesNotMatch(await home.ok(["inbox"], undefined, claude("asks")), /msg_/);
});

test("A-23: a lost join receipt is reconciled without launching or posting twice", { skip: skip || !!process.env.MODELHUM_TEST_RELAY }, async (t) => {
  const { home, away } = await twoMachines("receipt");
  const bin = mkdtempSync(join(relay.root, "receipt-"));
  const trace = join(bin, "trace");
  writeFileSync(join(bin, "codex"), '#!/bin/sh\necho started >> "$TRACE"\nexec sleep 60\n', { mode: 0o755 });
  const host = claude("asks");
  const asked = await home.ok(["start-session-on-device", "receipt-away", "--program", "codex", "--wait", "0"], undefined, host);
  const channel = threadId(asked);
  t.after(async () => { await away.run(["remote-sessions", "stop", channel]); });
  let posts = 0;
  let dropped = false;
  const drop = (request: IncomingMessage, response: ServerResponse) => {
    if (request.method !== "POST" || request.url !== "/v1/messages" || ++posts !== 1) return;
    response.end = new Proxy(response.end, {
      apply(end, self, args) {
        if (response.statusCode !== 201) return Reflect.apply(end, self, args);
        dropped = true;
        response.destroy();
        return response;
      },
    });
  };
  server.prependListener("request", drop);
  try {
    await away.ok(["watch", "--once"], undefined, { PATH: bin + delimiter + SYSTEM_PATH, TRACE: trace });
    await until(() => existsSync(trace), "the program after the lost join receipt");
    assert.equal(dropped, true);
    assert.equal(posts, 1);
    assert.equal(readFileSync(trace, "utf8"), "started\n");
    const [end] = JSON.parse(readFileSync(join(away.home, "channels.json"), "utf8"));
    assert.equal(end.role, "joined");
    assert.equal(end.connectionId, messageId(await home.ok(["inbox", "--channel", channel], undefined, host)));
  } finally {
    server.off("request", drop);
  }
});

test("A-23: when a join cannot reach the relay the watcher reports it and the program never runs", { skip: skip || !!process.env.MODELHUM_BIN || !!process.env.MODELHUM_TEST_RELAY }, async () => {
  const { home, away } = await twoMachines("failed-join");
  const programs = standIns(away);
  const stub = join(away.userHome, "fail-post.cjs");
  writeFileSync(stub, `
    if (process.argv.includes("notice") && process.argv.includes("join")) {
      const send = globalThis.fetch;
      globalThis.fetch = (url, options) => {
        if (options.method === "POST" && url.endsWith("/v1/messages")) throw new Error("unavailable");
        return send(url, options);
      };
    }
  `);
  const result = await askAndAnswer(home, away, ["failed-join-away", "--program", "codex"], {
    ...programs.env, NODE_OPTIONS: "--require=" + stub,
  });
  assert.equal(result.code, 3, result.stdout);
  assert.match(result.stderr, /Modelhum session alert for Codex/);
  assert.equal(existsSync(programs.log), false);
});

test("A-23: the watcher reports a failed launch even when the relay kept the join and both answers were lost", { skip: skip || !!process.env.MODELHUM_BIN || !!process.env.MODELHUM_TEST_RELAY }, async () => {
  const { home, away } = await twoMachines("lost-twice");
  const programs = standIns(away);
  const stub = join(away.userHome, "lose-answers.cjs");
  writeFileSync(stub, `
    if (process.argv.includes("notice") && process.argv.includes("join")) {
      const send = globalThis.fetch;
      globalThis.fetch = async (url, options) => {
        const answer = await send(url, options);
        if (answer.ok && url.includes("/v1/messages")) {
          require("node:fs").appendFileSync(process.env.TRACE, options.method + "\\n");
          throw new Error("lost response");
        }
        return answer;
      };
    }
  `);
  const session = claude("asks");
  const asked = await home.ok(["start-session-on-device", "lost-twice-away", "--program", "codex", "--wait", "0"], undefined, session);
  const channel = threadId(asked);
  const trace = join(away.userHome, "requests");
  const env = { ...programs.env, NODE_OPTIONS: "--require=" + stub, TRACE: trace };
  await away.ok(["watch", "--once"], undefined, env);
  await until(() => existsSync(trace) && readFileSync(trace, "utf8") === "POST\nGET\n", "both lost replies");
  const messages: string[] = [];
  for (let i = 0; i < 5 && messages.length < 2; i++) {
    await away.ok(["watch", "--once"], undefined, env);
    const inbox = await home.ok(["inbox", "--channel", channel], undefined, session);
    for (const id of new Set(inbox.match(/msg_\w+/g))) messages.push(await home.ok(["read", id], undefined, session));
  }
  assert.equal(messages.length, 2);
  assert.equal(messages.filter((m) => m.includes("Codex could not join the channel")).length, 1);
  assert.equal(existsSync(programs.log), false);
});
