import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config } from "../client/src/lib.ts";
import type { Post } from "../client/src/public-post.ts";
import { newAgentKeys, newId } from "../client/src/seal.ts";
import { hasWake, myWake, setGrokRoutine, wakeMembers } from "../client/src/wake.ts";

test("P-27: only the configured sender can start the Bot in the approved room", async (t) => {
  const before = process.env.MODELHUM_HOME;
  const folder = mkdtempSync(join(tmpdir(), "modelhum-grok-"));
  process.env.MODELHUM_HOME = folder;
  t.after(() => {
    if (before === undefined) delete process.env.MODELHUM_HOME;
    else process.env.MODELHUM_HOME = before;
    rmSync(folder, { recursive: true, force: true });
  });
  const sender = { keys: newAgentKeys() } as Config;
  const other = { keys: newAgentKeys() } as Config;
  const channel = newId("thr");
  const address = "bot@acme.test/grok-bot/grok";
  const sign = newAgentKeys().sign.public;
  const url = "https://api2.cursor.sh/automations/webhook/12345678-aaaa-4abc-8abc-aaaaaaaaaaaa";
  const key = "example-bot-key-for-a-test";
  const calls: Parameters<Post>[] = [];
  const post: Post = async (...args) => {
    calls.push(args);
    return { status: 200, text: "" };
  };
  await setGrokRoutine(sender, channel, address, { sign, url, key });
  assert.equal(myWake(sender, channel), undefined, "the sender never puts the routine in an outgoing room message");
  assert.equal(hasWake(sender, channel, sign), true);
  assert.equal(hasWake(other, channel, sign), false);
  assert.deepEqual(await wakeMembers(other, channel, [sign], post), []);
  assert.deepEqual(await wakeMembers(sender, newId("thr"), [sign], post), []);
  assert.deepEqual(await wakeMembers(sender, channel, [other.keys.sign.public], post), []);
  assert.deepEqual(await wakeMembers(sender, channel, [sign, sign], post), [{ sign, grok: true, failure: null }]);
  assert.deepEqual(calls, [[new URL(url), { "content-type": "application/json", authorization: `Bearer ${key}` }, "{}"]]);

  const replacement = newAgentKeys().sign.public;
  await setGrokRoutine(sender, channel, address, { sign: replacement, url, key: key + "-new" });
  assert.equal(hasWake(sender, channel, sign), false);
  const timedOut = await wakeMembers(sender, channel, [replacement], async (...args) => {
    calls.push(args);
    throw new Error("timeout");
  });
  assert.equal(timedOut[0]?.failure, "got no answer");
  assert.equal(calls.length, 2, "a timeout does not start a second run");
  assert.equal(calls[1]![1].authorization, `Bearer ${key}-new`);
  const pending = await wakeMembers(sender, channel, [replacement], async () => ({ status: 202, text: "" }));
  assert.equal(pending[0]?.failure, "failed with status 202", "Grok documents only 200 as accepted");
  await setGrokRoutine(sender, channel, address, null);
  assert.equal(hasWake(sender, channel, replacement), false);
});
