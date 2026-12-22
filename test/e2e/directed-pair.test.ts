import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Bucket } from "../attachment-bucket.ts";
import { messageId, relayAndMachines, threadId } from "../harness.ts";
import { checkDownload, checkExchange, models, pairFor, type ChannelList, type ChannelView } from "./directed-pair.ts";

test("E2E runs every ordered pair of different programs once", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/e2e.yml", import.meta.url), "utf8");
  const suites = [...workflow.matchAll(/^\s*- (\w+-to-\w+)$/gm)].map((m) => m[1]!);
  const names = Object.keys(models);
  const expected = names.flatMap((from) => names.filter((to) => from !== to).map((to) => from + "-to-" + to));
  assert.deepEqual(suites.sort(), expected.sort());
  for (const suite of suites) assert.equal(Object.values(pairFor(suite)).join("-to-"), suite);
  assert.throws(() => pairFor("claude-to-claude"), /Unknown/);
});

const { machine } = relayAndMachines({ attachments: new Bucket() });

test("the live checks require two linked replies, full trust, reads and both exact copies", async () => {
  const pair = pairFor("codex-to-antigravity");
  const m = machine("exchange");
  const temp = (path: string) => ({ TMPDIR: path, TMP: path, TEMP: path });
  const a = { CODEX_THREAD_ID: "sender", ...temp(m.userHome) };
  const b = { MODELHUM_HARNESS: pair.to, ...temp(m.home) };
  await m.ok(["setup", "--email", "exchange@acme.test"], undefined, a);
  await m.ok(["agents", "add", pair.to]);
  const id = threadId(await m.ok(["create-channel-here", "--pair", "--full-trust"], undefined, a));
  const joined = await m.ok(["connect-to-channel", "exchange@acme.test/exchange/codex", id, "--full-trust"], undefined, b);
  const read = (sent: string, who: Record<string, string>) => m.ok(["read", messageId(sent), "--save-trusted"], undefined, who);
  await read(joined, a);
  const send = ["send", "--channel", id];
  const code = "1357abcd";
  await read(await m.ok(send, "Send PONG " + code, a), b);
  await read(await m.ok(send, "PONG " + code, b), a);
  const sample = join(m.userHome, "sample.txt");
  const bytes = Buffer.from("Test sample\n");
  writeFileSync(sample, bytes);
  const saved = await read(await m.ok([...send, "--file", sample], "Return this file.", a), b);
  const path = JSON.parse(/Saved attachment 1 to (".*")\./.exec(saved)![1]!);
  const back = await m.ok([...send, "--file", path], undefined, b);
  const list: ChannelList = JSON.parse(await m.ok(["channels", "--json"]));
  const view = async (): Promise<ChannelView> => JSON.parse(await m.ok(["channels", id, "--json"]));
  const check = (v: ChannelView) => checkExchange(pair, list, v, code, bytes.length);
  const unread = await view();
  assert.throws(() => check(unread), /did not read/);
  await read(back, a);
  const complete = await view();
  check(complete);
  for (const folder of [m.home, m.userHome]) checkDownload(folder, bytes);
  assert.throws(() => checkDownload(m.home, Buffer.from("different")));
  const last = complete.messages.at(-1)!;
  last.re = null;
  assert.throws(() => check(complete), /returned file/);
  list.channels[0]!.fullTrust = false;
  assert.throws(() => check(complete), /full trust/);
  await m.ok(["close-channel", id]);
});
