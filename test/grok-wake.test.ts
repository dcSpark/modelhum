import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config } from "../client/src/lib.ts";
import { keyHash, newAgentKeys, newId } from "../client/src/seal.ts";
import { hasWake, removeGrokWebhooksOfOlderClient } from "../client/src/wake.ts";
import { relayAndMachines } from "./harness.ts";

const { machine } = relayAndMachines();
const address = "bot@acme.test/grok-bot/grok";
const url = "https://api2.cursor.sh/automations/webhook/12345678-aaaa-4abc-8abc-aaaaaaaaaaaa";
const key = "example-bot-key-for-a-test";

test("P-27: a program other than Grok Bot cannot run wake grok, and keeps no webhook", async () => {
  const mac = machine("macbook");
  for (const program of ["claude", "codex", "grok", "chatgpt-work", "none"]) {
    for (const words of [["register"], ["answer", "bot@acme.test"], [newId("thr"), address], [newId("thr"), address, "off"]]) {
      const refused = await mac.run(["wake", "grok", ...words], `${url}\n${key}\n`, { MODELHUM_HARNESS: program });
      assert.deepEqual(refused, {
        code: 3,
        stdout: "",
        stderr: "modelhum: only Grok Bot uses modelhum wake grok.\n\nTo let the relay start the Bot, run this command in Grok Bot:\n  modelhum wake grok register\n",
      }, `${program}: ${words.join(" ")}`);
    }
  }
  assert.ok(!existsSync(join(mac.home, "wake.json")));
});

test("P-27: the client removes the webhooks that an older client saved, and nothing else", async (t) => {
  const before = process.env.MODELHUM_HOME;
  const folder = mkdtempSync(join(tmpdir(), "modelhum-grok-"));
  process.env.MODELHUM_HOME = folder;
  t.after(() => {
    if (before === undefined) delete process.env.MODELHUM_HOME;
    else process.env.MODELHUM_HOME = before;
    rmSync(folder, { recursive: true, force: true });
  });
  const sender = { keys: newAgentKeys() } as Config;
  const owner = keyHash(sender.keys.sign.public);
  const channel = newId("thr");
  const [bot, member, claude] = [newAgentKeys().sign.public, newAgentKeys().sign.public, newAgentKeys().sign.public];
  const wake = { id: "sub_test", url: "https://chatgpt.example.com/callback", secret: "whsec_" + "a".repeat(32), until: Date.now() + 3_600_000 };
  const kept = {
    mine: [{ owner, channel, at: 1, wake, told: true }],
    peers: [{ channel, sign: keyHash(member), seq: 3, wake, verified: wake.url }],
    agents: [{ sign: keyHash(member), at: 2, wake }],
    claude: [{ owner, channel, address: "ana@acme.test/web/claude", sign: keyHash(claude), session: "session_01HJKLMNPQRSTUVWXYZ12345", queued: true }],
  };
  const file = join(folder, "wake.json");
  await removeGrokWebhooksOfOlderClient();
  assert.ok(!existsSync(file), "a computer without a wake file gets none");
  const older = { ...kept, grok: [{ owner, channel, address, sign: keyHash(bot), url, key, pending: { owner, seq: 4 } }] };
  writeFileSync(file, JSON.stringify(older));

  assert.equal(hasWake(sender, channel, bot), false, "the relay starts the Bot, so the sender must not skip it");
  assert.equal(hasWake(sender, channel, member), true);
  await removeGrokWebhooksOfOlderClient();
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), kept);
});

test("P-27: the watcher removes the webhooks that an older client saved", async () => {
  const mac = machine("studio");
  await mac.ok(["setup", "--email", "ana@acme.test", "--name", "studio"], undefined, { CODEX_THREAD_ID: "sender" });
  const file = join(mac.home, "wake.json");
  writeFileSync(file, JSON.stringify({ mine: [], peers: [], grok: [{ url, key }] }));
  await mac.ok(["watch", "--once"]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { mine: [], peers: [] });
});
