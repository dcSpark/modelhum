import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { installClient, messageId, relayAndMachines, threadId, until } from "../harness.ts";
import { codexServer } from "./codex.ts";
import { grokBot } from "./grok.mjs";
import { models } from "./models.mjs";

assert.match(process.env.HOME, /^\/tmp\/modelhum-local\.\w+$/, "Use sh test/local-sessions/run.sh");
const { machine } = relayAndMachines();
const native = process.env.MODELHUM_CLAUDE_INBOX === "1";

test("existing sessions exchange a question and a reply via " + (native ? "Claude inbox" : "asyncRewake") + " and Codex queue", { timeout: 120000 }, async (t) => {
  const box = machine("sandbox");
  const env = box.env({
    PATH: installClient(box, "0.0.0"),
    SHELL: "/bin/bash",
    CI: "1",
    CODEX_HOME: join(box.userHome, ".codex"),
    CLAUDE_CONFIG_DIR: join(box.userHome, ".claude"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    MODELHUM_NO_APP: "1",
    MODELHUM_NO_DESKTOP: "1",
    MODELHUM_CLAUDE_INBOX: native ? "1" : "0",
  });
  mkdirSync(env.CODEX_HOME);
  mkdirSync(env.CLAUDE_CONFIG_DIR);
  writeFileSync(join(env.HOME, ".bash_profile"), 'export PATH="' + env.PATH + '"\n');
  await box.ok(["setup", "--email", "sandbox@acme.test", "--name", "sandbox"], undefined, { CODEX_THREAD_ID: "setup" });
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: randomUUID() };
  const otherClaude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: randomUUID() };
  await box.ok(["agents", "add"], undefined, claude);
  await box.ok(["notices", "on"]);
  const watcher = box.start(["watch"]);
  t.after(() => watcher.stop());

  const codexTurns = [], claudeTurns = [];
  let channel, failure;
  function start(name, args, env) {
    const child = spawn(name, args, { env, cwd: env.HOME, detached: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (e) => { failure ??= e; });
    child.on("exit", (code) => { failure ??= new Error(name + " exited " + code + "\n" + stderr.slice(-500)); });
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null && child.pid) process.kill(-child.pid, "SIGTERM");
    });
    return child;
  }
  const waitFor = (done, what) => until(() => {
    if (failure) throw failure;
    return done();
  }, what, 30000);

  function checkNotice(agent, message, body) {
    assert.ok(message.includes("Modelhum notice:") && message.includes(channel), agent + " did not receive a channel notice");
    assert.ok(!message.includes(body), "The notice must not include message text");
    if (agent === "claude") assert.equal(message.includes("Another Claude session sent a message"), native);
    else assert.ok(message.includes("Automatic notification from modelhum"));
  }

  function* ask(agent, exchange) {
    const sent = yield { command: "echo " + exchange.request + " | modelhum ask --channel " + channel };
    exchange.question = messageId(sent);
    assert.ok(sent.includes("modelhum follow " + exchange.question));
    const notice = yield { text: "Question sent" };
    checkNotice(agent, notice, exchange.response);
    const followed = yield { command: "modelhum follow " + exchange.question };
    assert.ok(followed.includes(exchange.answer));
    const read = yield { command: "modelhum read " + exchange.answer + " --save-trusted" };
    assert.ok(read.includes(exchange.response) && read.includes("trust: full") && read.includes("in reply to " + exchange.question));
    return yield { text: "Answer received" };
  }

  function* reply(agent, notice, exchange) {
    checkNotice(agent, notice, exchange.request);
    const inbox = yield { command: "modelhum inbox --channel " + channel };
    assert.ok(inbox.includes(exchange.question));
    const read = yield { command: "modelhum read " + exchange.question + " --save-trusted" };
    assert.ok(read.includes(exchange.request) && read.includes("trust: full") && read.includes("modelhum reply " + exchange.question));
    const sent = yield { command: "echo " + exchange.response + " | modelhum reply " + exchange.question };
    exchange.answer = messageId(sent);
    assert.notEqual(exchange.answer, exchange.question);
    return yield { text: "Answer sent" };
  }

  const first = { request: "ALPHA", response: "BETA" };
  const second = { request: "GAMMA", response: "DELTA" };
  const active = { request: "EPSILON", response: "ZETA" };
  const forClaude = { request: "ETA", response: "THETA" };
  const forCodex = { request: "IOTA", response: "KAPPA" };
  function* codexSteps() {
    yield { text: "Codex ready" };
    const listed = yield { command: "modelhum sessions --json" };
    for (const peer of [claude, otherClaude]) assert.ok(listed.includes(peer.CLAUDE_CODE_SESSION_ID));
    const joined = yield { command: "modelhum connect-session " + claude.CLAUDE_CODE_SESSION_ID + " --full-trust" };
    assert.ok(joined.includes("Trust is full."), joined);
    channel = threadId(joined);
    assert.notEqual(channel, otherChannel);
    const notice = yield* ask("codex", first);
    yield* reply("codex", notice, second);
    const duringTool = yield { command: "echo task-complete" };
    assert.ok(duringTool.includes('"role":"developer"') && duringTool.includes("task-complete"));
    const fromBot = yield* reply("codex", duringTool, active);
    yield* reply("codex", fromBot, forCodex);
  }
  function* claudeSteps() {
    const notice = yield { text: "Claude ready" };
    yield* reply("claude", notice, first);
    yield* ask("claude", second);
    const fromBot = yield* ask("claude", active);
    yield* reply("claude", fromBot, forClaude);
  }
  const scripts = { claude: claudeSteps(), codex: codexSteps() };
  const base = await models(t, async (agent, message) => {
    if (agent === "codex" && message.includes("Run a task")) {
      promptClaude("Ask a question while Codex works");
      await waitFor(() => active.question && readFileSync(join(box.home, "watch.json"), "utf8").includes(active.question), "the watcher to see the question");
    }
    if (message.includes("Start the other session")) return { text: "Other session ready" };
    const { value, done } = scripts[agent].next(message);
    assert.ok(!done, agent + " received another turn");
    return value;
  }, (error) => { failure ??= error; });
  const startThread = await codexServer(t, start, env, base, (id, turn) => {
    if (turn.status !== "completed") failure ??= new Error(JSON.stringify(turn.error));
    codexTurns.push(id);
  });
  async function connect(thread, peer) {
    const opened = await box.ok(["create-channel-here", "--full-trust"], undefined, { CODEX_THREAD_ID: thread.id });
    const line = /modelhum (connect-to-channel [^\n]+)/.exec(opened)[1];
    await box.ok(line.split("  #")[0].trim().split(" "), undefined, peer);
    return threadId(opened);
  }

  function startClaude(peer) {
    const child = start("claude", [
      "-p", "--verbose", "--session-id", peer.CLAUDE_CODE_SESSION_ID, "--input-format", "stream-json",
      "--output-format", "stream-json", "--strict-mcp-config",
      "--mcp-config", JSON.stringify({ mcpServers: { modelhum: { command: join(box.home, "bin/modelhum"), args: ["mcp", "--harness", "claude"] } } }), "--no-chrome", "--allowedTools", "Bash", "--model", "claude-sonnet-4-6",
    ], { ...env, ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "local-test" });
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = JSON.parse(line);
      if (event.type === "result") {
        if (event.is_error) failure ??= new Error(event.result);
        claudeTurns.push(event.session_id);
      }
    });
    return (content) => child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
  }

  const codex = await startThread();
  const otherCodex = await startThread();
  const otherChannel = await connect(otherCodex, otherClaude);
  const promptClaude = startClaude(claude);
  promptClaude("Start Claude");
  await codex.prompt("Start Codex");
  await waitFor(() => claudeTurns.length && codexTurns.length, "both idle sessions");
  startClaude(otherClaude)("Start the other session");
  await otherCodex.prompt("Start the other session");
  await waitFor(() => claudeTurns.length === 2 && codexTurns.length === 2, "two idle sessions on another channel");

  await waitFor(async () => {
    const sessions = JSON.parse(await box.ok(["sessions", "--json"])).filter((s) => s.harness === "claude");
    return sessions.length === 2 && sessions.every((s) => s.persistent && s.wake);
  }, "two idle, registered Claude Code sessions");
  await codex.prompt("Send a question to Claude");
  await waitFor(() => codexTurns.length === 4 && claudeTurns.length === 3, "Claude's automatic reply");
  promptClaude("Send a question to Codex");
  await waitFor(() => codexTurns.length === 5 && claudeTurns.length === 5, "the automatic reply from Codex");
  await codex.prompt("Run a task");
  await waitFor(() => codexTurns.length === 6 && claudeTurns.length === 7, "a reply from an active turn");
  const bot = await grokBot(machine, box, channel, codex.id);
  for (const [agent, exchange, turns] of [["claude", forClaude, claudeTurns], ["codex", forCodex, codexTurns]]) {
    const count = turns.length;
    exchange.question = await bot.ask(agent, exchange.request);
    await waitFor(() => turns.length === count + 1, agent + " to reply to Grok Bot");
    const answer = await bot.check(agent, exchange.question, exchange.response);
    assert.equal(answer, exchange.answer);
    t.diagnostic("Grok Bot asked " + exchange.question + " and read " + answer + " from " + agent);
  }
  const expected = (main, other) => [main, other, main, main, main, main, main];
  assert.deepEqual(codexTurns, expected(codex.id, otherCodex.id));
  assert.deepEqual(claudeTurns, [...expected(claude.CLAUDE_CODE_SESSION_ID, otherClaude.CLAUDE_CODE_SESSION_ID), claude.CLAUDE_CODE_SESSION_ID]);
  assert.ok(scripts.codex.next().done && scripts.claude.next().done);
  t.diagnostic("Codex " + codex.id + " and Claude " + claude.CLAUDE_CODE_SESSION_ID + " kept the same session IDs");
  t.diagnostic("Codex received " + active.question + " and replied " + active.answer + " in the same active turn");
  t.diagnostic("Both sessions on the other channel stayed idle");
  t.diagnostic("Codex asked " + first.question + " and Claude replied " + first.answer);
  t.diagnostic("Claude asked " + second.question + " and Codex replied " + second.answer);
});
