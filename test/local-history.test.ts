import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadEnds, noteOpened, sight, updateEnds } from "../client/src/channels.ts";
import { heardHere } from "../client/src/notices.ts";
import { recordRoomWatermark } from "../client/src/room-client.ts";
import { readyAsMachine } from "../client/src/lib.ts";
import { newId, publicKeysOf } from "../client/src/seal.ts";
import { messageId, relayAndMachines, threadId } from "./harness.ts";
import { lyingRelay } from "./lying-relay.ts";

const { relay, machine } = relayAndMachines();

test("P-16: an omitted ID stays deleted if the relay later lists it again", async t => {
  const front = lyingRelay();
  await front.start(relay.url);
  t.after(() => front.stop());
  const desk = machine("history");
  const laptop = machine("history-sender");
  await desk.ok(["setup", "--email", "one@history.test", "--relay", front.url]);
  await laptop.ok(["setup", "--email", "two@history.test"]);
  await laptop.ok(["contacts", "add", "one@history.test"]);
  await desk.ok(["contacts", "accept", "two@history.test"]);
  const send = async (text: string) => messageId(await laptop.ok(["send", "--to", "one@history.test", "--new-agent"], text));
  const first = await send("first");
  await desk.ok(["channels", "delete", first]);
  const second = await send("second");
  front.lie({ post(q, answer) {
    if (q.path.startsWith("/v1/inbox?") && Array.isArray(answer.messages)) {
      return { ...answer, messages: answer.messages.filter(m => m.id !== first) };
    }
    return answer;
  } });
  await desk.ok(["channels", "delete", second]);
  front.honest();
  const listed = JSON.parse(await desk.ok(["channels", "--json"]));
  assert.deepEqual(listed.conversations, []);
  const file = join(desk.home, "deleted.json");
  assert.deepEqual(new Set(JSON.parse(readFileSync(file, "utf8")).ids), new Set([first, second]));
  writeFileSync(file, "{");
  const broken = await desk.run(["channels", "--json"]);
  assert.equal(broken.code, 3);
  assert.doesNotMatch(broken.stdout, /first|second/);
});

test("A-21: an old self-send remains mine when the relay replays it", async t => {
  const desk = machine("history-self");
  await desk.ok(["setup", "--email", "self@history.test"]);
  const home = process.env.MODELHUM_HOME;
  process.env.MODELHUM_HOME = desk.home;
  t.after(() => {
    if (home === undefined) delete process.env.MODELHUM_HOME;
    else process.env.MODELHUM_HOME = home;
  });
  const config = await readyAsMachine();
  const id = newId("msg", 1);
  const thread = newId("thr", 1);
  const peer = config.email + "/" + config.device + "/" + config.agent;
  await updateEnds(config, ends => {
    for (const session of ["a", "b"]) ends.push({
      channel: thread, owner: config.keys.sign.public, peer, peerKeys: publicKeysOf(config.keys), session, last: id, at: 1, lastAt: 1,
      sent: session === "a" ? [id] : [],
    });
  });
  assert.equal(sight(loadEnds(), config, { id, thread }, { session: "a" }), "mine");
  assert.equal(sight(loadEnds(), config, { id, thread }, { session: "b" }), "held");
});

for (const replace of [false, true]) {
  test("A-22: a suspended writer cannot restore the " + (replace ? "previous setup" : "reset setup"), async t => {
    const label = replace ? "newdesk" : "olddesk";
    const desk = machine(label);
    await desk.ok(["setup", "--email", label + "@history.test"]);
    const home = process.env.MODELHUM_HOME;
    process.env.MODELHUM_HOME = desk.home;
    t.after(() => {
      if (home === undefined) delete process.env.MODELHUM_HOME;
      else process.env.MODELHUM_HOME = home;
    });
    const config = await readyAsMachine();
    const id = newId("msg");
    const thread = newId("thr");
    const sent = { id, thread, to: label + "@history.test/" + label + "/main", peerKeys: publicKeysOf(config.keys) };
    await desk.ok(["reset", "--yes", "--local-only"], undefined, { MODELHUM_SERVICE_DRY_RUN: "1" });
    if (replace) await desk.ok(["setup", "--email", "new-owner@history.test"]);
    const writers = await Promise.allSettled([
      updateEnds(config, ends => ends.push({ channel: thread, session: "old", owner: config.keys.sign.public, peer: null, last: null, at: 1, lastAt: 1, sent: [] })),
      noteOpened(config, sent),
      heardHere(config, "old", [id]),
      recordRoomWatermark(thread, config, { epoch: 1, epochHash: "a".repeat(43) }),
    ]);
    assert.deepEqual(writers.map(result => result.status), Array(writers.length).fill("rejected"));
    for (const file of ["channels.json", "opened.json", "sessions", "room-watermarks.json"]) {
      assert.equal(existsSync(join(desk.home,file)), false, file);
    }
  });
}

for (const first of [true,false]) {
  test("A-21: a lost receipt preserves the sender of a self-channel " + (first ? "opening" : "reply"), async t => {
    const proxy = lyingRelay();
    await proxy.start(relay.url);
    t.after(() => proxy.stop());
    const label = first ? "first" : "second";
    const desk = machine(label);
    const me = label + "@history.test";
    const a = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "one" };
    const b = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "two" };
    await desk.ok(["setup", "--email", me, "--relay", proxy.url], undefined, a);
    const connect = (id: string) => ["connect-to-channel", me + "/" + label + "/claude", id];
    if (!first) {
      const opened = await desk.ok(["send","--to","claude"], "go", a);
      await desk.ok(connect(threadId(opened)), undefined, b);
    }
    let id = "", channel = "";
    proxy.lie({ post(req, answer) {
      if (req.method !== "POST" || req.path !== "/v1/messages") return answer;
      id = String(answer.id);
      channel = String(answer.thread);
      return {};
    } });
    const failed = await desk.run(first ? ["send","--to","claude"] : ["send"], "written before receipt", first ? a : b);
    assert.notEqual(failed.code, 0);
    assert.match(id, /^msg_/);
    proxy.honest();
    if (first) await desk.ok(connect(channel), undefined, b);
    const own = await desk.run(["read", id], undefined, first ? a : b);
    assert.equal(own.code, 3);
    assert.match(own.stdout, /this session sent/);
    const other = await desk.ok(["read", id], undefined, first ? b : a);
    assert.match(other, /written before receipt/);
  });
}

test("A-21: an opening with a lost receipt keeps replies in the sending session", async t => {
  const proxy = lyingRelay();
  await proxy.start(relay.url);
  t.after(() => proxy.stop());
  const desk = machine("replyowner");
  const a = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "one" };
  const b = { CODEX_THREAD_ID: "other" };
  await desk.ok(["setup", "--email", "sender@history.test", "--relay", proxy.url], undefined, a);
  await desk.ok(["agents", "add"], undefined, b);
  let channel = "";
  proxy.lie({ post(req, answer) {
    if (req.method !== "POST" || req.path !== "/v1/messages") return answer;
    channel = String(answer.thread);
    return {};
  } });
  const failed = await desk.run(["send", "--to", "codex"], "before receipt", a);
  assert.notEqual(failed.code, 0);
  assert.match(channel, /^thr_/);
  proxy.honest();
  await desk.ok(["connect-to-channel", "sender@history.test/replyowner/claude", channel], undefined, b);
  const answer = messageId(await desk.ok(["send"], "the answer", b));
  const other = { ...a, CLAUDE_CODE_SESSION_ID: "unrelated" };
  const unseen = await desk.run(["read", answer], undefined, other);
  assert.equal(unseen.code, 3);
  assert.doesNotMatch(unseen.stdout, /the answer/);
  assert.match(await desk.ok(["read", answer], undefined, a), /the answer/);
  const moved = await desk.ok(["connect-to-channel", "sender@history.test/replyowner/codex", channel], undefined, other);
  assert.match(moved, /Moved/);
  assert.equal((await desk.run(["send", "--channel", channel], "from old", a)).code, 3);
  await desk.ok(["send", "--channel", channel], "from new", other);
});
