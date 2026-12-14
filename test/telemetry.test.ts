import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { BIN, BIN_ARGS, PROTOCOL_HEADER, relayAndMachines, type Run } from "./harness.ts";
import { startIngest, type Ingest } from "./ingest.ts";
import { waitForDelivery } from "../client/src/telemetry.ts";

const SOURCE = join(import.meta.dirname, "../client/src/modelhum.ts");
const fromSource = !process.env.MODELHUM_BIN;
const SETUP = ["setup", "--email", "quinta@acme.test", "--name", "Quinta Zebrowski"];

interface Frame {
  filename?: string;
  function?: string;
  in_app?: boolean;
}
interface SentEvent {
  exception: { values: { type: string; value: string; stacktrace?: { frames: Frame[] } }[] };
  tags: Record<string, string>;
  contexts: { trace: { trace_id: string } };
}
interface Span {
  name: string;
  span_id: string;
  trace_id: string;
  parent_span_id?: string;
  is_segment: boolean;
}
interface Log {
  level: string;
  body: string;
  trace_id?: string;
}

function sent(ingest: Ingest, type: "event"): SentEvent[];
function sent(ingest: Ingest, type: "span"): Span[];
function sent(ingest: Ingest, type: "log"): Log[];
function sent(ingest: Ingest, type: string): unknown[] {
  const items = ingest.items().filter((item) => item.header.type === type);
  return type === "event" ? items.map((item) => item.payload) : items.flatMap((item) => (item.payload as { items: unknown[] }).items);
}

function withAnalyticsOn<M extends { home: string }>(who: M): M {
  mkdirSync(who.home, { recursive: true });
  writeFileSync(join(who.home, "analytics.json"), '{"off":false}\n');
  return who;
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (typeof value === "object" && value !== null) return Object.entries(value).flatMap(([key, inner]) => [key, ...strings(inner)]);
  return [];
}

async function answering(status: number, body: object | ((path: string, input: string) => object)): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const result = typeof body === "function" ? body(request.url!, Buffer.concat(chunks).toString()) : body;
    response.writeHead(status, { "content-type": "application/json", ...PROTOCOL_HEADER }).end(JSON.stringify(result));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// Make the next atomic save fail after a valid setup reply. The temporary
// destination is a directory in the test harness, never the real config.
function faultOnSave(root: string, token = "hk_" + "Q".repeat(43)) {
  let me: { device: string; machine: string; email: string; name: string; agent: string; address: string };
  return answering(200, (path: string, input: string) => {
    if (path === "/v1/accounts") {
      const { email, name, machine, device } = JSON.parse(input);
      assert.match(device, /^[a-z]+$/);
      me = { email, name, machine, device, agent: "main", address: email + "/" + device + "/main" };
      return { ...me, token };
    }
    if (path === "/v1/me") {
      const home = join(root, me.device);
      const [owner] = readdirSync(join(home, "config.lock"));
      const pid = /^([1-9]\d*)-/.exec(owner!)![1];
      mkdirSync(join(home, "config.json." + pid + ".tmp"));
      return { ...me, keys: null, statement: null, old: false, agents: [me] };
    }
    return {};
  });
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function runWith([bin, binArgs]: [string, string[]], args: string[], env: NodeJS.ProcessEnv): Promise<Run> {
  const child = spawn(bin, [...binArgs, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

const { relay: harnessRelay, machine } = relayAndMachines();

const IMPORTS_LOG = "MODELHUM_TEST_IMPORTS";
const recordsImports = `data:text/javascript,${encodeURIComponent(
  [
    'import { appendFileSync } from "node:fs";',
    'import { registerHooks } from "node:module";',
    "registerHooks({ resolve(specifier, context, next) {",
    `  if (/^@sentry\\/|\\/sentry\\.ts$/.test(specifier)) appendFileSync(process.env.${IMPORTS_LOG}, specifier + "\\n");`,
    "  return next(specifier, context);",
    "} });",
  ].join("\n"),
)}`;
const recorded = relayAndMachines({}, undefined, [process.execPath, ["--import", recordsImports, SOURCE]]);

// A binary under test names the ingest that is built into it, as http://<key>@127.0.0.1:<port>/<project>.
const builtInPort = process.env.MODELHUM_TEST_BUILT_IN_DSN ? Number(new URL(process.env.MODELHUM_TEST_BUILT_IN_DSN).port) : 0;
const builtIn = fromSource || builtInPort ? await startIngest({ port: builtInPort }) : null;
after(() => builtIn?.close());
const withBuiltIn: [string, string[]] = fromSource ? [process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(`globalThis.MODELHUM_CLIENT_SENTRY_DSN = ${JSON.stringify(builtIn!.dsn)};`)}`, SOURCE]] : [BIN, BIN_ARGS];
const released = relayAndMachines({}, undefined, withBuiltIn);

test("a fault in the client sends one event with its stack, the run's trace, and one log line", async () => {
  const ingest = await startIngest();
  const relay = await faultOnSave(harnessRelay.root);
  try {
    const run = await withAnalyticsOn(machine("ana")).run(SETUP, undefined, { MODELHUM_RELAY: relay.url, MODELHUM_SENTRY_DSN: ingest.dsn });
    assert.equal(run.code, 2, run.stderr);
    assert.match(run.stderr, /^modelhum: unexpected error: /);

    const [event, ...more] = sent(ingest, "event");
    assert.ok(event);
    assert.deepEqual(more, []);
    const frames = event.exception.values[0]?.stacktrace?.frames ?? [];
    assert.ok(frames.some((frame) => /(^|\/)client\/src\/lib\.ts$/.test(frame.filename ?? "") && frame.function === "writeAtomic" && frame.in_app), JSON.stringify(frames));
    assert.deepEqual(event.tags, { command: "setup", exit: "2", harness: "none" });

    const spans = sent(ingest, "span");
    const [root, ...roots] = spans.filter((span) => span.is_segment);
    assert.equal(root?.name, "modelhum setup");
    assert.deepEqual(roots, []);
    assert.deepEqual(
      spans.filter((span) => !span.is_segment).map((span) => [span.name, span.parent_span_id]),
      ["GET /v1/config", "POST /v1/accounts", "GET /v1/me"].map((name) => [name, root.span_id]),
    );

    const logs = sent(ingest, "log");
    assert.deepEqual(logs.map((log) => [log.level, log.body]), [["error", "modelhum setup exit=2 unexpected"]]);
    assert.deepEqual(new Set([event.contexts.trace.trace_id, root.trace_id, logs[0]?.trace_id]).size, 1, "the event, the spans and the log line are one trace");
    assert.deepEqual(ingest.problems(), []);
  } finally {
    await relay.close();
    await ingest.close();
  }
});

test("what leaves this computer holds no email address, name, folder or token", async () => {
  const ingest = await startIngest();
  const token = `hk_${"Q".repeat(32)}`;
  const failing = await answering(500, { error: "Quinta Zebrowski quinta@acme.test", detail: `quinta@acme.test Quinta Zebrowski ${harnessRelay.root} ${token}` });
  const faulty = await faultOnSave(harnessRelay.root, token);
  try {
    const sends = { MODELHUM_SENTRY_DSN: ingest.dsn };
    const refused = await withAnalyticsOn(machine("bea")).run(SETUP, undefined, { ...sends, MODELHUM_RELAY: failing.url });
    assert.equal(refused.code, 2, refused.stderr);
    const cid = withAnalyticsOn(machine("cid"));
    const broken = await cid.run(SETUP, undefined, { ...sends, MODELHUM_RELAY: faulty.url });
    assert.equal(broken.code, 2, broken.stderr);
    const hook = await cid.run(["notice", "gate"], "Quinta Zebrowski", sends);
    assert.equal(hook.code, 0, hook.stderr);

    assert.deepEqual(sent(ingest, "log").map((log) => log.body).sort(), ["modelhum notice gate exit=0 unexpected", "modelhum setup exit=2 relay 500 other", "modelhum setup exit=2 unexpected"]);
    assert.deepEqual(
      sent(ingest, "event").map((event) => event.exception.values[0]?.type),
      ["Error", "SyntaxError"],
    );
    const held = strings([ingest.envelopes(), ingest.problems()]);
    for (const secret of ["quinta@acme.test", "acme.test", "Quinta", "Zebrowski", basename(harnessRelay.root), "hk_", homedir()]) {
      assert.deepEqual(held.filter((text) => text.includes(secret)), [], `what was sent holds ${secret}`);
    }
  } finally {
    await failing.close();
    await faulty.close();
    await ingest.close();
  }
});

test("nothing reaches Sentry when analytics is off, when the person made no choice, or when MODELHUM_SENTRY_DSN is off", async () => {
  const ingest = await startIngest();
  const relay = await faultOnSave(harnessRelay.root);
  try {
    const dee = machine("dee");
    await dee.ok(["analytics", "off"]);
    for (const [who, extra] of [
      [dee, { MODELHUM_SENTRY_DSN: ingest.dsn }],
      [machine("dot"), { MODELHUM_SENTRY_DSN: ingest.dsn }],
      [withAnalyticsOn(machine("eve")), { MODELHUM_SENTRY_DSN: "off" }],
    ] as const) {
      const run = await who.run(SETUP, undefined, { ...extra, MODELHUM_RELAY: relay.url });
      assert.equal(run.code, 2, run.stderr);
      assert.match(run.stderr, /unexpected error/);
    }
    assert.deepEqual(ingest.envelopes(), []);
    assert.deepEqual(ingest.problems(), []);

    const sends = await withAnalyticsOn(machine("fay")).run(SETUP, undefined, { MODELHUM_SENTRY_DSN: ingest.dsn, MODELHUM_RELAY: relay.url });
    assert.equal(sends.code, 2);
    assert.equal(sent(ingest, "event").length, 1, "the same fault with analytics on reaches the ingest");
  } finally {
    await relay.close();
    await ingest.close();
  }
});

test("with no Sentry address, a fault loads no Sentry code", { skip: fromSource ? false : "it reads which modules Node loads, so it runs the source client" }, async () => {
  const ingest = await startIngest();
  const relay = await faultOnSave(recorded.relay.root);
  try {
    const imports = join(recorded.relay.root, "imports.log");
    const gus = recorded.machine("gus");
    const { MODELHUM_SENTRY_DSN: _, ...noAddress } = gus.env({ MODELHUM_RELAY: relay.url, [IMPORTS_LOG]: imports });
    const run = await runWith([process.execPath, ["--import", recordsImports, SOURCE]], SETUP, noAddress);
    assert.equal(run.code, 2, run.stderr);
    assert.match(run.stderr, /unexpected error/);
    assert.equal(readFileSync(imports, { encoding: "utf8", flag: "a+" }), "");

    const sends = await withAnalyticsOn(recorded.machine("hal")).run(SETUP, undefined, { MODELHUM_RELAY: relay.url, MODELHUM_SENTRY_DSN: ingest.dsn, [IMPORTS_LOG]: imports });
    assert.equal(sends.code, 2);
    const loaded = new Set(readFileSync(imports, "utf8").split("\n"));
    assert.ok(loaded.has("./sentry.ts") && loaded.has("@sentry/core"), "with an address, the same fault loads the SDK, so the record works");
    assert.equal(sent(ingest, "event").length, 1);
  } finally {
    await relay.close();
    await ingest.close();
  }
});

test("a client with a Sentry address built in sends nothing when the test harness starts it", { skip: builtIn ? false : "MODELHUM_TEST_BUILT_IN_DSN does not name the ingest built into this binary" }, async () => {
  const relay = await faultOnSave(released.relay.root);
  try {
    const ivy = withAnalyticsOn(released.machine("ivy"));
    const run = await ivy.run(SETUP, undefined, { MODELHUM_RELAY: relay.url });
    assert.equal(run.code, 2, run.stderr);
    assert.match(run.stderr, /unexpected error/);
    assert.deepEqual(builtIn!.envelopes(), []);
    assert.deepEqual(builtIn!.problems(), []);

    const { MODELHUM_SENTRY_DSN: _, ...unsilenced } = withAnalyticsOn(released.machine("jay")).env({ MODELHUM_RELAY: relay.url });
    const sends = await runWith(withBuiltIn, SETUP, unsilenced);
    assert.equal(sends.code, 2);
    assert.equal(sent(builtIn!, "event").length, 1, "without the harness's MODELHUM_SENTRY_DSN, the built-in address gets the fault");
  } finally {
    await relay.close();
  }
});

test("delivery stops waiting on completion or at the 800 ms deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const sent = Promise.withResolvers<void>();
  let done = false;
  const early = waitForDelivery(sent.promise).then(() => { done = true; });
  await turn();
  assert.equal(done, false);
  sent.resolve();
  await turn();
  assert.equal(done, true, "a completed attempt returns without waiting for the timer");
  await early;

  done = false;
  const stuck = waitForDelivery(new Promise<void>(() => {})).then(() => { done = true; });
  t.mock.timers.tick(799);
  await turn();
  assert.equal(done, false);
  t.mock.timers.tick(1);
  await turn();
  assert.equal(done, true);
  await stuck;
});

test("a failing command waits for Sentry for a moment at most", async () => {
  let received: number | undefined;
  const silent = await startIngest({ answer: "never", kept: () => { received ??= performance.now(); } });
  const relay = await faultOnSave(harnessRelay.root);
  try {
    const run = async (name: string, dsn: string) => {
      const result = await withAnalyticsOn(machine(name)).run(SETUP, undefined, { MODELHUM_RELAY: relay.url, MODELHUM_SENTRY_DSN: dsn });
      assert.equal(result.code, 2, result.stderr);
    };
    await run("kim", "off");
    await run("lee", silent.dsn);
    assert.ok(received !== undefined && silent.envelopes().length > 0, "the client sent to the ingest that does not answer");
    const elapsed = performance.now() - received;
    assert.ok(elapsed < 2000, `the command waited ${Math.round(elapsed)} ms after the ingest received the envelope`);
    await run("max", `http://public@127.0.0.1:${await closedPort()}/1`);
  } finally {
    await relay.close();
    await silent.close();
  }
});

test("a process that runs on sends nothing after analytics goes off", async () => {
  const ingest = await startIngest();
  try {
    const module = (file: string) => JSON.stringify(pathToFileURL(join(import.meta.dirname, "../client/src", file)).href);
    const script = [
      'import { spawnSync } from "node:child_process";',
      `import { begin, finish } from ${module("telemetry.ts")};`,
      `import { logFailure } from ${module("lib.ts")};`,
      'begin({ command: "watch", version: "dev", home: process.env.MODELHUM_HOME, relay: "http://localhost:8787", harness: "none" });',
      'logFailure("watch", 0, new Error("before"));',
      "await finish();",
      `const off = spawnSync(process.execPath, [${JSON.stringify(SOURCE)}, "analytics", "off"], { encoding: "utf8" });`,
      "if (off.status !== 0) throw new Error(off.stderr);",
      'logFailure("watch", 0, new Error("after"));',
      "await finish();",
    ].join("\n");
    const run = await runWith([process.execPath, ["--input-type=module", "-e", script]], [], withAnalyticsOn(machine("ned")).env({ MODELHUM_SENTRY_DSN: ingest.dsn }));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(sent(ingest, "event").map((event) => event.exception.values[0]?.value), ["before"]);
    assert.deepEqual(sent(ingest, "log").map((log) => log.body), ["modelhum watch exit=0 unexpected"]);
  } finally {
    await ingest.close();
  }
});
