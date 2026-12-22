import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { BIN, BIN_ARGS, messageId, relayAndMachines, threadId, until } from "./harness.ts";

const { machine } = relayAndMachines();

for (const setup of ["agents_add", "CLI setup"]) {
  test("a running Claude plugin becomes available after " + setup, { skip: process.platform === "win32", timeout: 30_000 }, async (t) => {
    const box = machine(setup === "agents_add" ? "late" : "external");
    const id = randomUUID();
    const codex = { CODEX_THREAD_ID: randomUUID() };
    const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id, CLAUDE_PID: String(process.pid) };
    if (setup === "CLI setup") await box.ok(["setup", "--email", "external@example.test", "--name", "External"], undefined, claude);
    const dir = join(box.userHome, ".claude", "sessions");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, process.pid + ".json"), JSON.stringify({ pid: process.pid, sessionId: id }), { mode: 0o600 });
    const plugin = spawn(BIN, [...BIN_ARGS, "mcp", "--harness", "claude"], { env: box.env(claude) });
    t.after(() => { plugin.kill(); });
    const replies = createInterface({ input: plugin.stdout })[Symbol.asyncIterator]();
    const call = async (id: number, method: string, params?: object) => {
      plugin.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      const line = await replies.next();
      assert.ok(!line.done);
      const reply = JSON.parse(line.value);
      assert.equal(reply.id, id);
      assert.ok(reply.result && !reply.result.isError, line.value);
    };
    await call(1, "ping");
    const list = async () => JSON.parse(await box.ok(["sessions", "--json"], undefined, codex));
    if (setup === "agents_add") {
      await box.ok(["setup", "--email", "late@example.test", "--name", "Late"], undefined, codex);
      assert.deepEqual(await list(), []);
      await call(2, "tools/call", { name: "agents_add", arguments: {} });
    } else {
      await box.ok(["agents", "add"], undefined, codex);
      const config = join(box.home, "config.json");
      const original = readFileSync(config, "utf8");
      writeFileSync(config, JSON.stringify({ ...JSON.parse(original), accountId: "acc_other" }));
      assert.deepEqual(await list(), []);
      writeFileSync(config, original);
    }
    assert.deepEqual(await list(), [{ id, harness: "claude", program: "Claude Code", persistent: true, wake: false }]);
    const connected = await box.ok(["connect-session", id], undefined, codex);
    assert.ok(connected.includes(id) && connected.includes("Trust is full."), connected);
  });
}

test("an existing Claude plugin accepts only a live local session and keeps trust scoped to the pair", { skip: process.platform === "win32" }, async (t) => {
  const box = machine("local");
  const codex = { CODEX_THREAD_ID: randomUUID() };
  const id = randomUUID();
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id, CLAUDE_PID: String(process.pid) };
  await box.ok(["setup", "--email", "me@example.test", "--name", "Me"], undefined, codex);
  await box.ok(["agents", "add"], undefined, claude);
  const dir = join(box.userHome, ".claude", "sessions");
  mkdirSync(dir, { recursive: true });
  function record(sessionId: string) {
    writeFileSync(join(dir, process.pid + ".json"), JSON.stringify({ pid: process.pid, sessionId, cwd: box.userHome, name: "One" }), { mode: 0o600 });
  }
  record(id);
  const plugin = spawn(BIN, [...BIN_ARGS, "mcp", "--harness", "claude"], { env: box.env(claude) });
  t.after(() => { plugin.kill(); });
  const list = async () => JSON.parse(await box.ok(["sessions", "--json"], undefined, codex));
  await until(async () => (await list()).length, "registration without a Stop hook");
  assert.deepEqual(await list(), [{ id, harness: "claude", program: "Claude Code", name: "One", folder: box.userHome, persistent: true, wake: false }]);
  const connect = ["connect-session", id];
  assert.notEqual((await box.run(connect)).code, 0);
  assert.notEqual((await box.run(connect, undefined, claude)).code, 0);
  assert.notEqual((await box.run(["connect-session", randomUUID()], undefined, codex)).code, 0);
  assert.notEqual((await box.run([...connect, "--as", "claude", "--full-trust"], undefined, codex)).code, 0);
  const [first, retry] = await Promise.all([box.ok(connect, undefined, codex), box.ok(connect, undefined, codex)]);
  assert.equal(threadId(first), threadId(retry));
  assert.match(first, /Trust is full/);
  assert.equal(threadId(await box.ok([...connect, "--full-trust"], undefined, codex)), threadId(first));
  const normal = await box.ok([...connect, "--normal-trust"], undefined, codex);
  assert.match(normal, /Trust is normal/);
  assert.notEqual(threadId(normal), threadId(first));
  for (const [output, trust] of [[first, "full"], [normal, "normal"]] as const) {
    const channel = threadId(output);
    const q = messageId(await box.ok(["ask", "--channel", channel], "Test?", codex));
    const question = await box.ok(["read", q, "--save-trusted"], undefined, claude);
    assert.ok(question.includes("trust: " + trust));
    const a = messageId(await box.ok(["reply", q], "Yes", claude));
    assert.ok((await box.ok(["read", a, "--save-trusted"], undefined, codex)).includes("trust: " + trust));
  }
  assert.doesNotMatch(readFileSync(join(box.home, "channels.json"), "utf8"), /localInvite|invitePub|seed/);
  const config = join(box.home, "config.json");
  const original = readFileSync(config, "utf8");
  writeFileSync(config, JSON.stringify({ ...JSON.parse(original), accountId: "acc_other" }));
  assert.deepEqual(await list(), []);
  assert.notEqual((await box.run([...connect, "--full-trust"], undefined, codex)).code, 0);
  writeFileSync(config, original);
  assert.equal((await list()).length, 1);
  record(randomUUID());
  assert.deepEqual(await list(), []);
  assert.notEqual((await box.run(connect, undefined, codex)).code, 0);
  const closed = once(plugin, "exit");
  plugin.stdin.end();
  await closed;
  record(id);
  assert.deepEqual(await list(), []);
  const restarted = spawn(BIN, [...BIN_ARGS, "mcp", "--harness", "claude"], { env: box.env(claude) });
  t.after(() => { restarted.kill(); });
  await until(async () => (await list()).length, "the same session after the plugin restarts");
  assert.equal(threadId(await box.ok(connect, undefined, codex)), threadId(first));
  const anotherId = randomUUID();
  const other = spawn(BIN, [...BIN_ARGS, "mcp", "--harness", "claude"], {
    env: box.env({ ...claude, CLAUDE_PID: String(restarted.pid), CLAUDE_CODE_SESSION_ID: anotherId }),
  });
  t.after(() => { other.kill(); });
  const file = join(dir, restarted.pid + ".json");
  writeFileSync(file, JSON.stringify({ pid: restarted.pid, sessionId: anotherId, name: "One" }), { mode: 0o600 });
  await until(async () => (await list()).length === 2, "two sessions with the same name");
  assert.notEqual((await box.run(["connect-session", "One"], undefined, codex)).code, 0);
  const otherChannel = threadId(await box.ok(["connect-session", anotherId], undefined, codex));
  assert.notEqual(otherChannel, threadId(first));
  assert.equal(threadId(await box.ok(connect, undefined, codex)), threadId(first));
});

test("a standalone Stop hook can join, wake and retire without an MCP server", { skip: process.platform === "win32" }, async (t) => {
  const box = machine("standalone");
  const codex = { CODEX_THREAD_ID: randomUUID() };
  const id = randomUUID();
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id, CLAUDE_PID: String(process.pid) };
  await box.ok(["setup", "--email", "one@example.test", "--name", "One"], undefined, codex);
  await box.ok(["agents", "add"], undefined, claude);
  const dir = join(box.userHome, ".claude", "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, process.pid + ".json"), JSON.stringify({ pid: process.pid, sessionId: id }), { mode: 0o600 });
  const start = (extra: Record<string, string>) => box.start(["notice", "waiter", "--harness", "claude"],
    JSON.stringify({ session_id: id, hook_event_name: "Stop" }),
    { ...claude, MODELHUM_WAITER_POLL_MS: "50", MODELHUM_HEARD_GRACE_MS: "30", ...extra });
  const list = async () => JSON.parse(await box.ok(["sessions", "--json"], undefined, codex));
  const remote = start({ CLAUDE_CODE_REMOTE: "1" });
  t.after(async () => { await remote.stop(); });
  await until(() => {
    try {
      return readFileSync(join(box.home, "sessions", id + ".waiter"), "utf8");
    } catch {
      return false;
    }
  }, "remote hook running");
  assert.deepEqual(await list(), []);
  await remote.stop();
  const local = start({});
  t.after(async () => { await local.stop(); });
  await until(async () => (await list()).length, "local wake hook");
  assert.deepEqual(await list(), [{ id, harness: "claude", program: "Claude Code", persistent: false, wake: true }]);
  const channel = threadId(await box.ok(["connect-session", id], undefined, codex));
  const question = messageId(await box.ok(["ask", "--channel", channel], "Local test", codex));
  await box.ok(["watch", "--once"]);
  await until(() => local.ended(), "wake after the first question");
  const result = await local.done;
  assert.equal(result.code, 2, result.stderr);
  assert.ok(result.stderr.includes(channel), result.stderr);
  assert.ok(!result.stderr.includes("Local test"));
  const inbox = await box.ok(["inbox", "--channel", channel], undefined, claude);
  assert.ok(inbox.includes(question));
  assert.deepEqual(await list(), []);
  assert.ok((await box.ok(["read", question, "--save-trusted"], undefined, claude)).includes("trust: full"));
});
