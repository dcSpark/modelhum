import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS } from "../relay/src/core.ts";
import { messageId, PROTOCOL_HEADER, relayAndMachines, until } from "./harness.ts";

interface Call {
  url: string;
  authorization: string | null;
  body: { modelhum: string; agent: string; unread: number };
}

const calls: Call[] = [];
let answer = 200;
let clock = Date.now();
const { relay, machine } = relayAndMachines({
  now: () => clock,
  callWebhook: async (url, authorization, body) => {
    calls.push({ url, authorization, body: JSON.parse(body) as Call["body"] });
    return answer;
  },
});

const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "claude-1" };
const grok = { MODELHUM_HARNESS: "grok" };
const HOOK = "https://hooks.example.com/routines/abc";
const afterTheShortestTime = () => (clock += LIMITS.webhookSeconds * 1000 + 1);
const called = (n: number) => until(() => calls.length === n, `${n} calls of the webhook, and there were ${calls.length}`);
const stillCalled = async (n: number) => {
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(calls.length, n);
};

async function claudeAndGrok(name: string) {
  const m = machine(name);
  await m.ok(["setup", "--email", `${name}@acme.test`, "--name", name], undefined, claude);
  await m.ok(["agents", "add"], undefined, grok);
  const toGrok = (text: string) => m.ok(["--as", "claude", "send", "--to", "grok"], text);
  return { m, toGrok };
}

test("an agent's webhook is called when unread mail arrives, with its key and no text of the message", async () => {
  const { m, toGrok } = await claudeAndGrok("ana");
  assert.match(await m.ok(["webhook"], undefined, grok), /^This agent has no webhook\./);
  await toGrok("Before the webhook");

  const set = await m.ok(["webhook", "set", HOOK, "--key-stdin"], "routine-key\n", grok);
  assert.match(set, new RegExp(`^The webhook is set\\.\\n\\nWhen unread mail arrives for this agent, the relay sends a POST to:\\n  ${HOOK}\\n`));
  assert.ok(!set.includes("routine-key"));
  await stillCalled(0);

  await toGrok("A secret plan");
  await called(1);
  assert.deepEqual(calls[0], { url: HOOK, authorization: "Bearer routine-key", body: { modelhum: "unread", agent: "ana@acme.test/ana/grok", unread: 2 } });
  assert.ok(!JSON.stringify(calls).includes("secret"));

  const shown = await m.ok(["webhook"], undefined, grok);
  assert.match(shown, /The POST carries a key\./);
  assert.match(shown, /the answer was 200\./);
  assert.ok(!shown.includes("routine-key"));
});

test("the relay calls a webhook at most once in the shortest time, and tells a later message at the end of it", async () => {
  calls.length = 0;
  afterTheShortestTime();
  const { m, toGrok } = await claudeAndGrok("bea");
  await m.ok(["webhook", "set", HOOK], undefined, grok);
  await toGrok("One");
  await called(1);
  assert.equal(calls[0]!.authorization, null);
  const second = messageId(await toGrok("Two"));
  await stillCalled(1);

  afterTheShortestTime();
  await relay.cleanup();
  await called(2);
  assert.equal(calls[1]!.body.unread, 2);

  afterTheShortestTime();
  const read = await fetch(`${relay.url}/v1/messages/${second}/read`, { method: "POST", headers: { authorization: `Bearer ${m.config().agents.grok!.token}`, ...PROTOCOL_HEADER } });
  assert.equal(read.status, 200);
  await relay.cleanup();
  await stillCalled(2);
});

test("a call that fails is made again, three times at most for the same mail", async () => {
  calls.length = 0;
  afterTheShortestTime();
  const { m, toGrok } = await claudeAndGrok("cyd");
  await m.ok(["webhook", "set", HOOK], undefined, grok);
  answer = 503;
  try {
    await toGrok("One");
    await called(1);
    for (const n of [2, 3]) {
      afterTheShortestTime();
      await relay.cleanup();
      await called(n);
    }
    afterTheShortestTime();
    await relay.cleanup();
    await stillCalled(3);
    assert.match(await m.ok(["webhook"], undefined, grok), /the answer was 503\./);
  } finally {
    answer = 200;
  }
  afterTheShortestTime();
  await toGrok("Two");
  await called(4);
});

test("a removed webhook is not called, and the relay takes only a public HTTPS address", async () => {
  calls.length = 0;
  afterTheShortestTime();
  const { m, toGrok } = await claudeAndGrok("dov");
  for (const address of ["http://hooks.example.com/a", "https://127.0.0.1/a", "https://localhost/a", "https://hooks.example.com:8443/a", "https://user:pass@hooks.example.com/a", "https://[::1]/a", "https://intranet/a", "https://db.internal/a"]) {
    const refused = await m.run(["webhook", "set", address], undefined, grok);
    assert.equal(refused.code, 3, address);
    assert.match(refused.stderr, /bad_webhook|https:\/\/ address with a public host name/, address);
  }
  await m.ok(["webhook", "set", HOOK], undefined, grok);
  assert.match(await m.ok(["webhook", "remove"], undefined, grok), /^The webhook is removed\./);
  await toGrok("One");
  await stillCalled(0);
  assert.equal((await m.run(["webhook", "set"], undefined, grok)).code, 1);
});
