import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { claudeOn, codexOn, fakeModel, type Step } from "../fake-model.ts";
import { installClient, messageId, relayAndMachines, threadId, wrapped } from "../harness.ts";
import { interruptInbox } from "../inbox-faults.ts";

const { machine, relay, server: relayServer } = relayAndMachines();
type Agent = "claude" | "codex";

test("Claude Code and Codex exchange verified messages through socket drops", { timeout: 900_000 }, async (t) => {
  assert.equal(process.platform, "linux");
  assert.equal(process.env.MODELHUM_TEST_RELAY, undefined);
  const rounds = Number(process.env.MODELHUM_ROUNDS ?? 100);
  assert.ok(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 500);
  const host = machine("stress");
  const path = installClient(host, "0.0.0");
  await host.ok(["setup", "--email", "pair@acme.test", "--name", "pair"], undefined, { MODELHUM_HARNESS: "claude" });
  await host.ok(["agents", "add", "codex"], undefined, { MODELHUM_HARNESS: "codex" });
  await host.ok(["wake-limit", "rolling", "5", "1"]);
  const invitation = Promise.withResolvers<string>();
  const connected = Promise.withResolvers<void>();
  const sent = new Set<string>();
  const received = new Set<string>();
  let channel: string;
  let drops = 0;
  let reminders = 0;
  const failures = interruptInbox(t, relayServer, 503, () => drops);

  async function* steps(agent: Agent): AsyncGenerator<Step, void, string> {
    if (agent === "claude") {
      const created = yield { run: "modelhum create-channel-here --full-trust" };
      assert.match(created, /This end has full trust/, created);
      channel = threadId(created);
      const token = /--join ([A-Za-z0-9_-]{43})/.exec(created)?.[1];
      assert.ok(token);
      invitation.resolve(`modelhum connect-to-channel pair@acme.test/stress/claude ${channel} --join ${token} --full-trust --name tester`);
      await connected.promise;
    } else {
      const joined = yield { run: await invitation.promise };
      assert.match(joined, /This end has full trust/, joined);
      connected.resolve();
    }
    for (let n = 1; n <= rounds; n++) {
      if (agent === "claude" && (n - 1) % 20 === 0) {
        // The model reports a full context for this tool call. Claude Code runs its own compaction and SessionStart hook.
        const status = yield { run: "modelhum status", tokens: 98_000 };
        assert.ok(status.includes("modelhum inbox --channel " + channel), "missing recovery instructions after compaction");
        assert.ok(status.includes('read prints "trust: full" before the BEGIN line'));
        reminders++;
      }
      const payload = (from: Agent) => `${from}-${n}`;
      const send = () => ({ run: `printf '%s' '${payload(agent)}' | modelhum send --channel ${channel}` });
      if (agent === "claude") {
        const result = yield send();
        assert.match(result, /Sent message/, result);
        sent.add(messageId(result));
      }
      const inbox = yield { run: `modelhum inbox ${agent === "codex" ? "--listen" : "--wait 30"} --channel ${channel}` };
      assert.match(inbox, /(?:^|\n)1 unread message:/, inbox);
      const id = messageId(inbox);
      assert.ok(!received.has(id), `duplicate ${id}`);
      const read = yield { run: `modelhum read ${id} --save-trusted` };
      assert.match(read.split("-----BEGIN")[0]!, /^trust: full$/m, read);
      assert.equal(wrapped(read), payload(agent === "claude" ? "codex" : "claude"));
      received.add(id);
      if (agent === "codex") {
        const result = yield send();
        assert.match(result, /Sent message/, result);
        sent.add(messageId(result));
      }
    }
    yield { say: "Finished" };
  }
  const model = await fakeModel({ claude: () => steps("claude"), codex: () => steps("codex") });
  t.after(() => model.stop().catch(() => {}));
  const codexHome = join(host.userHome, ".codex");
  mkdirSync(codexHome, { recursive: true });
  const settings = JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "tee -a events.log | modelhum notice hook --harness claude" }] }] },
  });
  const env = host.env({
    PATH: path, CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: join(host.userHome, ".claude"),
    ...claudeOn(model.url, "claude"),
  });
  function run(agent: Agent, args: string[]) {
    const child = spawn(agent, args, { env, cwd: host.userHome, stdio: ["ignore", "pipe", "pipe"] });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    let log = "";
    for (const pipe of [child.stdout, child.stderr]) pipe.on("data", (s) => { log = (log + s).slice(-1600); });
    return new Promise<void>((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${agent} exited ${code}: ${log}`)));
    });
  }
  const timer = setInterval(() => {
    if (relay.sockets() && drops < Math.ceil(rounds / 10) && received.size >= drops * 20) {
      relay.dropSockets();
      drops++;
    }
  }, 50);
  t.after(() => clearInterval(timer));
  await Promise.race([model.failed, Promise.all([
    run("claude", ["-p", "Run the test", "--model", "claude-sonnet-4-6", "--settings", settings, "--autocompact", "100000", "--allowedTools", "Bash", "--max-turns", String(rounds * 4 + 5)]),
    run("codex", ["exec", ...codexOn(model.url, "codex"), "-m", "gpt-5.4", "--json", "--skip-git-repo-check", "-s", "danger-full-access", "Run the test"]),
  ])]);
  await model.stop();
  const events: { session_id: string; source: string }[] = readFileSync(join(host.userHome, "events.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(new Set(events.map((event) => event.session_id)).size, 1);
  assert.equal(events.filter((event) => event.source === "compact").length, Math.ceil(rounds / 20));
  assert.equal(reminders, Math.ceil(rounds / 20));
  assert.equal(sent.size, rounds * 2);
  assert.deepEqual(received, sent);
  assert.equal(drops, Math.ceil(rounds / 10));
  assert.equal(failures(), drops);
  t.diagnostic(`${received.size} verified reads, ${drops} socket drops, ${failures()} failed refreshes, ${reminders} compactions`);
});
