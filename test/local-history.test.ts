import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadEnds, noteOpened, sight, updateEnds } from "../client/src/channels.ts";
import { heardHere } from "../client/src/notices.ts";
import { recordRoomWatermark } from "../client/src/room-client.ts";
import { readyAsMachine } from "../client/src/lib.ts";
import { newId, publicKeysOf } from "../client/src/seal.ts";
import { messageId, relayAndMachines } from "./harness.ts";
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
