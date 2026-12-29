import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fakeModel, type Script, type Scripts } from "./fake-model.ts";

type Told = { prompt: string } | { output: string };
type Said = { command: string } | { text: string };
/** One CLI as the server sees it: the whole conversation goes with each request. */
type Cli = { name: string; send(url: string, key: string, conversation: string, told: Told): Promise<Said> };

async function events(url: string, headers: Record<string, string>, body: object): Promise<any[]> {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return [...text.matchAll(/^data: (.*)$/gm)].map((line) => JSON.parse(line[1]!));
}

/** Keeps what each conversation has so far, as the CLIs do. */
function history() {
  const known = new Map<string, object[]>();
  return (conversation: string) => known.get(conversation) ?? known.set(conversation, []).get(conversation)!;
}

function clis(): Cli[] {
  const claude = history(), codex = history(), antigravity = history();
  return [{
    name: "Claude Code",
    async send(url, key, conversation, told) {
      const messages = claude(conversation);
      messages.push({ role: "user", content: "prompt" in told ? told.prompt : [{ type: "tool_result", tool_use_id: "one", content: told.output }] });
      const reply = await events(url + "/v1/messages?beta=true", { "x-api-key": key, "x-claude-code-session-id": conversation }, { model: "m", messages, tools: [{ name: "Bash" }] });
      const { delta } = reply.find((event) => event.type === "content_block_delta");
      messages.push({ role: "assistant", content: [delta] });
      return "text" in delta ? { text: delta.text } : { command: JSON.parse(delta.partial_json).command };
    },
  }, {
    name: "Codex",
    async send(url, key, conversation, told) {
      const input = codex(conversation);
      input.push("prompt" in told ? { type: "message", role: "user", content: [{ type: "input_text", text: told.prompt }] } : { type: "function_call_output", output: told.output });
      const tools = { type: "additional_tools", role: "developer", tools: [{ name: "exec_command" }] };
      const reply = await events(url + "/v1/responses", { authorization: "Bearer " + key, "thread-id": conversation }, { model: "m", input: [tools, ...input] });
      const { item } = reply.find((event) => event.type === "response.output_item.done");
      input.push(item);
      return item.type === "message" ? { text: item.content[0].text } : { command: JSON.parse(item.arguments).cmd };
    },
  }, {
    name: "Antigravity",
    async send(url, key, conversation, told) {
      const contents = antigravity(conversation);
      contents.push("prompt" in told
        ? { role: "user", parts: [{ text: told.prompt }] }
        : { role: "model", parts: [{ functionResponse: { name: "run_command", response: { output: told.output } } }] });
      const reply = await events(url + "/v1beta/models/m:streamGenerateContent?alt=sse", { "x-goog-api-key": key }, { contents, tools: [{ functionDeclarations: [{ name: "run_command" }] }] });
      const { content } = reply[0].candidates[0];
      contents.push(content);
      const [{ functionCall, text }] = content.parts;
      return functionCall ? { command: functionCall.args.CommandLine } : { text };
    },
  }];
}

function* echo(prompt: string): Script {
  const output = yield { run: "say " + prompt };
  const next = yield { say: "heard " + output };
  yield { say: "then " + next };
}

async function server(t: TestContext, scripts: Scripts) {
  const model = await fakeModel(scripts);
  t.after(() => model.stop().catch(() => {}));
  return model;
}

for (const { name, send } of clis()) {
  test(`${name} plays a script across commands and turns, and gives it only what is new`, async (t) => {
    const model = await server(t, { one: echo });
    assert.deepEqual(await send(model.url, "one", "a", { prompt: "first" }), { command: "say first" });
    assert.deepEqual(await send(model.url, "one", "a", { output: "result" }), { text: "heard result" });
    assert.deepEqual(await send(model.url, "one", "a", { prompt: "second" }), { text: "then second" });
    await model.stop();
    await assert.rejects(fetch(model.url), "The server still answers.");
  });
}

const [claude, codex] = clis() as [Cli, Cli, Cli];

test("each conversation under a key plays its own copy of the script", async (t) => {
  const model = await server(t, { one: echo, two: function* () { yield { say: "other script" }; } });
  for (const { name, send } of [claude, codex]) {
    const [b, c] = [name + " b", name + " c"];
    assert.deepEqual(await send(model.url, "one", b, { prompt: "B" }), { command: "say B" });
    assert.deepEqual(await send(model.url, "one", c, { prompt: "C" }), { command: "say C" });
    assert.deepEqual(await send(model.url, "one", b, { output: "of B" }), { text: "heard of B" });
  }
  assert.deepEqual(await codex.send(model.url, "two", "d", { prompt: "D" }), { text: "other script" });
});

test("a request that fits no script fails the test that waits for the model", async (t) => {
  const cases: [RegExp, (url: string) => Promise<unknown>][] = [
    [/No script has the key "unknown"/, (url) => claude.send(url, "unknown", "e", { prompt: "x" })],
    [/has no \/v1\/models/, (url) => fetch(url + "/v1/models").then((r) => assert.equal(r.status, 200))],
    [/The script of "short" ended/, async (url) => {
      await codex.send(url, "short", "f", { prompt: "x" });
      await codex.send(url, "short", "f", { prompt: "again" });
    }],
    [/wrong output/, (url) => codex.send(url, "checks", "g", { prompt: "x" })],
  ];
  for (const [expected, request] of cases) {
    const model = await server(t, {
      short: function* () { yield { say: "done" }; },
      checks: function* (prompt) { assert.equal(prompt, "y", "wrong output"); },
    });
    await assert.rejects(request(model.url));
    await assert.rejects(model.failed, expected);
    await assert.rejects(model.stop(), expected);
  }
});

test("the end names a script that no CLI started, and one with steps left", async (t) => {
  await assert.rejects((await server(t, { idle: echo })).stop(), /No CLI used the scripts of idle/);
  const model = await server(t, { one: echo });
  await claude.send(model.url, "one", "h", { prompt: "x" });
  await assert.rejects(model.stop(), /The script of "one" has steps that no CLI asked for/);
});

test("a request without a shell tool gets a text and no step of the script", async (t) => {
  const model = await server(t, { one: echo });
  const reply = await events(model.url + "/v1/messages?beta=true", { "x-api-key": "one" }, { model: "m", messages: [{ role: "user", content: "Write a title." }] });
  assert.ok(reply.some((event) => event.type === "content_block_delta" && event.delta.type === "text_delta"));
  assert.deepEqual(await claude.send(model.url, "one", "i", { prompt: "first" }), { command: "say first" });
});

test("Claude Code gets a summary when it compacts, and a step when a background hook wakes it", async (t) => {
  const model = await server(t, { one: echo });
  const compact = "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools. Your entire response must be plain text: a <summary> block.";
  assert.deepEqual(await claude.send(model.url, "one", "j", { prompt: compact }), { text: "<summary>A test of Modelhum.</summary>" });
  const wake = "<task-notification><summary>Stop hook feedback</summary></task-notification>";
  assert.deepEqual(await claude.send(model.url, "one", "j", { prompt: wake }), { command: "say " + wake });
  const messages = [{ role: "user", content: compact }, { role: "system", content: "100 tokens left" }];
  const reply = await events(model.url + "/v1/messages?beta=true", { "x-api-key": "one", "x-claude-code-session-id": "k" }, { model: "m", messages, tools: [{ name: "Bash" }] });
  assert.ok(reply.some((event) => event.delta?.text === "<summary>A test of Modelhum.</summary>"));
});
