import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { messageId, relayAndMachines } from "./harness.ts";

const { relay, machine } = relayAndMachines();
type Machine = ReturnType<typeof machine>;

const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "claude-1" };
const grok = { MODELHUM_HARNESS: "grok" };
const HOOK = "https://hooks.example.com/routines/abc";
const calls = (m: Machine) =>
  !existsSync(m.wakeLog) ? [] : readFileSync(m.wakeLog, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { url: string; authorization: string | null; body: string });

async function claudeAndGrok(name: string) {
  const m = machine(name);
  await m.ok(["setup", "--email", `${name}@acme.test`, "--name", name], undefined, claude);
  await m.ok(["agents", "add"], undefined, grok);
  const toGrok = (text: string, extra: Record<string, string> = {}) => m.run(["--as", "claude", "send", "--to", "grok"], text, extra);
  const fromGrok = async (text: string) => messageId(await m.ok(["--as", "grok", "send", "--to", "claude"], text));
  const claudeReads = (id: string) => m.ok(["--as", "claude", "read", id]);
  return { m, toGrok, fromGrok, claudeReads };
}

test("the machine that sends a message calls the reader's webhook, which the reader gave it inside an encrypted message", async () => {
  const { m, toGrok, fromGrok, claudeReads } = await claudeAndGrok("ana");
  assert.match(await m.ok(["webhook"], undefined, grok), /^This agent has no webhook\./);
  const set = await m.ok(["webhook", "set", HOOK, "--key-stdin"], "routine-key\n", grok);
  assert.match(set, new RegExp(`^The webhook is set:\\n  ${HOOK}\\nThe call carries the key as Authorization: Bearer\\.`));
  assert.ok(!set.includes("routine-key"));
  assert.ok(!(await m.ok(["webhook"], undefined, grok)).includes("routine-key"));

  await toGrok("Before the sender learned the address");
  assert.deepEqual(calls(m), []);

  const told = await fromGrok("Hello from Grok");
  const shown = await claudeReads(told);
  assert.ok(!shown.includes("routine-key") && !shown.includes("hooks.example.com"));

  const sent = await toGrok("A secret plan");
  assert.equal(sent.code, 0);
  assert.equal(sent.stderr, "");
  assert.deepEqual(calls(m), [{ url: HOOK, authorization: "Bearer routine-key", body: JSON.stringify({ modelhum: "unread" }) }]);
});

test("the relay gets no part of a webhook", async () => {
  const { m, fromGrok } = await claudeAndGrok("bea");
  await m.ok(["webhook", "set", HOOK, "--key-stdin"], "routine-key\n", grok);
  await fromGrok("Hello from Grok");
  const stored = ["relay.db", "relay.db-wal"].map((name) => (existsSync(join(relay.root, name)) ? readFileSync(join(relay.root, name)).toString("latin1") : "")).join("");
  assert.ok(stored.includes("bea@acme.test"));
  for (const part of ["routine-key", "hooks.example.com", Buffer.from("routine-key").toString("base64url")]) assert.ok(!stored.includes(part), part);
});

test("a removed webhook is called no more, once its agent sent a message", async () => {
  const { m, toGrok, fromGrok, claudeReads } = await claudeAndGrok("cyd");
  await m.ok(["webhook", "set", HOOK], undefined, grok);
  const first = await fromGrok("With a webhook");
  await claudeReads(first);
  await toGrok("One");
  assert.equal(calls(m).length, 1);
  assert.equal(calls(m)[0]!.authorization, null);

  assert.match(await m.ok(["webhook", "remove"], undefined, grok), /^The webhook is removed\./);
  await claudeReads(await fromGrok("Without a webhook"));
  await toGrok("Two");
  assert.equal(calls(m).length, 1);

  await claudeReads(first);
  await toGrok("Three");
  assert.equal(calls(m).length, 1, "an older message does not bring a removed webhook back");
});

test("a call that fails does not fail the send, and the sender is told", async () => {
  const { m, toGrok, fromGrok, claudeReads } = await claudeAndGrok("dov");
  await m.ok(["webhook", "set", HOOK], undefined, grok);
  await claudeReads(await fromGrok("With a webhook"));
  const sent = await toGrok("One", { MODELHUM_WAKE_ANSWER: "429" });
  assert.equal(sent.code, 0);
  assert.match(sent.stdout, /msg_/);
  assert.match(sent.stderr, /^modelhum: the message is sent, and the call that starts the AI at dov@acme\.test\/dov\/grok was answered with 429\.\nThat AI reads the message when it runs again\.\n$/);
});

test("a webhook is a public HTTPS address", async () => {
  const { m } = await claudeAndGrok("eli");
  for (const address of ["http://hooks.example.com/a", "https://127.0.0.1/a", "https://localhost/a", "https://hooks.example.com:8443/a", "https://user:pass@hooks.example.com/a", "https://[::1]/a", "https://intranet/a", "https://db.internal/a"]) {
    const refused = await m.run(["webhook", "set", address], undefined, grok);
    assert.equal(refused.code, 1, address);
    assert.match(refused.stderr, /https:\/\/ with a public host name/, address);
  }
  assert.equal((await m.run(["webhook", "set"], undefined, grok)).code, 1);
  assert.match(await m.ok(["webhook"], undefined, grok), /^This agent has no webhook\./);
});
