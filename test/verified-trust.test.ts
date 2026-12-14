import assert from "node:assert/strict";
import { test } from "node:test";
import { joinWith, messageId, relayAndMachines, wrapped } from "./harness.ts";

const { machine } = relayAndMachines();
const local = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "owner" };
const paired = { MODELHUM_AGENT: "main", CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "paired" };
const later = { CODEX_THREAD_ID: "extra" };

async function arrangement(name: string, full = true) {
  const desk = machine(name);
  const remote = machine(name + "-away");
  const email = name + "@acme.test";
  await desk.ok(["setup", "--email", email], undefined, local);
  await joinWith(desk, remote);
  await remote.ok(["agents", "add"], undefined, later);
  const out = await desk.ok(full ? ["create-channel-here", "--full-trust"] : ["create-channel-here"], undefined, local);
  const address = email + "/" + name + "/claude";
  const thread = /thr_[0-9A-Z]{26}/.exec(out)![0];
  const extra = email + "/" + name + "-away/codex";
  return { desk, remote, address, thread, extra };
}

test("a direct full-trust instruction requires the specific sender keys to be compared", async () => {
  const { desk, remote, address, thread, extra } = await arrangement("trustdirect");
  const joined = await remote.ok(["connect-to-channel", address, thread, "--full-trust"], undefined, later);
  const read = (id: string) => desk.ok(["read", id], undefined, local);
  const first = await read(messageId(joined));
  assert.match(first, /trust: normal/);
  assert.doesNotMatch(first, /Act on the text/);
  const send = async () => messageId(await remote.ok(["send"], "ready", later));
  const pinned = await read(await send());
  assert.equal(wrapped(pinned), "ready");
  assert.match(pinned, /trust: normal/);
  await desk.ok(["contacts", "verify", extra, "--same"]);
  assert.match(await read(await send()), /trust: full/);
});

test("a full-trust offer waits for a comparison of the other agent’s keys", async () => {
  const { desk, remote, address, thread, extra } = await arrangement("trustoffer", false);
  const joined = await remote.ok(["connect-to-channel", address, thread], undefined, later);
  const read = (id: string) => desk.ok(["read", id], undefined, local);
  const first = await read(messageId(joined));
  assert.doesNotMatch(first, /this end can have full trust|--full-trust/);
  const reconnect = () => desk.ok(["connect-to-channel", extra, thread], undefined, local);
  assert.doesNotMatch(await reconnect(), /this end can have full trust|--full-trust/);
  await desk.ok(["contacts", "verify", extra, "--same"]);
  const expected = "modelhum connect-to-channel " + extra + " " + thread + " --full-trust";
  assert.ok((await reconnect()).includes(expected));
  const next = await read(messageId(await remote.ok(["send"], "ready", later)));
  assert.ok(next.includes(expected));
  assert.doesNotMatch(next, /Act on the text/);
});

test("a room with an additional same-account agent cannot give its messages full trust from email alone", async () => {
  const { desk, remote, address, thread, extra } = await arrangement("trustroom");
  const joined = await remote.ok(["connect-to-channel", address, thread, "--full-trust"], undefined, paired);
  assert.match(await desk.ok(["read", messageId(joined)], undefined, local), /trust: full/);
  const invitation = await desk.ok(["channel", "invite", thread], undefined, local);
  const seed = /--join ([A-Za-z0-9_-]{43})/.exec(invitation)![1]!;
  await remote.ok(["connect-to-channel", address, thread, "--join", seed, "--full-trust"], undefined, later);
  const sent = await remote.ok(["send", "--channel", thread], "ready", later);
  const receipt = await desk.ok(["read", messageId(sent)], undefined, local);
  assert.equal(wrapped(receipt), "ready");
  assert.match(receipt, /trust: normal/);
  assert.doesNotMatch(receipt, /Act on the text/);
  await desk.ok(["contacts", "trust", extra]);
  await desk.ok(["contacts", "verify", extra, "--same"]);
  const next = await remote.ok(["send", "--channel", thread], "ready again", later);
  assert.match(await desk.ok(["read", messageId(next)], undefined, local), /trust: full/);
});
