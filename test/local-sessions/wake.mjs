import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { claudeOn, fakeModel } from "../fake-model.ts";
import { installClient, messageId, relayAndMachines, threadId, until } from "../harness.ts";

assert.match(process.env.HOME, /^\/tmp\/modelhum-local\.\w+$/, "Use sh test/local-sessions/run.sh");
const { machine } = relayAndMachines();

for (const mode of ["default", "bypassPermissions"]) {
  test("the MCP server wakes a session that took its last turn before this computer was set up again, in the mode " + mode, { timeout: 60000 }, async (t) => {
    const name = mode === "default" ? "late" : "bypass";
    const box = machine(name);
    const id = randomUUID();
    const env = box.env({
      PATH: installClient(box, "0.0.0"),
      SHELL: "/bin/bash",
      CI: "1",
      CLAUDE_CONFIG_DIR: join(box.userHome, ".claude"),
      DISABLE_AUTOUPDATER: "1",
      MODELHUM_NO_APP: "1",
      MODELHUM_NO_DESKTOP: "1",
    });
    mkdirSync(env.CLAUDE_CONFIG_DIR);
    writeFileSync(join(env.HOME, ".bash_profile"), 'export PATH="' + env.PATH + '"\n');
    const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id, CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR };
    const codex = { CODEX_THREAD_ID: randomUUID() };
    const setUp = async (email) => {
      await box.ok(["setup", "--email", email, "--name", name], undefined, codex);
      await box.ok(["agents", "add"], undefined, claude);
    };
    await setUp(name + "-before@acme.test");
    await box.ok(["notices", "on"], undefined, claude);
    await box.ok(["reset", "--local-only", "--yes"]);

    let failure, channel, question;
    const model = await fakeModel({ claude: function* () {
      const notice = yield { say: "Ready" };
      assert.ok(notice.includes("Modelhum notice") && notice.includes(channel) && !notice.includes("Canary"), notice);
      assert.ok(notice.includes("Another Claude session sent a message"), "it came through the inbox, not through a hook");
      const read = yield { run: "modelhum read " + question + " --save-trusted" };
      assert.ok(read.includes("Canary"), read);
      yield { say: "I read it" };
    } });
    t.after(() => model.stop().catch(() => {}));
    model.failed.catch((error) => { failure ??= error; });
    const child = spawn("claude", [
      "-p", "--verbose", "--session-id", id, "--input-format", "stream-json", "--output-format", "stream-json", "--strict-mcp-config",
      "--mcp-config", JSON.stringify({ mcpServers: { modelhum: { command: join(box.home, "bin/modelhum"), args: ["mcp", "--harness", "claude"] } } }),
      "--no-chrome", "--allowedTools", "Bash", "--model", "claude-sonnet-4-6", "--permission-mode", mode,
    ], { env: { ...env, ...claudeOn(model.url, "claude") }, cwd: env.HOME, detached: true });
    t.after(() => { if (child.exitCode === null && child.pid) process.kill(-child.pid, "SIGTERM"); });
    let stderr = "", turns = 0;
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("exit", (code) => { failure ??= new Error("claude exited " + code + "\n" + stderr.slice(-500)); });
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = JSON.parse(line);
      if (event.type !== "result") return;
      if (event.is_error) failure ??= new Error(event.result);
      turns++;
    });
    const waitFor = (done, what) => until(() => {
      if (failure) throw failure;
      return done();
    }, what, 25000);

    child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: "Start" } }) + "\n");
    await waitFor(() => turns === 1, "the only turn that the person starts");
    // The hook of that turn finds no setup and ends.
    await setUp(name + "@acme.test");
    const watcher = box.start(["watch"]);
    t.after(() => watcher.stop());
    await waitFor(async () => {
      const [session] = JSON.parse(await box.ok(["sessions", "--json"], undefined, codex));
      return session?.persistent && session.wake;
    }, "the session, which its MCP server can wake");
    channel = threadId(await box.ok(["connect-session", id], undefined, codex));
    question = messageId(await box.ok(["ask", "--channel", channel], "Canary", codex));
    await waitFor(() => turns === 2, "the wake");

    await new Promise((resolve) => setTimeout(resolve, 9000));
    assert.equal(turns, 2, "one message starts one turn");
    await model.stop();
  });
}
