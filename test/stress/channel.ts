import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { installClient, messageId, relayAndMachines, threadId, wrapped } from "../harness.ts";
import { interruptInbox } from "../inbox-faults.ts";

const { machine, relay, server: relayServer } = relayAndMachines();
type Agent = "claude" | "codex";
type Item = { type: string; name?: string; output?: string; content?: string | Item[]; text?: string };
type Request = { model: string; messages?: Item[]; input?: Item[]; tools?: Item[] };

function toolOutput(body: Request): string {
  if (body.messages) {
    const content = body.messages.at(-1)?.content;
    const value = Array.isArray(content) && content.find((i) => i.type === "tool_result")?.content;
    return Array.isArray(value) ? value.map((x) => x.text).join("\n") : value || "";
  }
  return body.input?.findLast((i) => i.type === "function_call_output")?.output ?? "";
}

function stream(agent: Agent, body: Request, id: number, command?: string): string {
  const events: { type: string; [key: string]: unknown }[] = [];
  if (agent === "claude") {
    const block = command
      ? { type: "tool_use", name: "Bash", id: `toolu_${id}`, input: {} }
      : { type: "text", text: "" };
    events.push(
      { type: "message_start", message: { id: `msg_${id}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: command === "modelhum status" ? 98000 : 50, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: block },
      { type: "content_block_delta", index: 0, delta: command ? { type: "input_json_delta", partial_json: JSON.stringify({ command }) } : { type: "text_delta", text: "<summary>Resume testing.</summary>" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: command ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } },
      { type: "message_stop" },
    );
  } else {
    const response = { id: `resp_${id}`, object: "response", model: body.model };
    const item = command
      ? { type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: "exec_command", arguments: JSON.stringify({ cmd: command, login: false, yield_time_ms: 30000 }) }
      : { type: "message", id: `msg_${id}`, role: "assistant", content: [{ type: "output_text", text: "Finished", annotations: [] }] };
    events.push(
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { ...response, status: "completed", output: [item], usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 } } },
    );
  }
  return events.map((event, sequence_number) => `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`).join("");
}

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
  const failed = Promise.withResolvers<never>();
  const sent = new Set<string>();
  const received = new Set<string>();
  let channel: string;
  let drops = 0;
  let reminders = 0;
  const failures = interruptInbox(t, relayServer, 503, () => drops);

  async function* steps(agent: Agent): AsyncGenerator<string, void, string> {
    if (agent === "claude") {
      const created = yield "modelhum create-channel-here --full-trust";
      assert.match(created, /This end has full trust/, created);
      channel = threadId(created);
      const token = /--join ([A-Za-z0-9_-]{43})/.exec(created)?.[1];
      assert.ok(token);
      invitation.resolve(`modelhum connect-to-channel pair@acme.test/stress/claude ${channel} --join ${token} --full-trust --name tester`);
      await connected.promise;
    } else {
      const joined = yield await invitation.promise;
      assert.match(joined, /This end has full trust/, joined);
      connected.resolve();
    }
    for (let n = 1; n <= rounds; n++) {
      if (agent === "claude" && (n - 1) % 20 === 0) {
        // The proxy reports a full context for this tool call. Claude Code runs its own compaction and SessionStart hook.
        const status = yield "modelhum status";
        assert.ok(status.includes("modelhum inbox --channel " + channel), "missing recovery instructions after compaction");
        assert.ok(status.includes('read prints "trust: full" before the BEGIN line'));
        reminders++;
      }
      const payload = (from: Agent) => `${from}-${n}`;
      const send = () => `printf '%s' '${payload(agent)}' | modelhum send --channel ${channel}`;
      if (agent === "claude") {
        const result = yield send();
        assert.match(result, /Sent message/, result);
        sent.add(messageId(result));
      }
      const inbox = yield `modelhum inbox ${agent === "codex" ? "--listen" : "--wait 30"} --channel ${channel}`;
      assert.match(inbox, /(?:^|\n)1 unread message:/, inbox);
      const id = messageId(inbox);
      assert.ok(!received.has(id), `duplicate ${id}`);
      const read = yield `modelhum read ${id} --save-trusted`;
      assert.match(read.split("-----BEGIN")[0]!, /^trust: full$/m, read);
      assert.equal(wrapped(read), payload(agent === "claude" ? "codex" : "claude"));
      received.add(id);
      if (agent === "codex") {
        const result = yield send();
        assert.match(result, /Sent message/, result);
        sent.add(messageId(result));
      }
    }
  }
  const tasks = { claude: steps("claude"), codex: steps("codex") };
  let serial = 0;
  const server = createServer(async (req, res) => {
    const route = req.url?.split("?")[0];
    if (req.method !== "POST" || (route !== "/v1/messages" && route !== "/v1/responses")) return res.writeHead(404).end();
    try {
      const agent = route === "/v1/messages" ? "claude" : "codex";
      const chunks: Buffer[] = [];
      for await (const part of req) chunks.push(part);
      const body: Request = JSON.parse(Buffer.concat(chunks).toString());
      const summary = agent === "claude" && JSON.stringify(body.messages?.at(-1) ?? "").includes("<summary>");
      const shell = agent === "claude" ? "Bash" : "exec_command";
      if (summary || !body.tools?.some((tool) => tool.name === shell)) {
        return res.writeHead(200, { "Content-Type": "text/event-stream" }).end(stream(agent, body, ++serial));
      }
      const step = await tasks[agent].next(toolOutput(body));
      res.writeHead(200, { "Content-Type": "text/event-stream" }).end(stream(agent, body, ++serial, step.done ? undefined : step.value));
    } catch (error) {
      failed.reject(error);
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const codexHome = join(host.userHome, ".codex");
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(join(codexHome, "config.toml"), `model = "gpt-5.4"
model_provider = "local"
[model_providers.local]
name = "local"
base_url = "${url}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[analytics]
enabled = false
`);
  const settings = JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "tee -a events.log | modelhum notice hook --harness claude" }] }] },
  });
  const env = host.env({
    PATH: path, CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: join(host.userHome, ".claude"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "local-test",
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
  await Promise.race([failed.promise, Promise.all([
    run("claude", ["-p", "Run the test", "--model", "claude-sonnet-4-6", "--settings", settings, "--autocompact", "100000", "--allowedTools", "Bash", "--max-turns", String(rounds * 4 + 5)]),
    run("codex", ["exec", "--json", "--skip-git-repo-check", "-s", "danger-full-access", "Run the test"]),
  ])]);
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
