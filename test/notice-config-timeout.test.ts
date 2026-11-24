import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { relayAndMachines } from "./harness.ts";

const { machine } = relayAndMachines();
const recipient = machine("recipient");
const sender = machine("sender");
const input = JSON.stringify({ session_id: "notice-config", hook_event_name: "UserPromptSubmit", cwd: "/tmp" });

test("a hook retries an old config after the relay stops responding", async (t) => {
  await recipient.ok(["setup", "--email", "recipient@acme.test", "--name", "Recipient"]);
  await sender.ok(["setup", "--email", "sender@acme.test", "--name", "Sender"]);
  await sender.ok(["contacts", "add", "recipient@acme.test"]);
  const original = recipient.config();
  const requests: (string | undefined)[] = [];
  const blackhole = createServer((req) => {
    requests.push(req.url);
  });
  await new Promise<void>((resolve) => blackhole.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    blackhole.closeAllConnections();
    blackhole.close();
  });
  const address = blackhole.address();
  assert.ok(address && typeof address !== "string");
  const configPath = join(recipient.home, "config.json");
  const old = { relay: `http://127.0.0.1:${address.port}`, email: original.email, name: original.name, token: original.agents.main!.token };
  const withoutId = { ...original, relay: old.relay };
  delete withoutId.accountId;
  for (const previous of [old, withoutId]) {
    writeFileSync(configPath, JSON.stringify(previous));
    requests.length = 0;
    const started = Date.now();
    const unavailable = await recipient.run(["notice", "hook", "--harness", "codex"], input);
    assert.deepEqual(requests, ["/v1/me"]);
    assert.equal(unavailable.code, 0);
    assert.equal(unavailable.stdout, "");
    assert.ok(Date.now() - started < 4000, "the hook returns before its five second timeout");
    assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), previous, "an interrupted lookup does not change the config");
  }
  writeFileSync(configPath, JSON.stringify({ ...old, relay: original.relay }));
  const recovered = await recipient.ok(["notice", "hook", "--harness", "codex"], input);
  assert.match(recovered, /1 new contact request/);
  assert.equal(recipient.config().agents.main!.registered, true);
});

test("a hook does not wait for a held config lock", async (t) => {
  const locked = machine("locked");
  await locked.ok(["setup", "--email", "locked@acme.test", "--name", "Locked"]);
  const configPath = join(locked.home, "config.json");
  const config = locked.config();
  writeFileSync(configPath, JSON.stringify({ relay: config.relay, email: config.email, name: config.name, token: config.agents.main!.token }));
  const lock = join(locked.home, "config.lock");
  writeFileSync(lock, String(process.pid));
  t.after(() => rmSync(lock, { force: true }));
  const started = Date.now();
  const result = await locked.run(["notice", "hook", "--harness", "claude"], input);
  assert.equal(result.code, 0);
  assert.ok(Date.now() - started < 4000, "the hook returns before its five second timeout");
  assert.equal(readFileSync(lock, "utf8"), String(process.pid));
});
