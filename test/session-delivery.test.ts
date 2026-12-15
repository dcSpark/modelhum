import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { newId } from "../client/src/seal.ts";
import { joinWith, messageId, relayAndMachines, threadId, until } from "./harness.ts";

const { machine, relay, server } = relayAndMachines();
type Machine = ReturnType<typeof machine>;
const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
const codex = (session: string) => ({ CODEX_THREAD_ID: session });
const left = claude("left");
const right = codex("right");
const other = claude("other");
const line = (text: string) => {
  const match = /modelhum connect-to-channel (\S+) (thr_\w+)/.exec(text);
  assert.ok(match);
  return [match[1]!, match[2]!] as const;
};

async function programs(name: string, url = relay.url) {
  const m = machine(name);
  await m.ok(["setup", "--email", name + "@example.test", "--relay", url], undefined, left);
  await m.ok(["agents", "add"], undefined, right);
  return m;
}

test("the reader sees a message on its channel behind a whole page of another session's channel mail", async () => {
  const m = await programs("pages");
  const second = codex("second");
  const [opener, mine] = line(await m.ok(["send", "--to", "codex"], "Opening this session's channel", other));
  await m.ok(["connect-to-channel", opener, mine], undefined, second);
  const direct = messageId(await m.ok(["send"], "For the other session", second));
  const [address, channel] = line(await m.ok(["send", "--to", "codex"], "Opening the channel", left));
  await m.ok(["connect-to-channel", address, channel], undefined, right);
  for (let i = 1; i <= 50; i++) await m.ok(["send"], "Channel message " + i, right);

  await m.ok(["watch", "--once"]);
  const notice = await m.ok(["notice", "hook", "--harness", "claude"], JSON.stringify({ session_id: "other", hook_event_name: "UserPromptSubmit" }));
  assert.match(notice, new RegExp(`^Modelhum notice: 1 new message from "pages@example\\.test/pages/codex", on this session's channel ${mine}\\.\\n`));
  for (const args of [["inbox"], ["inbox", "--wait", "1"]]) {
    assert.match(await m.ok(args, undefined, other), new RegExp(direct));
  }
  await m.ok(["read", direct], undefined, other);
  const waiting = m.start(["inbox", "--wait", "5"], undefined, other);
  await until(() => relay.sockets() === 1, "the session to wait with a full hidden page");
  const next = messageId(await m.ok(["send"], "A new message on this session's channel", second));
  assert.match((await waiting.done).stdout, new RegExp(next));
});

test("channels and their session visibility follow a local agent rename", async () => {
  const m = await programs("names");
  const [address, channel] = line(await m.ok(["send", "--to", "codex"], "Opening the channel", left));
  await m.ok(["connect-to-channel", address, channel], undefined, right);
  const text = messageId(await m.ok(["send"], "Message before rename", right));
  await m.ok(["agents", "rename", "claude", "reviewer"], undefined, left);
  assert.match(await m.ok(["status"], undefined, left), new RegExp(channel));
  // A new agent with the old name holds none of the renamed agent's channels.
  await m.ok(["agents", "add", "claude"], undefined, right);
  assert.doesNotMatch(await m.ok(["--as", "claude", "status"], undefined, left), new RegExp(channel));
  assert.doesNotMatch(await m.ok(["inbox"], undefined, other), new RegExp(text));
  assert.equal((await m.run(["read", text], undefined, other)).code, 3);
  assert.match(await m.ok(["send"], "From the renamed agent", left), new RegExp(channel));
  assert.match(await m.ok(["send"], "Back to its new address", right), /to names@example\.test\/names\/reviewer on the channel/);
});

let ledgerTime = Date.now();
const ledger = relayAndMachines({ now: () => ledgerTime });

test("on a self-channel the sender of more than 100 messages still sees none of its own", async () => {
  const m = ledger.machine("ledger");
  await m.ok(["setup", "--email", "ledger@example.test"], undefined, left);
  const opened = await m.ok(["send", "--to", "claude"], "Message 0", left);
  const [address, channel] = line(opened);
  await m.ok(["connect-to-channel", address, channel], undefined, other);
  const first = messageId(opened);
  for (let i = 1; i < 100; i++) await m.ok(["send"], "Message " + i, left);
  assert.match((await m.run(["send"], "One more", left)).stderr, /too_many_messages/);
  ledgerTime += 86_400_000;
  await m.ok(["send"], "First message of the next day", left);
  assert.equal((await m.run(["read", first], undefined, left)).code, 3);
  assert.match(await m.ok(["inbox"], undefined, other), new RegExp(first));
});

test("a terminal does not send on a channel between two sessions of its agent here, where the message would be for both", async () => {
  const m = machine("terminal");
  await m.ok(["setup", "--email", "terminal@example.test"], undefined, left);
  const opened = await m.ok(["send", "--to", "claude"], "Opening the channel", left);
  const [address, channel] = line(opened);
  await m.ok(["connect-to-channel", address, channel], undefined, other);
  await m.ok(["read", messageId(opened)], undefined, other);
  const refused = await m.run(["send", "--channel", channel], "From the terminal");
  assert.deepEqual([refused.code, refused.stdout], [3, ""]);
  assert.equal(refused.stderr, `modelhum: the channel ${channel} is between two sessions of claude on this machine.\nSend from one of those two sessions.\n`);
  assert.equal((await m.ok(["inbox", "--sent"])).match(/msg_\w{26}/g)?.length, 1, "nothing more was sent");
  assert.match(await m.ok(["send"], "From the left session", left), new RegExp(`on the channel ${channel}\\.`));
});

test("an end forgets the ids of its messages that the relay no longer keeps", async () => {
  const m = machine("forget");
  await m.ok(["setup", "--email", "forget@example.test"], undefined, left);
  const [address, channel] = line(await m.ok(["send", "--to", "claude"], "Opening the channel", left));
  await m.ok(["connect-to-channel", address, channel], undefined, other);
  const file = join(m.home, "channels.json");
  const sentIds = () => (JSON.parse(readFileSync(file, "utf8")) as { sent: string[] }[]).flatMap((end) => end.sent);
  const expired = newId("msg", Date.now() - 32 * 86_400_000);
  const ends = JSON.parse(readFileSync(file, "utf8")) as { sent: string[] }[];
  for (const end of ends) end.sent.unshift(expired);
  writeFileSync(file, JSON.stringify(ends));
  const kept = messageId(await m.ok(["send"], "A new message", left));
  assert.ok(!sentIds().includes(expired));
  assert.ok(sentIds().includes(kept));
});

/**
 * Writes the ends that an earlier client left when the relay's answer to a session's join message
 * was lost: the opener's end, which had heard of no message yet, and the end that waited for that answer.
 */
function lostJoin(m: Machine, channel: string, opener: { agent: string; session: string }, joiner: { agent: string; session: string; peer: string; message: string }) {
  const owner = (agent: string) => m.config().agents[agent]!.keys.sign.public;
  const at = Date.now();
  writeFileSync(join(m.home, "channels.json"), JSON.stringify([
    { channel, owner: owner(opener.agent), session: opener.session, peer: null, last: null, lastAt: 0, at, sent: [], role: "opened" },
    { channel, owner: owner(joiner.agent), session: joiner.session, peer: joiner.peer, last: joiner.message, lastAt: 0, at, sent: [joiner.message], joining: true, role: "joined" },
  ]));
}

test("A-21: the same line takes again the end that an earlier client wrote while it sent a join message, and sends nothing", async () => {
  const m = await programs("retry");
  // The join message that an earlier client sent from Codex to the channel that Claude Code opened.
  const sent = await m.ok(["send", "--to", "claude"], "Connected to the channel", right);
  const address = "retry@example.test/retry/claude";
  const id = threadId(sent);
  const first = messageId(sent);
  lostJoin(m, id, { agent: "claude", session: "left" }, { agent: "codex", session: "right", peer: address, message: first });
  assert.match(await m.ok(["connect-to-channel", address, id], undefined, right), new RegExp(`^Connected to the channel ${id}, with ${address}\\.\\n`));
  assert.match(await m.ok(["status"], undefined, right), new RegExp(id));
  assert.equal((await m.ok(["inbox", "--sent"], undefined, right)).match(/msg_\w+/g)?.length, 1);
  assert.match(await m.ok(["send"], "A follow-up after reconnect", right), /on the channel/);
  assert.match(await m.ok(["inbox"], undefined, left), new RegExp("re " + first));
});

test("A-21: on a channel to itself, the same line takes again the end that an earlier client wrote while it sent a join message, and a third session is asked which end to take over", async () => {
  const m = machine("retry-self");
  await m.ok(["setup", "--email", "self@example.test"], undefined, left);
  // The join message that an earlier client sent from the other session to the channel that this agent opened.
  const sent = await m.ok(["send", "--to", "claude"], "Connected to the channel", other);
  const [address, id] = line(sent);
  lostJoin(m, id, { agent: "claude", session: "left" }, { agent: "claude", session: "other", peer: address, message: messageId(sent) });
  const args = ["connect-to-channel", address, id];
  assert.match(await m.ok(args, undefined, other), new RegExp(`^Connected to the channel ${id}, with another session of this agent\\.\\n`));
  const third = claude("third");
  const resumed = await m.run(args, undefined, third);
  assert.equal(resumed.code, 3);
  assert.match(resumed.stdout, /this session holds neither end/);
  assert.match(await m.ok(["status"], undefined, other), new RegExp(id));
  assert.doesNotMatch(await m.ok(["status"], undefined, third), new RegExp(id));
  assert.match(await m.ok([...args, "--end", "joined"], undefined, third), /Moved the end/);
});

test("inbox --wait reports the first contact request that arrives while it is blocked", async () => {
  const a = machine("contact-writer"), b = machine("contact-reader");
  await a.ok(["setup", "--email", "writer@example.test"]);
  await b.ok(["setup", "--email", "reader@example.test"]);
  const pending = b.start(["inbox", "--wait", "2"]);
  await until(() => relay.sockets() === 1, "the wait on the relay's socket");
  await a.ok(["contacts", "add", "reader@example.test"]);
  assert.match((await pending.done).stdout, /1 contact request waiting/);
});

test("the watcher leaves a revoked token alone and keeps delivering for the other agent", async (t) => {
  const m = await programs("revoked");
  const remote = machine("revoker");
  await joinWith(m, remote, { device: "revoker" });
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
    assert.equal(attempts, 2, "one try, and one again without the account's id, as for any 401");
  } finally {
    await watcher.stop();
    await until(() => relay.sockets() === 0, "the watcher's sockets to close");
  }
});
