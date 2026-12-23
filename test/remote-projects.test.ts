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

function plugin(t: TestContext, mini: ReturnType<typeof machine>, pid: number, cwd: string) {
  const dir = join(mini.userHome, ".claude", "sessions");
  mkdirSync(dir, { recursive: true });
  const id = randomUUID();
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id, CLAUDE_PID: String(pid) };
  const file = join(dir, pid + ".json");
  writeFileSync(file, JSON.stringify({ pid, sessionId: id, cwd, name: "private title" }), { mode: 0o600 });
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
  assert.deepEqual(found.sessions, [{ id: session.id, persistent: true, wake: false, name: "private title" }]);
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
  assert.deepEqual(found.sessions, [{ id: first.id, persistent: true, wake: false, name: "private title" }]);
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
  for (const { id } of [first, second]) assert.ok(ambiguous.stderr.includes(`- "private title"  No idle wake hook.\n  ID: ${id}`), ambiguous.stderr);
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
