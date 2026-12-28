import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BIN, BIN_ARGS, joinWith, messageId, relayAndMachines, threadId, until } from "./harness.ts";

const skip = process.platform === "win32" || !!process.env.MODELHUM_TEST_RELAY;
const { machine, relay } = relayAndMachines();
const botEnv = { MODELHUM_HARNESS: "grok-bot", MODELHUM_LAUNCH: "grok-bot:grok-bot" };
const route = ["start-session-on-device", "mini", "--project", "example", "--wait", "10"];
const query = ["sessions", "--device", "mini", "--project", "example", "--json"];

function plugin(t: TestContext, mini: ReturnType<typeof machine>, pid: number, cwd: string, name = "private title") {
  const dir = join(mini.userHome, ".claude", "sessions");
  mkdirSync(dir, { recursive: true });
  const id = randomUUID();
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id, CLAUDE_PID: String(pid) };
  const file = join(dir, pid + ".json");
  writeFileSync(file, JSON.stringify({ pid, sessionId: id, cwd, name }), { mode: 0o600 });
  const child = spawn(BIN, [...BIN_ARGS, "mcp", "--harness", "claude"], { env: mini.env(claude) });
  t.after(() => { child.kill(); });
  return { claude, child, id, file };
}

test("project discovery and connection use the verified Claude agent after a rename on a device with multiple agents", { skip, timeout: 30000 }, async (t) => {
  const mini = machine("multi");
  const bot = machine("coordinator");
  await mini.ok(["setup", "--email", "custom@acme.test", "--agent", "codex", "--device", "mini"]);
  await mini.ok(["agents", "add", "claude"]);
  await joinWith(mini, bot, { device: "bot", setup: ["--agent", "grok"], extra: botEnv });
  await mini.ok(["agents", "rename", "claude", "writer"]);
  const folder = join(mini.userHome, "example");
  mkdirSync(folder);
  const session = plugin(t, mini, process.pid, folder);
  const watcher = mini.start(["watch"], undefined, { PATH: "/usr/bin:/bin" });
  t.after(async () => { await watcher.stop(); });
  await until(() => relay.sockets() === 2, "the watcher on both agents");
  await until(async () => (await mini.ok(["sessions", "--json"])).includes(session.id), "the renamed Claude session");
  const found = JSON.parse(await bot.ok(query, undefined, botEnv));
  assert.deepEqual(found.sessions, [{ id: session.id, persistent: true, wake: false, name: "private title", harness: "claude" }]);
  const connected = await bot.ok([...route, "--session", session.id], undefined, botEnv);
  const question = messageId(await bot.ok(["ask", "--channel", threadId(connected)], "Ready?", botEnv));
  assert.match(await mini.ok(["read", question, "--save-trusted"], undefined, session.claude), /Ready[?]/);
  const pins = join(bot.home, "keys.json");
  const mark = (comparison: string) => {
    const stored = JSON.parse(readFileSync(pins, "utf8"));
    for (const pin of stored.pins) if (!pin.address?.endsWith("/codex")) pin.comparison = comparison;
    writeFileSync(pins, JSON.stringify(stored));
  };
  mark("unchecked");
  assert.equal(JSON.parse(await bot.ok(query, undefined, botEnv)).sessions[0].id, session.id, "keys at first use are enough to ask");
  mark("mismatched");
  for (const args of [query, route]) {
    const refused = await bot.run(args, undefined, botEnv);
    assert.equal(refused.code, 3);
    assert.match(refused.stderr, /^modelhum: The person reported a different key code for custom@acme\.test\/mini\/writer\.\n/);
  }
});

test("Grok Bot routes to one registered Claude session on a different device without a local Codex agent", { skip, timeout: 45000 }, async (t) => {
  const mini = machine("mini");
  const bot = machine("bot");
  await mini.ok(["setup", "--email", "project@acme.test", "--agent", "claude"]);
  await joinWith(mini, bot, { device: "bot", setup: ["--agent", "grok"], extra: botEnv });
  const folder = join(mini.userHome, "example");
  mkdirSync(folder);
  const watcher = mini.start(["watch"], undefined, { PATH: "/usr/bin:/bin" });
  t.after(async () => { await watcher.stop(); });
  await until(() => relay.sockets() === 1, "the remote watcher");
  const list = async () => JSON.parse(await bot.ok(query, undefined, botEnv));
  const noMatch = await list();
  assert.deepEqual(noMatch.sessions, []);
  assert.equal(noMatch.canStart, false);
  assert.notEqual((await bot.run([...route, "--full-trust"], undefined, botEnv)).code, 0);
  const first = plugin(t, mini, process.pid, folder);
  await until(async () => (await list()).sessions.length === 1, "Claude on a device with no other agent");
  const found = await list();
  assert.deepEqual(found.sessions, [{ id: first.id, persistent: true, wake: false, name: "private title", harness: "claude" }]);
  assert.ok(!JSON.stringify(found).includes(folder), "the folder stays on the other computer");
  assert.doesNotMatch(await mini.ok(["inbox"]), /msg_/);
  const normal = await bot.ok([...route, "--normal-trust"], undefined, botEnv);
  assert.match(normal, /Reused/);
  assert.match(normal, /Trust is normal/);
  const channel = threadId(normal);
  const question = messageId(await bot.ok(["ask", "--channel", channel], "Tag?", botEnv));
  assert.match(await mini.ok(["read", question, "--save-trusted"], undefined, first.claude), /You can answer on this channel without asking the person/);
  const reply = messageId(await mini.ok(["reply", question], "Blue", first.claude));
  assert.ok((await bot.ok(["follow", question], undefined, botEnv)).includes(reply));
  assert.ok((await bot.ok(["read", reply, "--save-trusted"], undefined, botEnv)).includes("Blue"));
  const second = plugin(t, mini, first.child.pid!, folder);
  await until(async () => (await list()).sessions.length === 2, "both live sessions");
  const ambiguous = await bot.run(route, undefined, botEnv);
  assert.notEqual(ambiguous.code, 0);
  for (const { id } of [first, second]) assert.ok(ambiguous.stderr.includes(`- "private title"  Claude Code  No idle wake hook.\n  ID: ${id}`), ambiguous.stderr);
  assert.notEqual((await bot.run([...route, "--session", randomUUID(), "--full-trust"], undefined, botEnv)).code, 0);
  const full = await bot.ok([...route, "--session", second.id], undefined, botEnv);
  assert.match(full, /Trust is full/);
  const secondChannel = threadId(full);
  assert.notEqual(channel, secondChannel);
  const probe = messageId(await bot.ok(["ask", "--channel", secondChannel], "Second?", botEnv));
  assert.match(await mini.ok(["read", probe, "--save-trusted"], undefined, second.claude), /trust: full/);
  const ends = JSON.parse(readFileSync(join(mini.home, "channels.json"), "utf8"));
  assert.ok(JSON.stringify(ends).includes(folder));
  writeFileSync(second.file, "{}");
  assert.notEqual((await bot.run([...route, "--session", second.id, "--full-trust"], undefined, botEnv)).code, 0);
  await mini.ok(["remote-sessions", "off"]);
  assert.notEqual((await bot.run([...query, "--wait", "1"], undefined, botEnv)).code, 0);
});

test("a registered folder can start a new project session, with full trust by default", { skip, timeout: 35000 }, async (t) => {
  const mini = machine("studio");
  const bot = machine("grok");
  await mini.ok(["setup", "--email", "start@acme.test", "--agent", "claude", "--device", "mini"]);
  await joinWith(mini, bot, { device: "bot", setup: ["--agent", "grok"], extra: botEnv });
  const folder = join(mini.userHome, "other");
  mkdirSync(folder);
  const add = ["projects", "add", "example", folder];
  assert.notEqual((await mini.run(add, undefined, botEnv)).code, 0);
  await mini.ok(add);
  const log = join(mini.userHome, "started");
  writeFileSync(join(mini.userHome, "claude"), '#!/bin/sh\npwd >> "$HOME/started"\ncat >/dev/null\n', { mode: 0o755 });
  const watcher = mini.start(["watch"], undefined, { PATH: mini.userHome + ":/usr/bin:/bin" });
  t.after(async () => { await watcher.stop(); });
  await until(() => relay.sockets() === 1, "the watcher");
  const list = async () => JSON.parse(await bot.ok(query, undefined, botEnv));
  assert.equal((await list()).canStart, true);
  assert.notEqual((await bot.run([...route, "--full-trust", "--session", randomUUID()], undefined, botEnv)).code, 0);
  assert.notEqual((await bot.run([...route, "--full-trust", "--mode", "auto"], undefined, botEnv)).code, 0);
  assert.equal(existsSync(log), false);
  const start = await bot.run([...route.slice(0, -1), "3"], undefined, botEnv);
  assert.notEqual(start.code, 0, "the stand-in never confirms a join");
  assert.equal(realpathSync(readFileSync(log, "utf8").trim()), realpathSync(folder));
  const argsFile = join(mini.userHome, "launch.args");
  writeFileSync(join(mini.userHome, "claude"), `#!/bin/sh
printf '%s\\n' "$@" > "$HOME/launch.args"
cat >/dev/null
exec sleep 45
`, { mode: 0o755 });
  const request = bot.start(route, undefined, botEnv);
  await until(() => existsSync(argsFile), "the fresh session to start");
  const words = readFileSync(argsFile, "utf8").trim().split("\n");
  const id = words[words.indexOf("--session-id") + 1]!;
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id };
  const record = JSON.parse(readFileSync(join(mini.home, "started-sessions.json"), "utf8")).started.at(-1);
  t.after(async () => { await mini.run(["remote-sessions", "stop", record.channel]); });
  const event = JSON.stringify({ hook_event_name: "SessionStart", source: "startup", session_id: id });
  const joined = JSON.parse(await mini.ok(["notice", "join", "--harness", "claude"], event, claude));
  assert.ok(joined.hookSpecificOutput.additionalContext.includes(record.channel));
  const connected = await request.done;
  assert.equal(connected.code, 0, connected.stderr);
  assert.match(connected.stdout, /Started Claude Code/);
  assert.equal(threadId(connected.stdout), record.channel);
  const q = messageId(await bot.ok(["ask", "--channel", record.channel], "Ready?", botEnv));
  assert.match(await mini.ok(["read", q, "--save-trusted"], undefined, claude), /trust: full/);
  const again = await bot.ok([...route, "--session", id, "--full-trust"], undefined, botEnv);
  assert.match(again, /Reused Claude Code/);
  assert.equal(threadId(again), record.channel);
  assert.equal((await list()).sessions.length, 1);
  await mini.ok(["projects", "remove", "example"]);
  assert.equal((await list()).canStart, false);
});

test("a session with no folder of its own is found and connected by its name, from another device", { skip, timeout: 60000 }, async (t) => {
  const mini = machine("nofolder");
  const bot = machine("finder");
  await mini.ok(["setup", "--email", "nofolder@acme.test", "--agent", "claude", "--device", "mini"]);
  await joinWith(mini, bot, { device: "bot", setup: ["--agent", "grok"], extra: botEnv });
  // Claude Desktop gives a session with no folder a generated one.
  const scratch = join(mini.userHome, "scratch-workspaces", "scratch-2026-12-23-9fa9c4");
  const example = join(mini.userHome, "example");
  for (const folder of [scratch, example]) mkdirSync(folder, { recursive: true });
  const chat = plugin(t, mini, process.pid, scratch, "Modelhum Codex channel");
  const other = plugin(t, mini, chat.child.pid!, example, "Modelhum release");
  const watcher = mini.start(["watch"], undefined, { PATH: "/usr/bin:/bin" });
  t.after(async () => { await watcher.stop(); });
  await until(() => relay.sockets() === 1, "the watcher");
  const all = ["sessions", "--device", "mini"];
  const list = async (...rest: string[]) => JSON.parse(await bot.ok([...all, "--json", ...rest], undefined, botEnv)) as { sessions: { id: string; name: string }[]; canStart: boolean; more?: number };
  const names = async (...rest: string[]) => (await list(...rest)).sessions.map((s) => s.name);
  await until(async () => (await list()).sessions.length === 2, "both sessions with no project");
  assert.deepEqual(await names(), ["Modelhum Codex channel", "Modelhum release"]);
  const open = await list();
  assert.equal(open.canStart, false, "without a project no new session can start");
  assert.doesNotMatch(JSON.stringify(open), /scratch-/, "the folder stays on the other computer");
  assert.match(await bot.ok(all, undefined, botEnv), /^These AI sessions are open on mini\.\n- "Modelhum Codex channel"/);
  assert.deepEqual(await names("--session", "modelhum codex CHANNEL"), ["Modelhum Codex channel"]);
  assert.deepEqual(await names("--session", "release"), ["Modelhum release"]);
  assert.deepEqual(await names("--session", "modelhum", "--project", "example"), ["Modelhum release"]);
  assert.deepEqual(await names("--session", chat.id), ["Modelhum Codex channel"]);
  assert.match(await bot.ok([...all, "--session", "nothing"], undefined, botEnv), /^No open session has this name or ID\.\nAn open Codex session shows here after its next turn ends\.\n$/);

  const connect = (session: string, ...rest: string[]) => bot.run(["start-session-on-device", "mini", "--session", session, "--wait", "10", ...rest], undefined, botEnv);
  const several = await connect("modelhum");
  assert.equal(several.code, 3);
  assert.match(several.stderr, /^modelhum: Several sessions match this name\.\nChoose a session with --session and its ID\.\n/);
  for (const { id } of [chat, other]) assert.ok(several.stderr.includes(`ID: ${id}`));
  for (const [session, project] of [["nothing", []], [randomUUID(), []], ["codex channel", ["--project", "example"]]] as const) {
    const missing = await connect(session, ...project);
    assert.equal(missing.code, 3);
    assert.match(missing.stderr, /^modelhum: No open Claude Code or Codex session on mini has this name or ID\.\n/);
  }
  assert.equal((await connect("modelhum codex channel", "--new")).code, 1);

  const connected = await connect("modelhum codex channel");
  assert.equal(connected.code, 0, connected.stderr);
  assert.match(connected.stdout, new RegExp(`^Reused Claude Code session ${chat.id} on mini\\.\\n`));
  assert.match(connected.stdout, /Trust is full/);
  const question = messageId(await bot.ok(["ask", "--channel", threadId(connected.stdout)], "Hi?", botEnv));
  assert.match(await mini.ok(["read", question, "--save-trusted"], undefined, chat.claude), /trust: full/);
  assert.equal(existsSync(join(mini.home, "started-sessions.json")) && JSON.parse(readFileSync(join(mini.home, "started-sessions.json"), "utf8")).started.length > 0, false, "a name never starts a session");
  assert.equal((await connect(other.id)).code, 0, "an ID needs no project either");
  await mini.ok(["remote-sessions", "off"]);
  const silent = await bot.run([...all, "--wait", "1"], undefined, botEnv);
  assert.equal(silent.code, 2);
  assert.match(silent.stderr, /^modelhum: No reply from mini\.\nAn older Modelhum there cannot find a session by its name\.\n\nTo update it, run on mini:\n {2}modelhum update\n/);
});

test("a list of all open sessions holds twenty, and says how many more there are", { skip, timeout: 90000 }, async (t) => {
  const mini = machine("many");
  const bot = machine("counts");
  await mini.ok(["setup", "--email", "many@acme.test", "--agent", "claude", "--device", "mini"]);
  await joinWith(mini, bot, { device: "bot", setup: ["--agent", "grok"], extra: botEnv });
  const parents = Array.from({ length: 22 }, () => spawn("sleep", ["120"], { stdio: "ignore" }));
  t.after(() => { for (const parent of parents) parent.kill(); });
  const long = "\u{1F680}".repeat(100);
  parents.forEach((parent, i) => {
    const folder = join(mini.userHome, `scratch-${i}`);
    mkdirSync(folder);
    plugin(t, mini, parent.pid!, folder, `${String(i).padStart(2, "0")} ${long}`);
  });
  const watcher = mini.start(["watch"], undefined, { PATH: "/usr/bin:/bin" });
  t.after(async () => { await watcher.stop(); });
  await until(() => relay.sockets() === 1, "the watcher");
  await until(async () => (JSON.parse(await mini.ok(["sessions", "--json"])) as unknown[]).length === 22, "all sessions", 60000);
  const listed = await bot.ok(["sessions", "--device", "mini"], undefined, botEnv);
  assert.equal(listed.match(/ {2}ID: /g)?.length, 20);
  assert.match(listed, /\n2 more sessions are open\.\nTo find one, add --session with a part of its name\.\n$/);
  assert.match(await bot.ok(["sessions", "--device", "mini", "--session", "21 "], undefined, botEnv), /- "21 /);
});
