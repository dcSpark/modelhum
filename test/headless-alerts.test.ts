import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { onPath } from "../client/src/codex.ts";
import { relayAndMachines, threadId } from "./harness.ts";

// On macOS, run MODELHUM_HEADLESS_TESTS=1 node --test test/headless-alerts.test.ts
const skip = process.platform !== "darwin" || process.env.MODELHUM_HEADLESS_TESTS !== "1" || !!process.env.MODELHUM_TEST_RELAY;
const { machine, relay } = relayAndMachines();

function refusal(model: string, authentication: boolean) {
  const message = authentication
    ? "You’re approved for Example, but this response cannot be shown as this session was not authenticated with one of your authorized hardware keys."
    : "This content was flagged for possible cybersecurity risk.";
  const events = model.startsWith("claude") ? [
    { type: "message_start", message: {
      id: "msg_test", type: "message", role: "assistant", model, content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 4, output_tokens: 0 },
    } },
    { type: "message_delta", delta: { stop_reason: "refusal", stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ] : [
    { type: "response.created", response: { id: "resp_test", object: "response", status: "in_progress", output: [] } },
    { type: "response.failed", response: {
      id: "resp_test", object: "response", status: "failed", output: [],
      error: { type: "invalid_request_error", code: "cyber_policy", message },
    } },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

for (const [name, program, model] of [
  ["sonnet", "claude", "claude-sonnet-4-6"],
  ["opus", "claude", "claude-opus-4-7"],
  ["fable", "claude", "claude-fable-5"],
  ["codex", "codex", "gpt-5.4"],
  ["authentication", "codex", "gpt-5.4"],
] as const) {
  const authentication = name === "authentication";
  test(`the installed ${program} reports a headless ${authentication ? "authentication error" : "refusal"} for ${model}`, { skip }, async (t) => {
    const binary = onPath(program);
    assert.ok(binary, `Install ${program} before running this test.`);
    const host = machine(name);
    const owner = program === "claude" ? "codex" : "claude";
    const parent: Record<string, string> = owner === "codex" ? { CODEX_THREAD_ID: "host" } : { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "host" };
    await host.ok(["setup", "--email", `${name}@acme.test`, "--agent", owner]);
    await host.ok(["agents", "add", program]);

    let served = false;
    const endpoint = program === "claude" ? "/v1/messages" : "/v1/responses";
    const server = createServer((req, res) => {
      req.resume();
      if (req.method === "POST" && req.url?.split("?")[0] === endpoint) {
        served = true;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(refusal(model, authentication));
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const port = (server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}`;
    const bin = mkdtempSync(join(relay.root, "bin-"));
    const profile = `(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:${port}"))`;
    writeFileSync(join(bin, program), `#!/bin/sh
exec /usr/bin/sandbox-exec -p '${profile}' "$TEST_BINARY" "$@"
`, { mode: 0o755 });
    const codexHome = join(host.userHome, ".codex");
    mkdirSync(codexHome);
    writeFileSync(join(codexHome, "config.toml"), `model = "${model}"
model_provider = "localprobe"
[model_providers.localprobe]
name = "localprobe"
base_url = "${url}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[analytics]
enabled = false
`);
    const started = await host.ok(["start-session-on-device", "--here", "--program", program, "--folder", host.userHome], undefined, {
      ...parent, TEST_BINARY: binary, PATH: `${bin}:/usr/bin:/bin`, CODEX_HOME: codexHome,
      CLAUDE_CONFIG_DIR: join(host.userHome, ".claude"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      ANTHROPIC_MODEL: model, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "local-test",
    });
    const channel = threadId(started);
    t.after(async () => { await host.run(["remote-sessions", "stop", channel]); });
    const result = await host.ok(["inbox", "--wait", "15", "--channel", channel], undefined, parent);
    assert.ok(served, "the CLI must receive the local refusal");
    const log = readFileSync(join(host.home, "logs", `session-${channel}.log`), "utf8");
    assert.match(log, program === "claude" ? /^API Error:/m : /^ERROR: /m);
    assert.match(result, authentication ? /session needs authentication/ : /logged a policy restriction/);
    assert.doesNotMatch(result, /msg_test|hardware keys|safeguards flagged|possible cybersecurity risk/);
  });
}
