import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startIngest, type Ingest } from "./ingest.ts";

const WRANGLER = `wrangler@${process.env.WRANGLER_VERSION ?? "4.160.0"}`;
const CONFIG = new URL("./sentry-worker/wrangler.jsonc", import.meta.url).pathname;
const NEVER = (JSON.parse(readFileSync(new URL("./scrub-cases.json", import.meta.url), "utf8")) as { never: string[] }).never.map((pattern) => new RegExp(pattern));
const run = process.env.MODELHUM_TEST_WRANGLER === "1";

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let ingest: Ingest;
let wrangler: ChildProcess;
let base: string;
let state: string;
const output: string[] = [];

before(async () => {
  if (!run) return;
  ingest = await startIngest();
  state = mkdtempSync(join(tmpdir(), "modelhum-sentry-worker-"));
  const home = join(state, "home");
  mkdirSync(home);
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  wrangler = spawn(
    "npx",
    ["--yes", WRANGLER, "dev", "--config", CONFIG, "--port", String(port), "--ip", "127.0.0.1", "--show-interactive-dev-session=false", "--persist-to", state, "--var", `MODELHUM_SENTRY_DSN:${ingest.dsn}`, "--var", "MODELHUM_SENTRY_TRACES:0"],
    { detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HOME: home, MODELHUM_HOME: join(home, ".modelhum"), WRANGLER_SEND_METRICS: "false" } },
  );
  for (const stream of [wrangler.stdout!, wrangler.stderr!]) stream.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  for (let tries = 0; ; tries++) {
    try {
      if ((await fetch(`${base}/ready`)).ok) break;
    } catch {}
    if (tries >= 120) throw new Error(`the test Worker did not start:\n${output.join("")}`);
    await sleep(1000);
  }
});

after(async () => {
  if (!run) return;
  if (wrangler.pid !== undefined) process.kill(-wrangler.pid, "SIGTERM");
  await ingest.close();
  rmSync(state, { recursive: true, force: true });
});

const events = () => ingest.items().filter((item) => item.header.type === "event").map((item) => item.payload as { exception?: { values?: { value?: string }[] }; tags?: Record<string, string>; contexts?: Record<string, unknown> });
const messageOf = (event: ReturnType<typeof events>[number]) => event.exception?.values?.at(-1)?.value ?? "";

/** The answer to one request, and the events that it gives once the ingest got no new event for two seconds. */
async function eventsOf(path: string): Promise<{ status: number; body: unknown; got: ReturnType<typeof events> }> {
  const before = events().length;
  const response = await fetch(`${base}${path}`);
  const text = await response.text();
  let count = before;
  let still = 0;
  for (let waited = 0; waited < 15_000 && still < 2_000; waited += 250) {
    await sleep(250);
    const now = events().length;
    still = now === count && now > before ? still + 250 : 0;
    count = now;
  }
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: response.status, body, got: events().slice(before) };
}

const skip = !run && "set MODELHUM_TEST_WRANGLER=1 to run a local Worker";

test("a throw in the Worker's fetch gives one event", { skip }, async () => {
  const { status, got } = await eventsOf("/worker-throws");
  assert.equal(status, 500);
  assert.deepEqual(got.map(messageOf), ["a throw in the Worker's fetch, for <email>"]);
});

test("an internal error that the core turns into 500 inside a Durable Object gives one event, tagged where it was", { skip }, async () => {
  const { status, body, got } = await eventsOf("/object-internal");
  assert.equal(status, 500);
  assert.deepEqual(body, { error: "internal" });
  assert.deepEqual(got.map(messageOf), ["an internal error in the object, for <email>"]);
  assert.equal(got[0]!.tags?.where, "internal error");
  assert.equal("breadcrumbs" in got[0]!, false, "the line that the relay printed for this error is no breadcrumb");
  assert.equal(got[0]!.contexts?.culture, undefined);
});

test("a throw in a Durable Object's fetch gives one event: the object reports it, and the Worker sees the remote mark and does not", { skip }, async () => {
  const { body, got } = await eventsOf("/object-throws");
  assert.deepEqual(body, { error: "internal", remote: true });
  assert.deepEqual(got.map(messageOf), ["a throw in the object's fetch at /object-throws, for <email>"]);
});

test("without the remote mark, the same throw gives two events, one from each side of the stub", { skip }, async () => {
  const { body, got } = await eventsOf("/object-throws-unmarked");
  assert.deepEqual(body, { error: "internal", remote: true });
  const message = "a throw in the object's fetch at /object-throws-unmarked, for <email>";
  assert.deepEqual(got.map(messageOf), [message, message]);
});

test("a throw in a Durable Object's RPC method gives one event", { skip }, async () => {
  const { body, got } = await eventsOf("/object-rpc-throws");
  assert.deepEqual(body, { error: "internal", remote: true });
  assert.deepEqual(got.map(messageOf), ["a throw in the object's RPC method, for <email>"]);
});

test("nothing that reached the ingest matches a pattern that must never leave", { skip }, () => {
  assert.deepEqual(ingest.problems(), []);
  for (const envelope of ingest.envelopes()) {
    const text = JSON.stringify(envelope);
    for (const pattern of NEVER) assert.doesNotMatch(text, pattern);
  }
});
