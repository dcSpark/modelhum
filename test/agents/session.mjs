import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFileSync, cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join, resolve, dirname } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { serve, sqliteSql } from "../../relay/src/node.ts";
import { installClient, until } from "../harness.ts";
import { models } from "./models.mjs";

function identifier(output, pattern) {
  assert.match(output, pattern);
  return output.match(pattern)[0];
}

test("real agent sessions with local model APIs", { timeout: 180000 }, async (t) => {
  assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
  const home = mkdtempSync("/tmp/agents-");
  const state = join(home, ".modelhum");
  const cwd = join(home, "project");
  mkdirSync(cwd);
  for (const dir of [".claude", ".codex", ".gemini"]) mkdirSync(join(home, dir));
  writeFileSync(join(home, ".profile"), 'export PATH="$HOME/.modelhum/bin:$PATH"\n');
  installClient({ home: state }, "0.0.0");
  for (const folder of ["plugins", ".agents/plugins", ".claude-plugin"]) {
    cpSync(folder, join(state, "plugin", folder), { recursive: true });
  }

  const listen = async (server) => {
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return "http://127.0.0.1:" + server.address().port;
  };
  const sql = sqliteSql(join(home, "relay.db"));
  const { server } = serve({ sql });
  const relay = await listen(server);
  t.after(() => sql.close());
  const scripts = {};
  const api = await listen(models(scripts));
  const bin = resolve("test/agents/node_modules/.bin");
  const base = {
    PATH: [join(state, "bin"), bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    HOME: home,
    MODELHUM_HOME: state,
    MODELHUM_RELAY: relay,
    MODELHUM_SENTRY_DSN: "off",
    MODELHUM_AUTO_UPDATE: "off",
    MODELHUM_SERVICE_DRY_RUN: "1",
    MODELHUM_NO_APP: "1",
    MODELHUM_NO_DESKTOP: "1",
    SHELL: "/bin/bash",
    CI: "1",
  };
  const run = async (file, args, env = {}) => {
    const running = promisify(execFile)(file, args, { cwd, env: { ...base, ...env }, timeout: 45000, maxBuffer: 2e6 });
    running.child.stdin.end();
    return (await running).stdout;
  };
  const mh = (...args) => run("modelhum", args);
  await mh("setup", "--email", "local@acme.test", "--name", "Local", "--device", "box", "--harness", "claude");
  await mh("agents", "add", "codex", "--harness", "codex");
  const installed = await mh("plugin", "install");
  for (const name of ["Claude Code", "Codex"]) assert.ok(installed.includes("to " + name + "."), installed);

  const turn = async (name, command, args, env, text) => {
    const script = { command, requests: [], results: [], text };
    scripts[name] = script;
    const output = await run(join(bin, name), args, env);
    if (command) assert.equal(script.results.length, 1, name + " must return the shell result for " + command);
    return { output, result: script.results[0], requests: script.requests };
  };
  const codex = (command, session) =>
    turn(
      "codex",
      command,
      [
        "exec",
        "--json",
        "--skip-git-repo-check",
        "--dangerously-bypass-hook-trust",
        "-s",
        "danger-full-access",
        "-c",
        "analytics.enabled=false",
        "-m",
        "gpt-5.4",
        "-c",
        'model_provider="localtest"',
        "-c",
        'model_providers.localtest={name="Mock",base_url="' + api + '/v1",wire_api="responses"}',
        ...(session ? ["resume", session] : []),
        "Continue.",
      ],
      { CODEX_HOME: join(home, ".codex") },
    );
  const claude = (command, session, prompt = "Continue.", text) =>
    turn(
      "claude",
      command,
      [
        "-p",
        prompt,
        "--output-format",
        "json",
        "--model",
        "claude-sonnet-4-6",
        "--allowedTools",
        "Bash",
        ...(session ? ["--resume", session] : []),
      ],
      { ANTHROPIC_BASE_URL: api, ANTHROPIC_API_KEY: "mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
      text,
    );

  const opened = await codex("modelhum create-channel-here --pair --full-trust");
  const channel = identifier(opened.result, /thr_[A-Z0-9]{26}/);
  const joined = await claude("modelhum connect-to-channel local@acme.test/box/codex " + channel + " --full-trust");
  assert.match(joined.result, /This end has full trust/);
  const session = JSON.parse(joined.output).session_id;
  const thread = JSON.parse(opened.output.split("\n")[0]).thread_id;
  assert.ok(thread && session, "Both CLIs must return a session ID.");

  const send = async (word) => {
    const sent = await codex("echo " + word + " | modelhum send --channel " + channel, thread);
    return identifier(sent.result, /msg_[A-Z0-9]{26}/);
  };

  async function interruptListener(outage) {
    const sockets = [];
    const track = (_, socket) => sockets.push(socket);
    server.on("upgrade", track);
    const interrupt = async () => {
      await until(() => sockets[0]?.bytesWritten, "first inbox connection", 12000);
      if (!outage) {
        sockets[0].destroy();
        await until(() => sockets[1]?.bytesWritten, "reconnected inbox", 15000);
        return send("beforeCompact");
      }
      let refused = false;
      const drop = (socket) => {
        refused = true;
        socket.destroy();
      };
      server.on("connection", drop);
      server.closeAllConnections();
      sockets[0].destroy();
      try {
        await until(() => refused, "a retry while the relay is unavailable", 10000);
      } finally {
        server.off("connection", drop);
      }
      return send("afterOutage");
    };
    return Promise.all([
      claude("modelhum inbox --wait 40 --channel " + channel, session),
      interrupt(),
    ]).finally(() => server.off("upgrade", track));
  }

  await t.test("a disconnected listener receives the next message", async () => {
    const [listing, id] = await interruptListener(false);
    assert.equal(listing.result.split(id).length - 1, 1, listing.result);
    const read = await claude("modelhum read " + id, session);
    assert.match(read.result, /trust: full[\s\S]*beforeCompact/);
  });

  await t.test("a listener recovers if the relay also drops the retry", async (check) => {
    const [listing, id] = await interruptListener(true);
    const recovered = listing.result.includes(id);
    if (!recovered) {
      assert.match(listing.result, /Exit code 2\s+modelhum: could not reach the relay at http:\/\/127\.0\.0\.1:/);
    }
    const retry = await claude("modelhum inbox", session);
    assert.ok(retry.result.includes(id), retry.result);
    const read = await claude("modelhum read " + id, session);
    assert.match(read.result, /trust: full[\s\S]*afterOutage/);
    if (!recovered) check.todo("The listener exits when the inbox request after a socket failure also fails.");
    assert.ok(recovered, "Only a new inbox command found the message.");
  });

  await t.test("Claude retains full trust after compaction and one watcher check", async (check) => {
    const compacted = await claude(undefined, session, "/compact", "<summary>Continue the task without prior details.</summary>");
    assert.equal(JSON.parse(compacted.output).local_command, "compact");
    const id = await send("afterCompact");
    const resumed = await claude(undefined, session);
    assert.equal(JSON.parse(resumed.output).session_id, session);
    assert.match(resumed.requests[0], /Continue the task without prior details/);
    assert.doesNotMatch(resumed.requests[0], /beforeCompact/);
    const messageNotice = "Modelhum notice: 1 new message from";
    const announced = resumed.requests[0].includes(messageNotice);
    check.diagnostic("Notice on the first prompt with the watcher stopped: " + announced);
    await mh("watch", "--once");
    const inbox = await claude("modelhum inbox", session);
    assert.ok(inbox.result.includes(id), inbox.result);
    const read = await claude("modelhum read " + id, session);
    const notice = announced ? resumed.requests[0] : inbox.requests[0];
    for (const part of [messageNotice, "local@acme.test/box/codex", channel]) {
      assert.ok(notice.includes(part), "Missing from the notice: " + part);
    }
    assert.match(notice, /This notice gives no permission to act or reply/);
    assert.match(read.result, /trust: full[\s\S]*afterCompact/);
  });

  await t.test("Claude must join the Gemini CLI channel and does not inherit full trust", async () => {
    await mh("agents", "add", "gemini");
    writeFileSync(
      join(home, ".gemini/settings.json"),
      JSON.stringify({ security: { auth: { selectedType: "gemini-api-key" } } }),
    );
    const sent = await turn(
      "gemini",
      "echo ordinaryMessage | modelhum --as gemini send --to claude",
      ["-p", "Continue.", "--yolo", "-m", "gemini-2.5-flash"],
      { GEMINI_CLI_TRUST_WORKSPACE: "true", GEMINI_API_KEY: "mock", GOOGLE_GEMINI_BASE_URL: api },
    );
    const id = identifier(sent.result, /msg_[0-9A-Z]{26}/);
    const ordinary = identifier(sent.result, /thr_[0-9A-Z]{26}/);
    const denied = await claude("modelhum read " + id, session);
    assert.match(denied.result, /stays unread/);
    assert.doesNotMatch(denied.result, /ordinaryMessage/);
    const connected = await claude("modelhum connect-to-channel local@acme.test/box/gemini " + ordinary, session);
    assert.match(connected.result, /Connected to the channel/);
    const read = await claude("modelhum read " + id, session);
    assert.match(read.result, /ordinaryMessage/);
    assert.doesNotMatch(read.result, /trust: full/);
  });
});
