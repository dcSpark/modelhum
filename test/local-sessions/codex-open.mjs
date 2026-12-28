import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { installClient, messageId, relayAndMachines, threadId, until } from "../harness.ts";
import { codexServer } from "./codex.mjs";
import { models } from "./models.mjs";

assert.match(process.env.HOME, /^\/tmp\/modelhum-local\.\w+$/, "Use sh test/local-sessions/run.sh");
const { machine } = relayAndMachines();

test("Claude Code finds an open Codex session by its name, connects, and its question starts a turn there", { timeout: 60000 }, async (t) => {
  const box = machine("sandbox");
  const env = box.env({ PATH: installClient(box, "0.0.0"), SHELL: "/bin/bash", CI: "1", CODEX_HOME: join(box.userHome, ".codex"), MODELHUM_NO_APP: "1", MODELHUM_NO_DESKTOP: "1" });
  mkdirSync(env.CODEX_HOME);
  writeFileSync(join(env.HOME, ".bash_profile"), 'export PATH="' + env.PATH + '"\n');
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: randomUUID() };
  await box.ok(["setup", "--email", "sandbox@acme.test", "--name", "sandbox"], undefined, claude);
  await box.ok(["agents", "add"], undefined, { CODEX_THREAD_ID: "setup" });
  await box.ok(["notices", "on", "--only", "codex"]);
  const watcher = box.start(["watch"]);
  t.after(() => watcher.stop());

  let failure, question, answer, server;
  const turns = [];
  function* steps() {
    const notice = yield { text: "Ready" };
    assert.ok(notice.includes("Automatic notification from modelhum") && !notice.includes("ALPHA"), notice);
    const read = yield { command: "modelhum read " + question + " --save-trusted" };
    assert.ok(read.includes("ALPHA") && read.includes("trust: full"), read);
    const sent = yield { command: "echo BETA | modelhum reply " + question };
    answer = messageId(sent);
    yield { text: "Answered" };
  }
  const script = steps();
  const base = await models(t, async (_agent, message) => {
    if (message.includes("Start the other thread")) return { text: "Other ready" };
    const { value, done } = script.next(message);
    assert.ok(!done, "another turn");
    return value;
  }, (error) => { failure ??= error; });
  const start = (name, args, e) => {
    server = spawn(name, args, { env: e, cwd: e.HOME, detached: true });
    t.after(() => { try { process.kill(-server.pid, "SIGKILL"); } catch {} });
    return server;
  };
  const startThread = await codexServer(t, start, env, base, (id) => turns.push(id));
  const wanted = await startThread();
  const other = await startThread();
  await wanted.prompt("Start this thread");
  await other.prompt("Start the other thread");
  await startThread.call("thread/name/set", { threadId: wanted.id, name: "Find the validation evidence" });
  const waitFor = (done, what) => until(() => {
    if (failure) throw failure;
    return done();
  }, what, 20000);
  await waitFor(() => turns.length === 2, "both turns");
  const list = async () => JSON.parse(await box.ok(["sessions", "--json"], undefined, claude));
  await waitFor(async () => (await list()).length === 2, "both open sessions");
  const found = (await list()).find((s) => s.name === "Find the validation evidence");
  assert.deepEqual([found?.id, found?.harness, found?.status, found?.wake], [wanted.id, "codex", "idle", true]);

  const channel = threadId(await box.ok(["connect-session", wanted.id], undefined, claude));
  question = messageId(await box.ok(["ask", "--channel", channel], "ALPHA", claude));
  await waitFor(() => answer && turns.length === 3, "the answer from Codex");
  assert.deepEqual(turns.slice(2), [wanted.id], "only the connected thread takes a turn");
  assert.match(await box.ok(["read", answer, "--save-trusted"], undefined, claude), /BETA/);

  await startThread.call("thread/archive", { threadId: other.id });
  await waitFor(async () => (await list()).every((s) => s.id === wanted.id), "the archived thread to leave the list");
  await waitFor(async () => (await list()).length === 1, "the thread that stays open");
  process.kill(server.pid, "SIGKILL");
  await waitFor(async () => (await list()).length === 0, "the list without a Codex that was killed");
  t.diagnostic("Codex " + wanted.id + " answered " + question + " with " + answer);
});
