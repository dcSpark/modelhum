// ChatGPT starts by itself when a message arrives on a channel (rule P-26): it subscribes at the
// relay's MCP endpoint, and the machine that sends a message makes the call.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { isPublicAddress, publicLookup, type Post } from "../client/src/public-post.ts";
import { keyHash, newAgentKeys, newId, openWake, registration } from "../client/src/seal.ts";
import { hasWake, learnWakes, wakeMembers } from "../client/src/wake.ts";
import { callbackKey, callbackUrl } from "../relay/src/callback.ts";
import { DAY, type Sql } from "../relay/src/core.ts";
import { localRelay, sqliteSql } from "../relay/src/node.ts";
import { createWakes } from "../relay/src/wakes.ts";
import { clerk, ISSUER, signedIn, signedToken } from "./fake-clerk.ts";
import { messageId, relayAndMachines, until } from "./harness.ts";

type Fields = Record<string, any>;
const ORIGIN = "https://relay.test";
const CLIENT_ID = "test-chatgpt";
const CALLBACK = "https://events.example.com/mcp/callback_5f0c1d";
const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;

interface Call { url: string; headers: Record<string, string>; body: string }

function checkSignature({ headers, body }: Call, secret = SECRET) {
  const signed = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64");
  assert.equal(headers["webhook-signature"], `v1,${signed}`);
  assert.ok(Math.abs(Number(headers["webhook-timestamp"]) * 1000 - Date.now()) < 60_000);
}

const accessToken = (email: string, now: () => number, changes: Fields = {}) => {
  const seconds = Math.floor(now() / 1000);
  return signedToken({ iss: ISSUER, sub: `user_${email}`, client_id: CLIENT_ID, aud: `${ORIGIN}/mcp`, scope: "modelhum:read", iat: seconds, exp: seconds + 60, ...changes }, { typ: "at+jwt" });
};

const params = (agent: string, channel: string, changes: Fields = {}): Fields => ({
  name: "channel.message", arguments: { agent, channel }, delivery: { mode: "webhook", url: CALLBACK, secret: SECRET }, cursor: null, ...changes,
});

const everything = (sql: Sql) =>
  JSON.stringify(sql.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map(({ name }) => [name, sql.all(`SELECT * FROM ${name}`)]));

function holdsNothingReadable(text: string) {
  for (const part of [CALLBACK, "events.example.com", "callback_5f0c1d", SECRET, SECRET.slice(6)]) assert.ok(!text.includes(part), `the relay holds ${part}`);
}

const { relay, machine } = relayAndMachines({ clerk, publicUrl: ORIGIN, mcpClientId: CLIENT_ID });
const skip = process.env.MODELHUM_TEST_RELAY ? "needs the test's own relay, with sign-in" : false;
const CODE = /enter this code:\n  ([A-Z]{4}-[A-Z]{4})\n/;

test("a message starts ChatGPT by a call from the sender's machine, and the relay holds nothing of the subscription that it can read", { skip }, async () => {
  const email = "ana@acme.test";
  const ask = async (path: string, body: object) => {
    const response = await fetch(relay.url + path, { method: "POST", headers: { authorization: `Bearer ${signedIn(Date.now, email, { name: "Ana" })}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()) as Fields;
  };
  const rpc = async (method: string, given: Fields) => {
    const response = await fetch(`${relay.url}/mcp`, { method: "POST", headers: { authorization: `Bearer ${accessToken(email, Date.now)}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: given }) });
    return (await response.json()) as Fields;
  };
  await ask("/v1/person", {});
  const join1 = async (on: ReturnType<typeof machine>, agent: string, env: Record<string, string>) => {
    const waiting = on.start(["setup", "--agent", agent], undefined, env);
    const code = await until(() => CODE.exec(waiting.output().stdout)?.[1], "the code");
    const seen = await ask("/v1/links/look", { code });
    await ask("/v1/links/answer", { code, approve: true, address: seen.address, agents: [agent] });
    assert.equal((await waiting.done).code, 0);
  };
  const work = { MODELHUM_HARNESS: "chatgpt-work" };
  const cloud = machine("cloud");
  await join1(cloud, "chatgpt", work);
  const mac = machine("mac");
  const log = join(relay.root, "mac-wake.log");
  const claude = { CLAUDECODE: "1", MODELHUM_WAKE_LOG: log };
  await join1(mac, "claude", claude);
  const calls = (): Call[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);

  const opened = await cloud.ok(["create-channel-here"], undefined, work);
  const channel = /thr_[0-9A-Z]{26}/.exec(opened)![0];
  const token = /--join (\S+)/.exec(opened)![1]!;
  const chat = "ana@acme.test/cloud/chatgpt";
  await mac.ok(["connect-to-channel", chat, channel, "--join", token, "--name", "helper"], undefined, claude);

  await cloud.ok(["channel", "mode", channel, "direct", "--max-turns", "6"], undefined, work);

  const off = await cloud.ok(["wake", channel], undefined, work);
  assert.match(off, new RegExp(`^ChatGPT does not start by itself for channel ${channel}\\.\n[\\s\\S]*\n  agent: ${chat}\n  channel: ${channel}\n`));
  const early = messageId(await mac.ok(["send", "--channel", channel], "before", claude));
  assert.deepEqual(calls(), []);

  const { result } = await rpc("events/subscribe", params(chat, channel));
  assert.deepEqual([result.cursor, result.truncated], [null, false]);

  const sql = sqliteSql(join(relay.root, "relay.db"));
  try {
    holdsNothingReadable(everything(sql));

    const on = await cloud.ok(["wake", channel], undefined, work);
    assert.match(on, new RegExp(`^ChatGPT starts when a message arrives on channel ${channel}\\.\n`));
    assert.match(on, new RegExp(`\n1 message arrived before yours, and you did not read it\\.\n.*\n  modelhum(-dev)? read ${early} --channel ${channel}\n`));
    const seqs = () => sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM room_events")[0]?.n;
    const before = seqs();
    const again = await cloud.ok(["wake", channel], undefined, work);
    assert.ok(on.startsWith(again) && !again.includes(early));
    assert.equal(seqs(), before, "a wake that the channel knows sends no other message");

    const sent = await mac.ok(["send", "--channel", channel, "--title", "Private title"], "private text", claude);
    assert.match(sent, /\nThe AI at ana@acme\.test\/cloud\/chatgpt starts now to read it\.\n/);
    const [verification, event, ...more] = calls();
    assert.equal(more.length, 0);
    assert.deepEqual([verification!.url, verification!.headers["x-mcp-subscription-id"]], [CALLBACK, result.id]);
    assert.deepEqual(Object.keys(JSON.parse(verification!.body)), ["type", "challenge"]);
    checkSignature(verification!);
    checkSignature(event!);
    assert.deepEqual([event!.url, event!.headers["x-mcp-subscription-id"]], [CALLBACK, result.id]);
    const body = JSON.parse(event!.body);
    assert.deepEqual({ ...body, eventId: "", timestamp: "" }, { eventId: "", name: "channel.message", timestamp: "", data: { channel }, cursor: null });
    assert.equal(body.eventId, event!.headers["webhook-id"]);
    assert.ok(!event!.body.includes("rivate") && !event!.body.includes(messageId(sent)));

    await mac.ok(["send", "--channel", channel, "--fyi"], "for later", claude);
    assert.equal(calls().length, 2, "an fyi starts nobody");
    const answer = await cloud.ok(["send", "--channel", channel], "an answer", work);
    assert.doesNotMatch(answer, /starts now/);

    const gone = await mac.run(["send", "--channel", channel], "once more", { ...claude, MODELHUM_WAKE_ANSWER: "410" });
    assert.equal(gone.code, 0, "a call that fails does not fail the send");
    assert.match(gone.stdout, /\nThe call that starts the AI at ana@acme\.test\/cloud\/chatgpt failed with status 410\.\nThat AI reads the message when it runs again\. Do not send the message again\.\n/);
    await cloud.ok(["send", "--channel", channel], "the same subscription again", work);
    await mac.ok(["inbox", "--channel", channel], undefined, claude);
    await mac.ok(["send", "--channel", channel], "after it is gone", claude);
    assert.equal(calls().length, 3, "no call goes to an address that is gone");

    await rpc("events/subscribe", params(chat, channel));
    const direct = messageId(await cloud.ok(["send", "--channel", channel], "with the new subscription", work));
    await mac.ok(["read", direct, "--channel", channel], undefined, claude);
    await mac.ok(["send", "--channel", channel], "on again", claude);
    assert.equal(calls().length, 4, "this machine verified the address before");

    assert.match(await mac.ok(["send", "--channel", channel], "the sixth turn", claude), /starts now to read it/);
    assert.match(await mac.ok(["send", "--channel", channel], "the seventh turn", claude), /starts now to read it/, "the default keeps going past the fixed channel limit");
    const beforePause = calls().length;
    assert.equal(beforePause, 6);
    await mac.ok(["wake-limit", "channel"]);
    const paused = await mac.ok(["send", "--channel", channel], "the eighth turn", claude);
    assert.match(paused, /\nThe call that starts the AI at ana@acme\.test\/cloud\/chatgpt was not made, because the limit of automatic turns holds until a person sends a message\.\n/);
    assert.equal(calls().length, beforePause);
    sql.run("CREATE TABLE kept AS SELECT * FROM room_events");
    sql.run("DELETE FROM room_events WHERE kind = 'message'");
    assert.match(await mac.ok(["send", "--channel", channel], "the relay deleted the old messages", claude), /was not made, because the limit of automatic turns holds/);
    sql.run("INSERT OR IGNORE INTO room_events SELECT * FROM kept");
    sql.run("DROP TABLE kept");
    assert.equal(calls().length, beforePause);
    assert.match(await mac.ok(["send", "--channel", channel], "a person writes", { MODELHUM_WAKE_LOG: log }), /starts now to read it/);
    assert.match(await mac.ok(["send", "--channel", channel], "automatic again", claude), /starts now to read it/);
    assert.equal(calls().length, beforePause + 2);

    for (let turn = 2; turn <= 6; turn++) await mac.ok(["send", "--channel", channel], `turn ${turn} of 6`, claude);
    assert.equal(calls().length, beforePause + 7);
    const invited = await cloud.ok(["channel", "invite", channel], undefined, work);
    const late = machine("late");
    const lateLog = join(relay.root, "late-wake.log");
    const newcomer = { CLAUDECODE: "1", MODELHUM_WAKE_LOG: lateLog };
    await join1(late, "claude", newcomer);
    await late.ok(["wake-limit", "channel"]);
    await late.ok(["connect-to-channel", chat, channel, "--join", /--join (\S+)/.exec(invited)![1]!, "--name", "late"], undefined, newcomer);
    await cloud.ok(["send", "--channel", channel, "--fyi"], "this carries the subscription", work);
    await late.ok(["inbox", "--all", "--channel", channel], undefined, newcomer);
    const lateSend = (text: string, env: Record<string, string> = newcomer) => late.ok(["send", "--channel", channel, "--mention", chat], text, env);
    assert.match(await lateSend("from the new member"), /was not made, because the limit of automatic turns holds/, "messages from before it joined can have used the turns");
    assert.equal(existsSync(lateLog), false);
    assert.match(await lateSend("a person writes here", { MODELHUM_WAKE_LOG: lateLog }), /starts now to read it/);
    assert.match(await lateSend("automatic from the new member"), /starts now to read it/);
    sql.run("DELETE FROM room_events WHERE kind = 'message'");
    for (const text of ["nobody can count", "nor after one more message"]) {
      assert.match(await mac.ok(["send", "--channel", channel, "--mention", chat], text, claude), /was not made, because the limit of automatic turns holds/, "deleted messages can have used the turns");
    }

    const send = (text: string) => mac.ok(["send", "--channel", channel, "--mention", chat], text, claude);
    const watch = () => mac.ok(["watch", "--once"], undefined, { MODELHUM_WAKE_LOG: log });
    const beforeRolling = calls().length;
    await mac.ok(["wake-limit", "rolling", "1", "4"]);
    assert.match(await send("first wake"), /starts now to read it/);
    for (const text of ["second request", "more information"]) {
      const deferred = await send(text);
      assert.match(deferred, /queued/);
      assert.doesNotMatch(deferred, /starts now/);
    }
    await watch();
    assert.equal(calls().length, beforeRolling + 1, "no early call");
    const watcher = mac.start(["watch"], undefined, { MODELHUM_WAKE_LOG: log });
    try {
      await until(() => calls().length > beforeRolling + 1, "a queued ChatGPT callback without another send", 12000);
    } finally {
      await watcher.stop();
    }
    assert.equal(calls().length, beforeRolling + 2, "one call for both requests without another send");
    checkSignature(calls().at(-1)!);
    await watch();
    assert.equal(calls().length, beforeRolling + 2, "the watcher does not start ChatGPT twice");
    await mac.ok(["wake-limit", "unlimited"]);
    assert.match(await send("no limit"), /starts now to read it/);
    assert.equal(calls().length, beforeRolling + 3);

    await mac.ok(["wake-limit", "rolling", "1", "5"]);
    assert.match(await send("before cancellation"), /starts now to read it/);
    assert.match(await send("pending during cancellation"), /queued/);
    const beforeCancel = calls().length;
    assert.deepEqual((await rpc("events/unsubscribe", { name: "channel.message", arguments: { channel, agent: chat }, delivery: { mode: "webhook", url: CALLBACK } })).result, {});
    assert.match(await cloud.ok(["wake", channel], undefined, work), /^ChatGPT does not start by itself/);
    await mac.ok(["wake-limit", "unlimited"]);
    await watch();
    await mac.ok(["send", "--channel", channel], "off again", claude);
    assert.equal(calls().length, beforeCancel, "no call after ChatGPT stopped the subscription");
    holdsNothingReadable(everything(sql));
  } finally {
    sql.close();
  }
  assert.match((await mac.run(["wake", channel], undefined, claude)).stderr, /only ChatGPT Work uses modelhum(-dev)? wake/);
});

function setup(t: TestContext) {
  const sql = sqliteSql(":memory:");
  t.after(() => sql.close());
  const now = Date.now;
  const server = localRelay({ sql, clerk, now, publicUrl: ORIGIN, mcpClientId: CLIENT_ID });
  const request = (path: string, body: Fields | undefined, token?: string) =>
    server.handle(new Request(ORIGIN + path, {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      headers: { "content-type": "application/json", "modelhum-protocol": "5", ...(token && { authorization: `Bearer ${token}` }) },
    }));
  const api = async (path: string, body: Fields | undefined, token: string) => {
    const response = await request(path, body, token);
    assert.ok(response.ok, `${path} ${response.status}`);
    return (await response.json()) as Fields;
  };
  async function agent(email: string, device: string) {
    await api("/v1/person", {}, signedIn(now, email));
    const { token, address } = await api("/v1/agents", { device, agent: "chatgpt", machine: `machine-${device}` }, signedIn(now, email));
    const keys = newAgentKeys();
    await api("/v1/agents/keys", registration(keys, address), token);
    return { token, address, keys };
  }
  const rpc = (method: string, given: Fields, token?: string) => request("/mcp", { jsonrpc: "2.0", id: 1, method, params: given }, token);
  const event = async (method: string, given: Fields, email = "ana@acme.test") => (await rpc(`events/${method}`, given, accessToken(email, now))).json() as Promise<Fields>;
  const waiting = async (...of: { token: string }[]) => {
    let count = 0;
    for (const { token } of of) count += (await api("/v1/wakes", undefined, token)).wakes.length;
    return count;
  };
  return { sql, api, agent, rpc, event, waiting, now };
}

const channel = newId("thr");

test("the connection check detects a different Clerk account before a room subscription", async (t) => {
  const { agent, rpc, waiting, now } = setup(t);
  const ana = await agent("ana@acme.test", "work");
  const bob = await agent("bob@other.test", "work");
  const check = async (address: string) => {
    const params = { name: "check_modelhum_connection", arguments: { agent: address } };
    return (await (await rpc("tools/call", params, accessToken("ana@acme.test", now))).json()).result;
  };
  const own = await check(ana.address);
  assert.deepEqual(own, { content: [{ type: "text", text: "Modelhum is connected for this agent's room notices." }] });
  const other = await check(bob.address);
  assert.equal(other.isError, true);
  assert.match(other.content[0].text, /account that approved the agent/);
  assert.deepEqual(other, await check("ana@acme.test/missing/chatgpt"));
  assert.deepEqual(other, await check("nobody@other.test/work/chatgpt"));
  assert.doesNotMatch(JSON.stringify(other), /@/);
  assert.equal(await waiting(ana, bob), 0);
});

test("the MCP endpoint offers one event, and takes a subscription only from the person whose agent it names", async (t) => {
  const { agent, rpc, event, waiting } = setup(t);
  const ana = await agent("ana@acme.test", "work");
  const bob = await agent("bob@other.test", "work");
  const { capabilities } = (await (await rpc("initialize", {})).json()).result;
  assert.deepEqual(capabilities.events, {});
  const { events } = (await (await rpc("events/list", {})).json()).result;
  assert.deepEqual(events.map((e: Fields) => [e.name, e.delivery, e.inputSchema.required, Object.keys(e.payloadSchema.properties)]), [["channel.message", ["webhook"], ["agent", "channel"], ["channel"]]]);

  const unsigned = await rpc("events/subscribe", params(ana.address, channel));
  assert.equal(unsigned.status, 401);
  assert.match(unsigned.headers.get("www-authenticate")!, /scope="modelhum:read"/);
  assert.equal((await rpc("events/subscribe", params(ana.address, channel), accessToken("ana@acme.test", Date.now, { scope: "modelhum:send" }))).status, 403);

  const refused = async (given: Fields) => assert.equal((await event("subscribe", given)).error.code, -32602);
  await refused(params(bob.address, channel));
  await refused(params("ana@acme.test/work/none", channel));
  await refused(params(ana.address, "thr_1"));
  await refused(params(ana.address, channel, { name: "other" }));
  await refused(params(ana.address, channel, { arguments: { agent: ana.address, channel, more: 1 } }));
  await refused(params(ana.address, channel, { delivery: { mode: "push", url: CALLBACK, secret: SECRET } }));
  await refused(params(ana.address, channel, { delivery: { mode: "webhook", url: "https://127.0.0.1/x", secret: SECRET } }));
  await refused(params(ana.address, channel, { delivery: { mode: "webhook", url: CALLBACK, secret: "whsec_c2hvcnQ=" } }));
  assert.equal(await waiting(ana, bob), 0);
});

test("no event goes to an address that does not answer this machine's challenge", async (t) => {
  const before = process.env.MODELHUM_HOME;
  const folder = mkdtempSync(join(tmpdir(), "modelhum-wake-"));
  process.env.MODELHUM_HOME = folder;
  t.after(() => {
    if (before === undefined) delete process.env.MODELHUM_HOME;
    else process.env.MODELHUM_HOME = before;
    rmSync(folder, { recursive: true, force: true });
  });
  const sign = newAgentKeys().sign.public;
  let seq = 0;
  const mine = { keys: newAgentKeys() } as Parameters<typeof learnWakes>[0];
  const carry = (at: number, wake: Fields | null, id = newId("msg")) =>
    learnWakes(mine, channel, [{ seq: at, envelope: { id, fromSign: keyHash(sign) }, payload: { wake } } as Parameters<typeof learnWakes>[2][number]]);
  let given: Fields;
  const learn = (url = CALLBACK, until = Date.now() + DAY + seq) => carry(++seq, (given = { id: `sub_${"a".repeat(43)}`, url, secret: SECRET, until }));
  const attempt = async (answer: (body: Fields) => { status: number; text: string }) => {
    const kinds: string[] = [];
    const post: Post = async (_url, _headers, body) => {
      const given = JSON.parse(body);
      kinds.push(given.type ?? given.name);
      return answer(given);
    };
    const [made] = await wakeMembers(mine, channel, [sign], post);
    return [made?.failure, ...kinds];
  };
  const echo = (body: Fields) => ({ status: 200, text: JSON.stringify({ challenge: body.challenge }) });

  await learn();
  assert.deepEqual(await attempt(() => ({ status: 200, text: JSON.stringify({ challenge: "another" }) })), ["got a wrong answer", "verification"]);
  assert.deepEqual(await attempt(echo), [undefined], "the machine does not call that address again");
  await carry(++seq, given!);
  assert.deepEqual(await attempt(echo), [undefined], "a later message with the same subscription does not turn it on");
  await learn();
  assert.deepEqual(await attempt(() => ({ status: 200, text: "null" })), ["got a wrong answer", "verification"]);
  await learn();
  assert.deepEqual(await attempt((body) => ({ ...echo(body), status: 302 })), ["failed with status 302", "verification"]);
  assert.deepEqual(await attempt(echo), [null, "verification", "channel.message"]);
  assert.deepEqual(await attempt(echo), [null, "channel.message"]);
  await learn("https://events.example.com/mcp/another");
  assert.deepEqual(await attempt(echo), [null, "verification", "channel.message"], "a new address has to answer again");
  let tries = 0;
  assert.deepEqual(await attempt(() => ({ status: tries++ === 0 ? 503 : 200, text: "" })), [null, "channel.message", "channel.message"]);
  await learn();
  const renewed = Date.now() + 2 * DAY;
  const late = await wakeMembers(mine, channel, [sign], async (_url, _headers, body) => {
    if (JSON.parse(body).type) return echo(JSON.parse(body));
    await learn(CALLBACK, renewed);
    return { status: 410, text: "" };
  });
  assert.deepEqual(late, [{ sign, failure: "failed with status 410" }]);
  assert.equal((await attempt(echo))[0], null, "an answer to an older subscription does not end the renewed one");
  await learn("https://10.0.0.1/x");
  assert.deepEqual(await attempt(echo), ["has no valid address"]);
  await learn();
  await carry(seq - 1, null);
  assert.equal(hasWake(mine, channel, sign), true, "an earlier message does not end the subscription");
  await carry(++seq, null, `msg_${"0".repeat(26)}`);
  assert.equal(hasWake(mine, channel, sign), false, "the order in the channel decides, also when the other clock went back");
  await learn(CALLBACK, Date.now() - 1);
  assert.deepEqual(await attempt(echo), [undefined], "an old subscription gets no call");
});

test("only the agent opens its subscription, and the relay stores nothing of it and forgets it when it is collected or after 5 minutes", async (t) => {
  const { sql, agent, api, event, waiting, now } = setup(t);
  const ana = await agent("ana@acme.test", "work");
  const other = await agent("ana@acme.test", "laptop");
  const stored = everything(sql);
  const first = (await event("subscribe", params(ana.address, channel))).result;
  const turned = params(ana.address, channel, { arguments: { channel, agent: ana.address } });
  assert.equal((await event("subscribe", turned)).result.id, first.id, "the order of the arguments does not matter");
  assert.equal(await waiting(ana), 1);
  assert.equal(await waiting(other), 0);

  const [held] = (await api("/v1/wakes", undefined, ana.token)).wakes;
  holdsNothingReadable(JSON.stringify(held));
  assert.equal(openWake(held.sealed, held.id, other.keys.box), null);
  assert.equal(openWake(held.sealed, `${held.id.slice(0, -1)}_`, ana.keys.box), null);
  const opened = openWake(held.sealed, held.id, ana.keys.box)!;
  assert.deepEqual([opened.channel, opened.wake?.id, opened.wake?.url, opened.wake?.secret], [channel, first.id, CALLBACK, SECRET]);

  await api("/v1/wakes/collected", { sealed: [held.sealed] }, other.token);
  assert.equal(await waiting(ana), 1, "another agent does not collect it");
  await event("subscribe", params(ana.address, channel));
  await api("/v1/wakes/collected", { sealed: [held.sealed] }, ana.token);
  assert.equal(await waiting(ana), 1, "a newer one stays");
  const [newer] = (await api("/v1/wakes", undefined, ana.token)).wakes;
  await api("/v1/wakes/collected", { sealed: [newer.sealed] }, ana.token);
  assert.equal(await waiting(ana), 0);

  const days = async (ttlMs: unknown) => Math.round((Date.parse((await event("subscribe", params(ana.address, channel, { ttlMs }))).result.refreshBefore) - now()) / DAY);
  assert.deepEqual([await days(undefined), await days(null), await days(60 * DAY), await days(1000)], [365, 365, 60, 30]);
  assert.deepEqual((await event("unsubscribe", params(ana.address, channel))).result, {});
  assert.deepEqual((await event("unsubscribe", params(ana.address, channel))).result, {}, "to stop twice is no error");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  await event("subscribe", params(other.address, channel));
  t.mock.timers.tick(4 * 60 * 1000);
  await event("subscribe", params(other.address, channel));
  t.mock.timers.tick(4 * 60 * 1000);
  assert.equal(await waiting(other), 1, "a newer one gets its own 5 minutes");
  t.mock.timers.tick(60 * 1000);
  assert.equal(await waiting(other), 0);
  assert.equal(everything(sql), stored);
});

test("the relay holds the 20 newest subscriptions and stops of an agent", async (t) => {
  const { agent, api, event, waiting } = setup(t);
  const ana = await agent("ana@acme.test", "work");
  const other = await agent("ana@acme.test", "laptop");
  await event("subscribe", params(other.address, channel));
  for (let i = 0; i < 21; i++) assert.deepEqual((await event("unsubscribe", params(ana.address, newId("thr")))).result, {});
  assert.deepEqual([await waiting(ana), await waiting(other)], [20, 1]);
  const { id } = (await event("subscribe", params(ana.address, channel))).result;
  const { wakes } = await api("/v1/wakes", undefined, ana.token);
  assert.deepEqual([wakes.length, wakes.at(-1).id], [20, id], "stops do not block a subscription");

  const all = createWakes(Date.now);
  const by = { principal: "ana", agentAt: (address: string) => ({ id: address, address, box: ana.keys.box.public }) };
  for (let i = 0; i <= 1000; i++) await all.subscribe(by, params(`agent ${i}`, channel));
  assert.deepEqual([0, 1, 1000].map((i) => all.waiting(`agent ${i}`).length), [0, 1, 1], "the relay holds 1000 in all");
});

test("a call goes only to a public https address", async () => {
  for (const bad of ["http://events.example.com/x", "https://localhost/x", "https://printer.local/x", "https://10.0.0.1/x", "https://[::1]/x", "https://2130706433/x", "https://0x7f.1/x", "https://a.example.com:8443/x", "https://u:p@a.example.com/x", "https://nas.home.arpa/x", "https://a.internal./x", "x", 5]) {
    assert.equal(callbackUrl(bad), null, String(bad));
  }
  assert.equal(callbackUrl(CALLBACK)?.href, CALLBACK);
  for (const bad of ["", "whsec_", "whsec_c2hvcnQ=", `whsec_${Buffer.alloc(65).toString("base64")}`, SECRET.slice(6)]) assert.equal(callbackKey(bad), null, bad);
  for (const size of [24, 32, 64]) assert.equal(callbackKey(`whsec_${Buffer.alloc(size, 1).toString("base64")}`)?.length, size);

  for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "::ffff:8.8.8.8", "2001:db8::1", "64:ff9b::a00:1"]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ["8.8.8.8", "104.18.32.47", "172.32.0.1", "2606:4700::6810:1"]) assert.equal(isPublicAddress(address), true, address);

  const look = (found: { address: string; family: number }[], all: boolean) =>
    new Promise((resolve) => publicLookup((_host, _options, done) => done(null, found))("a.example.com", { all }, (error, address) => resolve(error ? "refused" : address)));
  const open = { address: "8.8.8.8", family: 4 };
  const closed = { address: "10.0.0.1", family: 4 };
  assert.deepEqual([await look([open], true), await look([open], false), await look([open, closed], true), await look([closed], false), await look([], true)], [[open], "8.8.8.8", "refused", "refused", "refused"]);
});
