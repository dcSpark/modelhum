import assert from "node:assert/strict";
import { test } from "node:test";
import { interruptInbox } from "./inbox-faults.ts";
import { messageId, relayAndMachines, until, wrapped } from "./harness.ts";

const { server, relay, machine } = relayAndMachines();
const skip = process.env.MODELHUM_TEST_RELAY !== undefined && "requires the local relay's HTTP server";
const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "reader" };
const codex = { CODEX_THREAD_ID: "writer" };

async function connected(name: string) {
  const m = machine(name);
  await m.ok(["setup", "--email", name + "@acme.test", "--name", name], undefined, claude);
  await m.ok(["agents", "add"], undefined, codex);
  const created = await m.ok(["create-channel-here", "--full-trust"], undefined, claude);
  const [, address, channel, seed] = /connect-to-channel (\S+) (thr_\w{26}) --join (\S+)/.exec(created)!;
  await m.ok(["connect-to-channel", address!, channel!, "--join", seed!, "--full-trust"], undefined, codex);
  return { m, channel: channel! };
}

test("a listener reconnects after a dropped socket and a failed inbox refresh", { skip, timeout: 20000 }, async (t) => {
  const { m, channel } = await connected("lost");
  const listener = m.start(["inbox", "--listen", "--channel", channel], undefined, claude);
  t.after(async () => { await listener.stop(); });
  await until(() => relay.sockets() === 1, "the channel listener");
  const failures = interruptInbox(t, server, 0, 1);
  relay.dropSockets();
  await until(() => failures() === 1, "the failed refresh");
  const id = messageId(await m.ok(["send", "--channel", channel], "still here", codex));
  const result = await listener.done;
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.split(id).length, 2);
  const read = await m.ok(["read", id], undefined, claude);
  assert.equal(wrapped(read), "still here");
  assert.match(read, /trust: full/);
});

test("a timed wait retries an unavailable relay, but a refusal ends a listener", { skip, timeout: 15000 }, async (t) => {
  const { m, channel } = await connected("recover");
  const id = messageId(await m.ok(["send", "--channel", channel], "queued", codex));
  await t.test("temporary failure", async (t) => {
    const failures = interruptInbox(t, server, 503, 1);
    const result = await m.run(["inbox", "--wait", "5", "--channel", channel], undefined, claude);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(failures(), 1);
    assert.match(result.stdout, new RegExp(id));
  });
  await t.test("a persistent failure ends a bounded wait and an immediate check never retries", async (t) => {
    const failures = interruptInbox(t, server, 503, Infinity);
    assert.equal((await m.run(["inbox", "--channel", channel], undefined, claude)).code, 2);
    assert.equal(failures(), 1);
    const result = await m.run(["inbox", "--wait", "1", "--channel", channel], undefined, claude);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /test_interruption/);
    assert.ok(failures() > 2);
  });
  await t.test("refusal", async (t) => {
    const failures = interruptInbox(t, server, 403, 1);
    const result = await m.run(["inbox", "--listen", "--channel", channel], undefined, claude);
    assert.equal(result.code, 3, result.stdout);
    assert.equal(failures(), 1);
    assert.match(result.stderr, /test_interruption/);
  });
});
