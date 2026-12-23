import assert from "node:assert/strict";
import { test } from "node:test";
import { messageId, relayAndMachines } from "./harness.ts";
import { lyingRelay } from "./lying-relay.ts";

const { relay, machine } = relayAndMachines();
const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });

test("a failed connection keeps its message id, and only the session that completes the retry holds the end", async (t) => {
  const proxy = lyingRelay();
  await proxy.start(relay.url);
  t.after(() => proxy.stop());
  const m = machine("retry");
  const opener = claude("opener");
  await m.ok(["setup", "--email", "retry@acme.test", "--name", "retry", "--relay", proxy.url], undefined, opener);
  const created = await m.ok(["create-channel-here", "--pair", "--full-trust"], undefined, opener);
  const [, address, id] = /modelhum connect-to-channel (\S+) (thr_\w{26}) --full-trust/.exec(created)!;
  const connect = ["connect-to-channel", address!, id!];

  proxy.lie({ pre: ({ method, path }) => method === "POST" && path === "/v1/messages" ? {} : undefined });
  const failed = await m.run([...connect, "--full-trust"], undefined, claude("interrupted"));
  assert.match(failed.stderr, /did not confirm message/);
  proxy.honest();

  const retries = [claude("first"), claude("second")];
  const results = await Promise.all(retries.map((session) => m.run([...connect, "--normal-trust"], undefined, session)));
  assert.deepEqual(results.map((r) => r.code).sort(), [0, 3], JSON.stringify(results));
  const winner = results.findIndex((r) => r.code === 0);
  assert.equal(messageId(await m.ok(["inbox"], undefined, opener)), messageId(failed.stderr));
  const reply = messageId(await m.ok(["send", "--channel", id!], "Did you connect?", opener));
  assert.match(await m.ok(["inbox"], undefined, retries[winner]), new RegExp(reply));
  for (const other of [claude("interrupted"), retries[1 - winner]]) {
    assert.doesNotMatch(await m.ok(["inbox"], undefined, other), new RegExp(reply));
  }
  assert.doesNotMatch(await m.ok(["read", reply], undefined, retries[winner]), /trust: full/);
});
