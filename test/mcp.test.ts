import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, renameSync, rmdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { BIN, BIN_ARGS, relayAndMachines } from "./harness.ts";

const { machine } = relayAndMachines();
const ana = machine("ana");
const bob = machine("bob");

interface Answer {
  jsonrpc: string;
  id: number | string | null;
  result?: Record<string, any>;
  error?: { code: number; message: string };
}

const INITIALIZE = { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } };
const INITIALIZED = { jsonrpc: "2.0", method: "notifications/initialized" };
const call = (id: number, name: string, args?: Record<string, unknown>) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, ...(args ? { arguments: args } : {}) } });

/**
 * One session of `modelhum mcp --harness claude` on ana's machine, as an MCP client has it: each
 * line goes to its stdin, then stdin closes. Every line that it prints on stdout must be JSON-RPC.
 */
async function session(lines: (object | string)[]): Promise<{ answers: Answer[]; answer: (id: number | null) => Answer; stderr: string }> {
  const input = `${lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n")}\n`;
  const run = await ana.run(["mcp", "--harness", "claude"], input);
  assert.equal(run.code, 0, run.stderr);
  const answers = run.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Answer);
  for (const answer of answers) assert.equal(answer.jsonrpc, "2.0", JSON.stringify(answer));
  const answer = (id: number | null) => {
    const found = answers.filter((a) => a.id === id);
    assert.equal(found.length, 1, `one answer to ${id}: ${run.stdout}`);
    return found[0]!;
  };
  return { answers, answer, stderr: run.stderr };
}

const text = (answer: Answer): string => {
  const content = answer.result!.content as { type: string; text: string }[];
  assert.equal(content.length, 1);
  assert.equal(content[0]!.type, "text");
  return content[0]!.text;
};

test("modelhum mcp answers initialize, and lists the app's actions as tools, without read, send or channels", async () => {
  const { answers, answer } = await session([
    INITIALIZE,
    INITIALIZED,
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { jsonrpc: "2.0", id: 2, method: "ping" },
    { ...INITIALIZE, id: 3, params: { ...INITIALIZE.params, protocolVersion: "1999-01-01" } },
  ]);
  assert.equal(answers.length, 4, "a notification gets no answer");

  const started = answer(0).result!;
  assert.equal(started.protocolVersion, "2025-06-18");
  assert.deepEqual(started.capabilities, { tools: {} });
  const server = started.serverInfo as { name: string; version: string };
  assert.equal(server.name, "modelhum");
  assert.match(server.version, /^(dev|\d+\.\d+\.\d+(-dev\.\d+)?)$/, "dev from source, or the version of a built client");
  const newest = answer(3).result!.protocolVersion as string;
  assert.match(newest, /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(newest, "1999-01-01", "a version that it does not know gets its newest");

  assert.deepEqual(answer(2).result, {});

  const tools = answer(1).result!.tools as {
    name: string;
    description: string;
    inputSchema: Record<string, any>;
    annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean };
  }[];
  const names = tools.map((t) => t.name);
  for (const name of ["status", "doctor", "contacts", "contacts_add", "agents_invite", "agents_approve", "set_default", "notices", "analytics", "update", "inbox", "close_channel", "reset"]) {
    assert.ok(names.includes(name), `${name} is a tool`);
  }
  for (const name of ["read", "send", "channels", "setup", "create_channel_here", "connect_to_channel"]) assert.ok(!names.includes(name), `${name} is not a tool`);
  for (const tool of tools) {
    assert.ok(tool.description.length > 0, tool.name);
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.ok(tool.annotations.title.length > 0, tool.name);
    assert.equal(tool.annotations.readOnlyHint, ["status", "contacts", "agents_invites", "agents_joins", "doctor", "inbox", "inbox_sent"].includes(tool.name), tool.name);
    assert.equal(tool.annotations.destructiveHint, !tool.annotations.readOnlyHint && !["contacts_add", "agents_add", "agents_invite", "logs"].includes(tool.name), tool.name);
  }
  assert.match(tools.find((t) => t.name === "contacts_accept")!.description, /only when the person asks/);
  assert.deepEqual(tools.find((t) => t.name === "contacts_add")!.inputSchema.required, ["email"]);
});

test("a tool runs the client as the AI program: status shows this machine, contacts_add asks a contact, and analytics on is refused", async () => {
  await ana.ok(["setup", "--email", "ana@acme.test", "--name", "Ana"]);
  await bob.ok(["setup", "--email", "bob@acme.test"]);

  const { answer } = await session([INITIALIZE, INITIALIZED, call(1, "status"), call(2, "contacts_add", { email: "bob@acme.test" }), call(3, "analytics", { action: "on" })]);

  assert.equal(answer(1).result!.isError, false);
  const status = JSON.parse(text(answer(1))) as { device: string; email: string };
  assert.equal(status.device, "ana");
  assert.equal(status.email, "ana@acme.test");

  assert.equal(answer(2).result!.isError, false);
  assert.match(text(answer(2)), /^Sent a contact request to bob@acme\.test\./);
  assert.match(await bob.ok(["contacts"]), /Requests to you \(1\):\n {2}.*ana@acme\.test/);

  assert.equal(answer(3).result!.isError, true);
  assert.match(text(answer(3)), /an AI cannot turn analytics on\./);
  assert.match(await ana.ok(["analytics"]), /^Analytics is off for this computer\./);
});

test("an open desktop MCP session keeps its profile after a plugin update removes its launch folder", { timeout: 30_000 }, async (t) => {
  const desktop = machine("desktop");
  await desktop.ok(["setup", "--email", "desktop@acme.test", "--agent", "codex"]);
  const plugin = mkdtempSync(join(desktop.userHome, "plugin-"));
  const server = spawn(resolve(BIN), [...BIN_ARGS, "mcp", "--harness", "codex"], {
    cwd: plugin,
    env: desktop.env({ MODELHUM_HOME: relative(plugin, desktop.home) }),
  });
  t.after(() => server.kill());
  const replies = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  const status = async (id: number) => {
    server.stdin.write(JSON.stringify(call(id, "status")) + "\n");
    const line = await replies.next();
    assert.ok(!line.done, "MCP server closed before replying");
    const reply: Answer = JSON.parse(line.value);
    assert.equal(reply.id, id);
    assert.equal(reply.result?.isError, false, text(reply));
    assert.equal(JSON.parse(text(reply)).email, "desktop@acme.test");
  };
  await status(1);
  const retired = join(mkdtempSync(join(desktop.userHome, "replaced-")), "old");
  renameSync(plugin, retired);
  await status(2);
  rmdirSync(retired);
  await status(3);
});

test("modelhum mcp does not start without an AI program, because it never acts as the person", async () => {
  for (const [args, extra] of [
    [[], {}],
    [[], { MODELHUM_HARNESS: "none" }],
    [["--harness", "none"], {}],
  ] as [string[], Record<string, string>][]) {
    // A missing harness makes the client exit before it reads stdin.
    const run = await ana.run(["mcp", ...args], undefined, extra);
    assert.equal(run.code, 3, JSON.stringify(extra));
    assert.equal(run.stdout, "");
    assert.match(run.stderr, /^modelhum: modelhum mcp runs only for an AI program\.\n[\s\S]*\n {2}modelhum mcp --harness claude\n$/);
  }
});

test("modelhum mcp answers a line that is not a request it can do with a JSON-RPC error, and no value becomes an option", async () => {
  const { answers, answer } = await session([
    "this is not JSON",
    { jsonrpc: "2.0", id: 1, method: "resources/list" },
    { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } },
    call(2, "read", { id: "msg_1" }),
    call(3, "contacts_add"),
    call(4, "contacts_add", { email: "--harness=none" }),
    call(5, "contacts_add", { email: "bob@acme.test", as: "main" }),
    call(6, "notices", { action: "loud" }),
    call(7, "update", { check: "yes" }),
  ]);
  assert.equal(answer(null).error!.code, -32700);
  assert.equal(answer(1).error!.code, -32601);
  for (const id of [2, 3, 4, 5, 6, 7]) assert.equal(answer(id).error!.code, -32602, `call ${id}`);
  assert.match(answer(4).error!.message, /email/);
  assert.equal(answers.length, 8);
});
