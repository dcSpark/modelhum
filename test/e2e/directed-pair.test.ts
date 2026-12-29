import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Bucket } from "../attachment-bucket.ts";
import { messageId, relayAndMachines, threadId } from "../harness.ts";
import { checkDownload, checkExchange, pairFor, suites, type ChannelList, type ChannelView } from "./directed-pair.ts";

test("the E2E workflow runs each suite once, and never the one with real models", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/e2e.yml", import.meta.url), "utf8");
  // A job runs the suites of one line, with spaces between them, as MODELHUM_E2E_SUITE takes them.
  const jobs = [...workflow.matchAll(/^ +suites: ([a-z -]+)$/gm)].flatMap((line) => line[1]!.split(" "));
  assert.deepEqual(jobs.sort(), suites.toSorted());
});

test("the suites have each direction between two programs, on one device and across two", () => {
  const directions = ["claude-to-codex", "claude-to-antigravity", "codex-to-claude", "codex-to-antigravity", "antigravity-to-claude", "antigravity-to-codex"];
  assert.deepEqual(suites.filter((suite) => suite.includes("-to-")).sort(), [...directions, ...directions.map((suite) => "remote-" + suite)].sort());
  for (const suite of directions) {
    const { from, to } = pairFor(suite);
    assert.equal(`${from}-to-${to}`, suite);
  }
  assert.throws(() => pairFor("claude-to-claude"), /Unknown/);
});

const { machine } = relayAndMachines({ attachments: new Bucket() });

test("the checks of a pair require a linked reply in each direction, full trust, reads and both exact copies", async () => {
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
  const question = await m.ok(["ask", "--channel", id], "Please reply with PONG " + code, a);
  await read(question, b);
  await read(await m.ok(["reply", messageId(question)], "PONG " + code, b), a);
  const back = await m.ok(["ask", "--channel", id], "What do you send next?", b);
  await read(back, a);
  await read(await m.ok(["reply", messageId(back)], "A file.", a), b);
  const sample = join(m.userHome, "sample.txt");
  const bytes = Buffer.from("Test sample\n");
  writeFileSync(sample, bytes);
  const saved = await read(await m.ok([...send, "--file", sample], "Return this file.", a), b);
  const path = JSON.parse(/Saved attachment 1 to (".*")\./.exec(saved)![1]!);
  await read(await m.ok([...send, "--file", path], undefined, b), a);
  const end = /in message (msg_\w{26})/.exec(await m.ok(["close-channel", id], undefined, a))![1]!;
  const list: ChannelList = JSON.parse(await m.ok(["channels", "--json"]));
  const view = async (): Promise<ChannelView> => JSON.parse(await m.ok(["channels", id, "--json"]));
  const check = (v: ChannelView) => checkExchange(pair, list, v, code, bytes.length);
  const unread = await view();
  assert.throws(() => check(unread), /did not read/);
  await read(end, b);
  const complete = await view();
  check(complete);
  for (const folder of [m.home, m.userHome]) checkDownload(folder, bytes);
  assert.throws(() => checkDownload(m.home, Buffer.from("different")));
  const changed = (change: (messages: ChannelView["messages"]) => void) => {
    const copy = structuredClone(complete);
    change(copy.messages);
    return () => check(copy);
  };
  assert.throws(changed((messages) => messages.unshift(messages.pop()!)), /in that order/);
  assert.throws(changed((messages) => { messages[2]!.re = messages[0]!.id; }), /antigravity does not name the question/);
  assert.throws(changed((messages) => { messages[4]!.re = null; }), /codex does not name the question/);
  list.channels[0]!.fullTrust = false;
  assert.throws(() => check(complete), /full trust/);
});
