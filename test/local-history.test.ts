import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadEnds, sight, updateEnds } from "../client/src/channels.ts";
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
  await updateEnds(ends => {
    for (const session of ["a", "b"]) ends.push({
      channel: thread, owner: config.keys.sign.public, peer, peerKeys: publicKeysOf(config.keys), session, last: id, at: 1, lastAt: 1,
      sent: session === "a" ? [id] : [],
    });
  });
  assert.equal(sight(loadEnds(), config, { id, thread }, { session: "a" }), "mine");
  assert.equal(sight(loadEnds(), config, { id, thread }, { session: "b" }), "held");
});
