import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { noteSent } from "../client/src/channels.ts";
import { api, identity } from "../client/src/lib.ts";
import { atOf, newId, publicKeysOf, sealMessage } from "../client/src/seal.ts";
import { messageId, relayAndMachines, until } from "./harness.ts";
import { lyingRelay } from "./lying-relay.ts";

const { machine, relay, server } = relayAndMachines();
const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
const codex = (session: string) => ({ CODEX_THREAD_ID: session });
const left = claude("left");
const right = codex("right");
const other = claude("other");
const line = (text: string) => {
  const match = /handoff connect-to-channel (\S+) (thr_\w+)/.exec(text);
  assert.ok(match);
  return [match[1]!, match[2]!] as const;
};

async function programs(name: string, url = relay.url) {
  const m = machine(name);
  await m.ok(["setup", "--email", name + "@example.test", "--relay", url], undefined, left);
  await m.ok(["agents", "add"], undefined, right);
  return m;
}

test("the reader sees direct mail behind a whole page of another session's channel mail", async () => {
  const m = await programs("pages");
  const direct = messageId(await m.ok(["send", "--to", "claude", "--new-agent"], "For any session", right));
  const [address, channel] = line(await m.ok(["create-channel-here"], undefined, left));
  await m.ok(["connect-to-channel", address, channel], undefined, right);
  for (let i = 1; i < 50; i++) await m.ok(["send"], "Channel message " + i, right);

  for (const args of [["inbox"], ["inbox", "--all"], ["wait", "--timeout", "1"]]) {
    assert.match(await m.ok(args, undefined, other), new RegExp(direct));
  }
  await m.ok(["watch", "--once"]);
  const notice = await m.ok(["notice", "hook", "--harness", "claude"], JSON.stringify({ session_id: "other", hook_event_name: "UserPromptSubmit" }));
  assert.match(notice, /1 new message from "pages@example.test\/pages\/codex"/);
  await m.ok(["read", direct], undefined, other);
  const waiting = m.start(["wait", "--timeout", "5"], undefined, other);
  await until(() => relay.waiting() === 1, "the session to wait with a full hidden page");
  const next = messageId(await m.ok(["send", "--to", "claude"], "New direct message", right));
  assert.match((await waiting.done).stdout, new RegExp(next));
});

test("channels and their session visibility follow a local agent rename", async () => {
  const m = await programs("names");
  const [address, channel] = line(await m.ok(["create-channel-here"], undefined, left));
  await m.ok(["connect-to-channel", address, channel], undefined, right);
  const text = messageId(await m.ok(["send"], "Message before rename", right));

  // The installed client can encounter channel ends from before they stored their owner key.
  const file = join(m.home, "channels.json");
  const saved = JSON.parse(readFileSync(file, "utf8")) as { owner?: string }[];
  for (const end of saved) delete end.owner;
  writeFileSync(file, JSON.stringify(saved));
  await m.ok(["agents", "rename", "claude", "reviewer"], undefined, left);
  assert.match(await m.ok(["whoami"], undefined, left), new RegExp(channel));
  // Another local agent now holds the name that this old channel file gives its owner.
  await m.ok(["agents", "add", "claude"], undefined, right);
  writeFileSync(file, JSON.stringify(saved));
  assert.match(await m.ok(["whoami"], undefined, left), new RegExp(channel));
  assert.doesNotMatch(await m.ok(["--as", "claude", "whoami"], undefined, left), new RegExp(channel));
  assert.doesNotMatch(await m.ok(["inbox"], undefined, other), new RegExp(text));
  assert.equal((await m.run(["read", text], undefined, other)).code, 3);
  assert.match(await m.ok(["send"], "From the renamed agent", left), new RegExp(channel));
  assert.match(await m.ok(["send"], "Back to its new address", right), /to names@example\.test\/names\/reviewer on the channel/);
});

test("self-channel senders keep ownership beyond 100 receipts and neither session claims an ambiguous legacy message", async (t) => {
  const m = machine("ledger");
  await m.ok(["setup", "--email", "ledger@example.test"], undefined, left);
  const [address, channel] = line(await m.ok(["create-channel-here"], undefined, left));
  await m.ok(["connect-to-channel", address, channel], undefined, other);
  const stored = m.config();
  const config = identity({ ...stored, device: stored.device!, machine: stored.machine! }, "claude");
  const peerKeys = publicKeysOf(config.keys);
  const previousHome = process.env.HANDOFF_HOME;
  process.env.HANDOFF_HOME = m.home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HANDOFF_HOME;
    else process.env.HANDOFF_HOME = previousHome;
  });

  let parent = messageId(await m.ok(["sent"], undefined, other));
  const first = newId("msg");
  for (let i = 0; i <= 100; i++) {
    const id = i === 0 ? first : newId("msg");
    const envelope = { id, thread: channel, from: address, to: address, toBox: peerKeys.box, re: parent, at: atOf(Date.now()) };
    const sealed = sealMessage({ title: "", body: "From the left session" }, envelope, config.keys);
    await api(config.relay, "POST", "/v1/messages", { token: config.token, body: { envelope, sealed } });
    await noteSent(config, left.CLAUDE_CODE_SESSION_ID, { id, thread: channel, to: address, peerKeys });
    parent = id;
  }
  assert.doesNotMatch(await m.ok(["inbox"], undefined, left), new RegExp(first));
  assert.match(await m.ok(["inbox"], undefined, other), new RegExp(first));

  const file = join(m.home, "channels.json");
  const old = JSON.parse(readFileSync(file, "utf8")) as { sent: string[] }[];
  for (const end of old) end.sent = end.sent.slice(-100);
  writeFileSync(file, JSON.stringify(old));
  for (const session of [left, other]) assert.equal((await m.run(["read", first], undefined, session)).code, 3);
  assert.match(await m.ok(["read", first]), /From the left session/);
});

test("a peer on another machine can keep using its channel after an agent or device rename", async () => {
  const a = machine("channel-a"), b = machine("channel-b");
  await a.ok(["setup", "--email", "a@example.test"], undefined, left);
  await b.ok(["setup", "--email", "b@example.test"], undefined, right);
  await a.ok(["connect", "b@example.test"], undefined, left);
  await b.ok(["accept", "a@example.test"], undefined, right);
  const [address, channel] = line(await a.ok(["create-channel-here"], undefined, left));
  await b.ok(["connect-to-channel", address, channel], undefined, right);
  await a.ok(["agents", "rename", "claude", "writer"], undefined, left);
  assert.match(await b.ok(["send"], "After agent rename", right), /to a@example\.test\/channel-a\/writer/);
  await a.ok(["devices", "rename", "station"], undefined, left);
  assert.match(await b.ok(["send"], "After device rename", right), /to a@example\.test\/station\/writer/);
});

test("retrying a join after losing its committed response finishes the same connection", async (t) => {
  const proxy = lyingRelay();
  await proxy.start(relay.url);
  t.after(() => proxy.stop());
  const m = await programs("retry", proxy.url);
  const args = ["connect-to-channel", ...line(await m.ok(["create-channel-here"], undefined, left))];
  let sends = 0;
  proxy.lie({ post(req, answer) {
    if (req.method === "POST" && req.path === "/v1/messages" && ++sends === 1) return undefined;
    return answer;
  } });
  assert.equal((await m.run(args, undefined, right)).code, 2);
  const first = messageId(await m.ok(["sent"], undefined, right));
  await m.ok(args, undefined, right);
  assert.match(await m.ok(["whoami"], undefined, right), new RegExp(args[2]!));
  assert.equal((await m.ok(["sent"], undefined, right)).match(/msg_\w+/g)?.length, 1);
  assert.match(await m.ok(["send"], "A follow-up after reconnect", right), /on the channel/);
  assert.match(await m.ok(["inbox"], undefined, left), new RegExp("re " + first));
});

test("recovering a self-channel join from a third session asks which end to take over", async (t) => {
  const proxy = lyingRelay();
  await proxy.start(relay.url);
  t.after(() => proxy.stop());
  const m = machine("retry-self");
  await m.ok(["setup", "--email", "self@example.test", "--relay", proxy.url], undefined, left);
  const [address, id] = line(await m.ok(["create-channel-here"], undefined, left));
  const args = ["connect-to-channel", address, id];
  proxy.lie({ post: (req, answer) => req.path === "/v1/messages" ? undefined : answer });
  assert.equal((await m.run(args, undefined, other)).code, 2);
  proxy.honest();
  const third = claude("third");
  const resumed = await m.run(args, undefined, third);
  assert.equal(resumed.code, 3);
  assert.match(resumed.stdout, /this session holds neither end/);
  assert.match(await m.ok(["whoami"], undefined, other), new RegExp(id));
  assert.doesNotMatch(await m.ok(["whoami"], undefined, third), new RegExp(id));
  assert.match(await m.ok([...args, "--end", "joined"], undefined, third), /Moved the end/);
});

test("wait reports the first contact request that arrives while it is blocked", async () => {
  const a = machine("contact-writer"), b = machine("contact-reader");
  await a.ok(["setup", "--email", "writer@example.test"]);
  await b.ok(["setup", "--email", "reader@example.test"]);
  const pending = b.start(["wait", "--timeout", "2"]);
  await until(() => relay.waiting() === 1, "the first blocking poll");
  await a.ok(["connect", "reader@example.test"]);
  assert.match((await pending.done).stdout, /1 contact request waiting/);
});

test("the watcher leaves a revoked token alone and keeps delivering for the other agent", async (t) => {
  const m = await programs("revoked");
  const remote = machine("revoker");
  const invite = await m.ok(["agents", "invite", "revoker"], undefined, left);
  const code = /--invite (\S+)/.exec(invite)![1]!;
  await remote.ok(["setup", "--invite", code]);
  await remote.ok(["agents", "remove", "revoked/codex"]);
  const token = m.config().agents.codex!.token;
  let attempts = 0;
  function count(req: IncomingMessage) {
    if (req.headers.authorization === "Bearer " + token && req.url?.startsWith("/v1/inbox")) attempts++;
  }
  server.on("request", count);
  t.after(() => { server.off("request", count); });
  const watcher = m.start(["watch"]);
  try {
    await until(() => attempts > 0, "watcher to notice revocation");
    const fresh = messageId(await m.ok(["send", "--to", "claude"], "A live message", left));
    const state = join(m.home, "watch.json");
    await until(() => existsSync(state) && readFileSync(state, "utf8").includes(fresh), "the other agent to receive its notice");
    assert.equal(attempts, 1);
  } finally {
    await watcher.stop();
    await until(() => relay.waiting() === 0, "the final long poll to close");
  }
});
