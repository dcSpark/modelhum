import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { claudeInbox } from "../plugins/claude-code/inbox.ts";
import { BIN, BIN_ARGS, messageId, relayAndMachines, sleep, threadId, until } from "./harness.ts";

const session = "test-session";
const notice = "Automatic Modelhum notice.";

async function fixture(t: TestContext, id = session) {
  const profile = mkdtempSync(join(tmpdir(), "cc-"));
  const path = join(profile, "inbox");
  const env = {
    CLAUDE_CONFIG_DIR: profile,
    CLAUDE_CODE_SESSION_ID: id,
    CLAUDE_PID: String(process.pid),
    CLAUDE_CODE_MESSAGING_SOCKET: path,
    CLAUDE_CODE_MESSAGING_TOKEN: "test-only",
  };
  mkdirSync(join(profile, "sessions"));
  const file = join(profile, "sessions", `${process.pid}.json`);
  const register = (sessionId: string, messagingSocketPath = path, status?: string) =>
    writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId, messagingSocketPath, status }), { mode: 0o600 });
  register(id);
  let received = "";
  const server = createServer((socket) => socket.on("data", (chunk) => { received += chunk; }));
  t.after(() => {
    if (server.listening) server.close();
    rmSync(profile, { recursive: true, force: true });
  });
  server.listen(path);
  await once(server, "listening");
  chmodSync(path, 0o600);
  async function read() {
    server.close();
    await once(server, "close");
    return received;
  }
  return { env, file, path, profile, register, read, received: () => received };
}

describe("Claude Code's local inbox", { skip: process.platform === "win32" }, () => {
  test("posts an authenticated notice to the hook's own session", async (t) => {
    const { env, read } = await fixture(t);
    const inbox = claudeInbox(session, env);
    assert.ok(inbox);
    assert.equal(JSON.stringify(inbox), "{}");
    assert.equal(await inbox.send(notice), true);
    const data = await read();
    assert.ok(data.endsWith("\n"));
    assert.deepEqual(data.trimEnd().split("\n").map((line) => JSON.parse(line)), [
      { type: "auth", token: "test-only" },
      { type: "user", message: { role: "user", content: notice } },
    ]);
  });

  test("requires a live local session with its own matching socket registration", async (t) => {
    const { env, file, register, read } = await fixture(t);
    assert.ok(claudeInbox(session, { ...env, CLAUDE_CODE_SESSION_ID: undefined }));
    assert.equal(claudeInbox("other", env), undefined);
    for (const change of [
      { CLAUDE_PID: undefined },
      { CLAUDE_CODE_MESSAGING_TOKEN: undefined },
      { CLAUDE_CODE_MESSAGING_SOCKET: undefined },
      { CLAUDE_CODE_RESTRICTED: "1" },
      { CLAUDE_CODE_REMOTE: "true" },
    ]) assert.equal(claudeInbox(session, { ...env, ...change }), undefined);
    register("other");
    assert.equal(claudeInbox(session, env), undefined);
    register(session, "other");
    assert.equal(claudeInbox(session, env), undefined);
    register(session);
    chmodSync(file, 0o666);
    assert.equal(claudeInbox(session, env), undefined);
    assert.equal(await read(), "");
  });

  test("does not send after the same process changes sessions", async (t) => {
    const { env, register, read } = await fixture(t);
    const inbox = claudeInbox(session, env);
    assert.ok(inbox);
    assert.equal(inbox.current(), true);
    register("other");
    assert.equal(inbox.current(), false);
    assert.equal(await inbox.send(notice), false);
    assert.equal(await read(), "");
  });

  test("a channel move while the connection opens cancels the notice", async (t) => {
    const { env, read } = await fixture(t);
    const inbox = claudeInbox(session, env);
    assert.ok(inbox);
    let held = true;
    const result = inbox.send(notice, () => held);
    held = false;
    assert.equal(await result, false);
    assert.equal(await read(), "");
  });

  test("an unavailable socket allows the hook to fall back in the same session", async (t) => {
    const { env, path, read } = await fixture(t);
    const inbox = claudeInbox(session, env);
    assert.ok(inbox);
    renameSync(path, path + "-offline");
    assert.equal(await read(), "");
    renameSync(path + "-offline", path);
    assert.equal(await inbox.send(notice), false);
    rmSync(path);
    assert.equal(await inbox.send(notice), false);
    assert.equal(inbox.current(), true);
  });

  test("does not send to a public, redirected or replaced socket", async (t) => {
    const { env, path, profile, read } = await fixture(t);
    chmodSync(profile, 0o755);
    assert.equal(claudeInbox(session, env), undefined);
    chmodSync(profile, 0o700);
    chmodSync(path, 0o666);
    assert.equal(claudeInbox(session, env), undefined);
    chmodSync(path, 0o600);
    const inbox = claudeInbox(session, env);
    assert.ok(inbox);
    renameSync(path, path + "-old");
    symlinkSync(path + "-old", path);
    assert.equal(await inbox.send(notice), false);
    rmSync(path);
    const replacement = createServer(() => assert.fail("sent to a different socket"));
    t.after(() => { replacement.close(); });
    replacement.listen(path);
    await once(replacement, "listening");
    chmodSync(path, 0o600);
    assert.equal(await inbox.send(notice), false);
    assert.equal(await read(), "");
  });
});

const { machine } = relayAndMachines();

for (const enabled of [true, false]) {
  test("the Claude Stop hook " + (enabled ? "uses its own inbox once" : "uses asyncRewake by default"), { skip: process.platform === "win32", timeout: 15_000 }, async (t) => {
    const name = enabled ? "socket" : "fallback";
    const app = machine(name);
    const { env, read } = await fixture(t);
    const codex = { CODEX_THREAD_ID: "codex" };
    const claude = { ...env, CLAUDECODE: "1" };
    await app.ok(["setup", "--email", name + "@acme.test", "--name", name], undefined, codex);
    await app.ok(["agents", "add"], undefined, claude);
    const invitation = await app.ok(["create-channel-here"], undefined, codex);
    const channel = threadId(invitation);
    await app.ok(/modelhum (connect-to-channel [^\n]+)/.exec(invitation)![1]!.split("  #")[0]!.trim().split(" "), undefined, claude);
    await app.ok(["ask", "--channel", channel], "Canary question", codex);
    await app.ok(["watch", "--once"]);
    const waiter = app.start(["notice", "waiter", "--harness", "claude"], JSON.stringify({ session_id: session, hook_event_name: "Stop" }), {
      ...claude, MODELHUM_CLAUDE_INBOX: enabled ? "1" : "0", MODELHUM_HEARD_GRACE_MS: "10", MODELHUM_WAITER_POLL_MS: "25",
    });
    t.after(async () => { await waiter.stop(); });
    const result = await waiter.done;
    assert.equal(result.code, enabled ? 0 : 2, result.stderr);
    const data = await read();
    if (enabled) {
      assert.equal(result.stderr, "");
      assert.equal(data.trim().split("\n").length, 2);
      assert.ok(data.includes(channel));
      assert.doesNotMatch(data, /Canary|acme.test|msg_/);
    } else {
      assert.equal(data, "");
      assert.ok(result.stderr.includes(channel));
    }
  });
}

/** A Claude Code session whose Modelhum MCP server runs, and no hook. Codex holds the other end of its channel. */
async function withoutHook(t: TestContext, name: string) {
  const id = randomUUID();
  const app = machine(name);
  const inbox = await fixture(t, id);
  const status = (now: string) => inbox.register(id, inbox.path, now);
  status("idle");
  const codex = { CODEX_THREAD_ID: randomUUID() };
  const claude = { ...inbox.env, CLAUDECODE: "1" };
  // The session is older than the setup of this computer, so its hook ended and nothing starts another.
  const server = spawn(BIN, [...BIN_ARGS, "mcp", "--harness", "claude"], { env: app.env({ ...claude, MODELHUM_HEARD_GRACE_MS: "10", MODELHUM_WAITER_POLL_MS: "25" }) });
  t.after(() => { server.kill(); });
  await app.ok(["setup", "--email", name + "@acme.test", "--name", name], undefined, codex);
  await app.ok(["agents", "add"], undefined, claude);
  await app.ok(["notices", "on"], undefined, claude);
  const sessions = async () => JSON.parse(await app.ok(["sessions", "--json"], undefined, codex)) as { id: string; wake: boolean }[];
  await until(async () => (await sessions()).length === 1, "the session");
  const channel = threadId(await app.ok(["connect-session", id], undefined, codex));
  const ask = async (text: string) => {
    const question = messageId(await app.ok(["ask", "--channel", channel], text, codex));
    await app.ok(["watch", "--once"]);
    return question;
  };
  const notices = () => inbox.received().split("\n").filter((line) => line.includes("Modelhum notice"));
  return { app, ask, channel, claude, id, notices, server, sessions, status };
}

const local = { skip: process.platform === "win32", timeout: 30_000 };

test("the MCP server wakes an idle Claude session that no hook watches, once for each message, and the next prompt still tells of it", local, async (t) => {
  const { app, ask, channel, claude, id, notices, server, sessions } = await withoutHook(t, "hookless");
  assert.deepEqual((await sessions()).map((s) => s.wake), [true]);
  await ask("Canary question");
  await until(() => notices().length === 1, "the wake");
  assert.ok(notices()[0]!.includes(channel));
  assert.doesNotMatch(notices()[0]!, /Canary|acme\.test|msg_/);
  await sleep(500);
  assert.equal(notices().length, 1, "one message wakes the session once");

  // Claude Code can hold the notice or drop it, so the message does not count as told.
  const prompt = await app.ok(["notice", "hook", "--harness", "claude"], JSON.stringify({ session_id: id, hook_event_name: "UserPromptSubmit" }), claude);
  assert.ok(prompt.includes("Modelhum notice: ") && prompt.includes(channel), prompt);

  await ask("Second question");
  await until(() => notices().length === 2, "the wake for the second message", 15_000);
  const closed = once(server, "exit");
  server.stdin.end();
  await closed;
});

test("the MCP server leaves a session alone while it works, while a hook waits, and while notices are off", local, async (t) => {
  const { app, ask, claude, id, notices, sessions, status } = await withoutHook(t, "quiet");
  const quiet = async (why: string) => {
    await sleep(500);
    assert.equal(notices().length, 0, why);
  };
  const waiter = join(app.home, "sessions", id + ".waiter");
  mkdirSync(join(app.home, "sessions"), { recursive: true });
  writeFileSync(waiter, String(process.pid));
  await ask("Canary question");
  await quiet("a hook waits");
  status("busy");
  rmSync(waiter);
  await quiet("the session works");
  await app.ok(["notices", "off"], undefined, claude);
  status("idle");
  await quiet("notices are off");
  assert.deepEqual((await sessions()).map((s) => s.wake), [false]);
  await app.ok(["notices", "on"], undefined, claude);
  await until(() => notices().length === 1, "the wake after all three ended");
});

test("a message that this session read, or that is on no channel of it, does not make the MCP server wake it", local, async (t) => {
  const { app, ask, claude, notices, status } = await withoutHook(t, "others");
  status("busy");
  const question = await ask("Canary question");
  await app.ok(["read", question, "--save-trusted"], undefined, claude);
  const other = { CODEX_THREAD_ID: randomUUID() };
  await app.ok(["send", "--to", "others@acme.test/others/claude"], "For any session", other);
  await app.ok(["watch", "--once"]);
  status("idle");
  await sleep(500);
  assert.equal(notices().length, 0);
});
