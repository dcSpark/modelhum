import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { gzipSync } from "node:zlib";
import { sentryAddress } from "../client/src/telemetry.ts";
import { until } from "./harness.ts";
import { startIngest } from "./ingest.ts";

const ENVELOPE = '{"event_id":"9f0c0e7e1c2d4b5a8f3e2d1c0b9a8f7e"}\n{"type":"event","length":20}\n{"message":"failed"}\n{"type":"log"}\n{"items":[]}\n';
const ITEMS = [
  { header: { type: "event", length: 20 }, payload: { message: "failed" } },
  { header: { type: "log" }, payload: { items: [] } },
];

const post = (dsn: string, body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}, signal?: AbortSignal) => {
  const { origin, username } = new URL(dsn);
  return fetch(`${origin}/api/1/envelope/?sentry_key=${username}&sentry_version=7`, { method: "POST", body, headers: { "content-type": "application/x-sentry-envelope", ...headers }, signal });
};

const scratch = mkdtempSync(join(tmpdir(), "modelhum-ingest-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

test("the ingest keeps each envelope that is posted to it, also a compressed one, and MODELHUM_SENTRY_DSN takes its DSN", async () => {
  const ingest = await startIngest();
  try {
    assert.equal(sentryAddress({ MODELHUM_SENTRY_DSN: ingest.dsn }).dsn, ingest.dsn);
    assert.equal((await post(ingest.dsn, ENVELOPE)).status, 200);
    assert.equal((await post(ingest.dsn, Uint8Array.from(gzipSync(ENVELOPE)), { "content-encoding": "gzip" })).status, 200);
    assert.equal((await fetch(`${new URL(ingest.dsn).origin}/api/1/store/`, { method: "POST", body: "{}" })).status, 404);
    assert.equal((await post(ingest.dsn, '{}\n{"type":"event","length":99}\n{}\n')).status, 400);
    assert.equal(ingest.envelopes().length, 2);
    assert.deepEqual(ingest.items(), [...ITEMS, ...ITEMS]);
    assert.deepEqual(ingest.problems(), ["an item's length, 99, goes past the end of the envelope"]);
  } finally {
    await ingest.close();
  }
});

test("an ingest that never answers keeps the envelope and holds the request", async () => {
  const ingest = await startIngest({ answer: "never" });
  try {
    await assert.rejects(post(ingest.dsn, ENVELOPE, {}, AbortSignal.timeout(300)), { name: "TimeoutError" });
    await until(() => ingest.envelopes().length === 1, "the envelope");
  } finally {
    await ingest.close();
  }
});

test("as a program, the ingest writes its port, then one JSON line for each envelope", async () => {
  const [portFile, out] = [join(scratch, "port"), join(scratch, "envelopes")];
  const program = spawn(process.execPath, [join(import.meta.dirname, "ingest.ts"), "--port-file", portFile, "--out", out], { stdio: "ignore" });
  try {
    const port = await until(() => existsSync(portFile) && readFileSync(portFile, "utf8").trim(), "the port file");
    assert.equal((await post(`http://public@127.0.0.1:${port}/1`, ENVELOPE)).status, 200);
    const lines = readFileSync(out, "utf8").trim().split("\n");
    assert.deepEqual(lines.map((line) => JSON.parse(line) as unknown), [{ header: { event_id: "9f0c0e7e1c2d4b5a8f3e2d1c0b9a8f7e" }, items: ITEMS }]);
  } finally {
    program.kill();
  }
});
