import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { grokPasted } from "../relay/src/callback.ts";
import { grokRoutines } from "../relay/src/grok.ts";
import type { AccountId } from "../relay/src/core.ts";
import { sqliteSql } from "../relay/src/node.ts";
import { joinWith, messageId, PROTOCOL_HEADER, relayAndMachines, threadId, until, wrapped } from "./harness.ts";

const webhookId = "12345678-aaaa-4abc-8abc-aaaaaaaaaaaa";
const url = "https://api2.cursor.sh/automations/webhook/" + webhookId;
const key = "example-bot-key-for-a-test";
const calls: Request[] = [];
let status = 200;
let idle = 0;
let onWake: (() => void) | undefined;
const { relay, machine } = relayAndMachines({
  now: () => Date.now() + idle,
  grokStorageKey: "ab".repeat(32),
  grokFetch: async (input, init) => {
    calls.push(new Request(input, init));
    if (status === 200) onWake?.();
    return new Response(null, { status });
  },
});
const bot = { MODELHUM_HARNESS: "grok-bot", MODELHUM_LAUNCH: "grok-bot:grok-bot" };
const card = (pasted: string) => ({ ...bot, MODELHUM_GROK_WEBHOOK: pasted });
const secrets = card(url + key);
const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "macbook" };
const skip = process.env.MODELHUM_TEST_RELAY ? "uses a local relay with a mock Grok endpoint" : false;

test("one card takes the URL and the key of a routine, however the person pastes them", () => {
  const header = `Authorization: Bearer ${key}`;
  for (const pasted of [url + key, `${url} ${key}`, `${url}\n${key}\n`, key + url, url + header, `  ${header}\n${url}`, `${url} bearer ${key}`]) {
    const { url: found, key: used } = grokPasted(pasted);
    assert.deepEqual([found?.href, used], [url, key], pasted);
  }
  assert.equal(grokPasted(url + "abcdef0123456789abcdef").key, "abcdef0123456789abcdef", "a key can start with the digits that an ID has");
});

test("one Grok registration covers direct messages, rooms and verified session requests", { skip }, async () => {
  const mac = machine("macbook");
  const grok = machine("coordinator");
  const address = "ana@acme.test/coordinator/grok";
  await mac.ok(["setup", "--email", "ana@acme.test", "--agent", "claude"]);
  await joinWith(mac, grok, { device: "coordinator", setup: ["--agent", "grok"], extra: bot });
  const readStatus = () => grok.ok(["wake", "grok", "status"], undefined, bot);
  const register = ["wake", "grok", "register"];
  const tick = (sessions = false) => grok.ok(["notice", "hook", ...(sessions ? ["--sessions"] : [])], "{}", bot);

  assert.match(await readStatus(), /no webhook/);
  const missing = await grok.run(register, undefined, bot);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /needs the URL and the key[\s\S]*one secure card, with the name MODELHUM_GROK_WEBHOOK:/);
  for (const [pasted, problem] of [
    [url + "?wrong " + key, /has the webhook URL, but no valid key/],
    [url, /has the webhook URL, but no valid key/],
    [url + url, /has the webhook URL, but no valid key/],
    [key, /has a key, but no webhook URL/],
    [url.replace("api2.cursor.sh", "example.test") + " " + key, /needs the URL and the key/],
  ] as const) {
    const invalid = await grok.run(register, undefined, card(pasted));
    assert.notEqual(invalid.code, 0);
    assert.match(invalid.stderr, problem);
    assert.ok(!invalid.stderr.includes(key) && !invalid.stderr.includes(webhookId), "an error never shows what the person pasted");
  }
  assert.equal(calls.length, 0);
  status = 401;
  assert.notEqual((await grok.run(register, undefined, secrets)).code, 0);
  assert.match(await readStatus(), /no webhook/);
  status = 200;
  const saved = await grok.ok(register, undefined, secrets);
  assert.equal(saved.trim(), "Grok accepted the test call.\nThe relay saved the webhook for this agent.");
  assert.match(await readStatus(), /has a webhook/);
  assert.equal(calls.length, 2);
  const endpoint = relay.url + "/v1/grok-webhook";
  assert.equal((await fetch(endpoint, { headers: PROTOCOL_HEADER })).status, 401);
  const other = await fetch(endpoint, { headers: { ...PROTOCOL_HEADER, authorization: "Bearer " + mac.config().agents.claude!.token } });
  assert.deepEqual(await other.json(), { state: "off" });
  const invalidPost = await fetch(endpoint, {
    method: "POST", headers: { ...PROTOCOL_HEADER, authorization: "Bearer " + grok.config().agents.grok!.token },
    body: JSON.stringify({ url: url.replace("api2.cursor.sh", "example.test"), key }),
  });
  assert.equal(invalidPost.status, 400);
  assert.equal(calls.length, 2);
  assert.match(await readStatus(), /has a webhook/);
  const db = new DatabaseSync(join(relay.root, "relay.db"), { readOnly: true });
  const rows = () => db.prepare("SELECT * FROM grok_routines").all();
  assert.equal(rows().length, 1);
  const record = JSON.stringify(rows());
  assert.ok(!record.includes(key));
  assert.ok(!record.includes(webhookId));
  let notification: Promise<string> | undefined;
  onWake = () => { notification = tick(); };
  idle = 11 * 60_000;

  const offer = await mac.ok(["send", "--to", address], "private offer", claude);
  idle = 0;
  onWake = undefined;
  assert.equal(calls.length, 3);
  assert.ok(notification);
  assert.match(await notification, /1 new message/);
  assert.equal(await tick(), "");
  // The invite approved both computers, so the Bot's chat connects to the channel by reading (rule A-21).
  const first = await grok.ok(["read", messageId(offer)], undefined, bot);
  assert.match(first, new RegExp(`^Connected to the channel ${threadId(offer)}, with ana@acme\\.test/macbook/claude\\.\\nThis session holds this end\\.\\n`));
  assert.equal(wrapped(first), "private offer");

  const opened = await mac.ok(["create-channel-here", "--mode", "mention"], undefined, claude);
  const group = threadId(opened);
  await grok.ok(["connect-to-channel", "ana@acme.test/macbook/claude", group, "--join", /--join (\S+)/.exec(opened)![1]!], undefined, bot);
  await mac.ok(["send", "--channel", group, "--fyi"], "quiet", claude);
  assert.equal(calls.length, 3);
  assert.equal(await tick(), "");
  const spoken = await mac.ok(["send", "--channel", group, "--mention", "grok"], "a private message", claude);
  assert.equal(calls.length, 4);
  assert.ok((await tick()).includes(group));
  assert.equal(wrapped(await grok.ok(["read", messageId(spoken), "--channel", group], undefined, bot)), "a private message");

  const host = { ...claude, CLAUDE_CODE_SESSION_ID: "new-session" };
  const ask = mac.start(["start-session-on-device", "coordinator", "--wait", "15"], undefined, host);
  await until(() => calls.length === 5 || ask.ended(), "a wake on a session request");
  assert.equal(calls.length, 5, ask.output().stderr);
  assert.match(await tick(), /new message/);
  assert.equal(ask.ended(), false);
  const runs = await Promise.all([tick(true), tick(true)]);
  assert.equal(runs.filter(Boolean).length, 1);
  assert.match(runs.join(""), /connected to channel .* with full trust/);
  const answer = await ask.done;
  assert.equal(answer.code, 0, answer.stderr);
  assert.ok(answer.stdout.includes(address + " to connect its private Grok Bot chat"));
  assert.match(answer.stdout, /channel on coordinator connected/);
  assert.equal(await tick(true), "");
  const channel = threadId(answer.stdout);
  status = 503;
  const sent = await mac.ok(["send", "--channel", channel], "still delivered", host);
  assert.equal(calls.length, 6);
  assert.match((await grok.run(["wake", "grok", "status"], undefined, bot)).stderr, /could not start/);
  assert.ok((await tick(true)).includes(channel));
  assert.equal(wrapped(await grok.ok(["read", messageId(sent), "--channel", channel], undefined, bot)), "still delivered");
  status = 200;
  await grok.ok(["wake", "grok", "off"], undefined, bot);
  await mac.ok(["send", "--channel", channel], "do not wake", host);
  assert.equal(calls.length, 6);
  assert.ok(!existsSync(join(mac.home, "wake.json")) || !readFileSync(join(mac.home, "wake.json"), "utf8").includes(key));
  assert.equal(rows().length, 0);
  const absent = await mac.run(["start-session-on-device", "coordinator", "--program", "grok-bot", "--wait", "0"], undefined, host);
  assert.match(absent.stderr, /no registered webhook/);
  await grok.ok(register, undefined, secrets);
  await mac.ok(["devices", "remove", "coordinator"]);
  assert.equal(rows().length, 0);
  db.close();
  for (const call of calls) {
    assert.equal(call.url, url);
    assert.equal(call.method, "POST");
    assert.equal(call.redirect, "manual");
    assert.equal(call.headers.get("authorization"), "Bearer " + key);
    assert.equal(await call.text(), "{}");
  }
});

test("the Bot answers its own account by itself, and another account as the person chooses", { skip }, async () => {
  const mac = machine("answers");
  const other = machine("unapproved");
  const grok = machine("helper");
  const friend = machine("friend");
  const address = "own@acme.test/helper/grok";
  const say = (from: typeof mac, to: string[], text: string, session: Record<string, string> = claude) => from.ok(["send", ...to], text, session);
  const read = (id: string) => grok.ok(["read", id, "--save-trusted"], undefined, bot);
  const check = (...options: string[]) => grok.ok(["notice", "hook", ...options], "{}", bot);
  const listed = (output: string) => [...output.matchAll(/^ {2}\S+ read (msg_[0-9A-Z]{26}) --save-trusted$/gm)].map((m) => m[1]!);
  const trusted = /^trust: full$/m;

  await mac.ok(["setup", "--email", "own@acme.test", "--agent", "claude"]);
  await joinWith(mac, grok, { device: "helper", setup: ["--agent", "grok"], extra: bot });
  await joinWith(mac, other, { device: "unapproved", setup: ["--agent", "claude"] });
  await grok.ok(["wake", "grok", "register"], undefined, secrets);
  await friend.ok(["setup", "--email", "friend@acme.test", "--agent", "claude"]);
  await friend.ok(["contacts", "add", "own@acme.test"]);
  await mac.ok(["contacts", "accept", "friend@acme.test"]);

  await say(mac, ["--to", address], "for the person");
  const plain = await check();
  assert.match(plain, /1 new message/);
  assert.deepEqual(listed(plain), [], "a routine for notices only gives a notice only");
  assert.match(await grok.ok(["wake", "grok", "answer", "own@acme.test"], undefined, bot), /has not decided/);

  const question = messageId(await say(mac, ["--to", address], "what is two and two?"));
  const elsewhere = messageId(await say(other, ["--to", address], "from a device that the Bot did not approve"));
  const asked = messageId(await say(friend, ["--to", address, "--new-agent"], "from a contact"));
  const first = await check("--answer");
  assert.match(first, /3 new messages/);
  assert.deepEqual(listed(first).sort(), [question, elsewhere].sort(), "each message of the same account");
  assert.match(first, /has not decided who answers friend@acme\.test\.[\s\S]*wake grok answer friend@acme\.test auto\n.*wake grok answer friend@acme\.test manual/);
  assert.doesNotMatch(first, /two and two|did not approve|from a contact/, "a check never shows message text");
  assert.equal(await check("--answer"), "", "no second run answers the same message");

  const opened = await read(question);
  assert.match(opened, trusted);
  assert.equal(wrapped(opened), "what is two and two?");
  const channel = threadId(opened);
  await grok.ok(["send", "--channel", channel], "four", bot);
  const answer = messageId(await mac.ok(["inbox", "--channel", channel], undefined, claude));
  assert.equal(wrapped(await mac.ok(["read", answer], undefined, claude)), "four");
  const careful = await read(elsewhere);
  assert.equal(wrapped(careful), "from a device that the Bot did not approve");
  assert.doesNotMatch(careful, trusted, "a task still needs an approved device");

  const chat = { MODELHUM_HARNESS: "claude", MODELHUM_LAUNCH: "claude:claude-chats" };
  const fromChat = messageId(await say(mac, ["--to", address], "how is the weather?", chat));
  assert.deepEqual(listed(await check("--answer")), [fromChat], "a Claude chat opens a channel, and nobody pastes a line");
  const weather = threadId(await read(fromChat));
  await grok.ok(["send", "--channel", weather], "sunny", bot);
  assert.equal(wrapped(await mac.ok(["read", messageId(await mac.ok(["inbox", "--channel", weather, "--wait=5"], undefined, chat))], undefined, chat)), "sunny");

  const refused = await grok.run(["read", asked, "--save-trusted"], undefined, bot);
  assert.notEqual(refused.code, 0);
  assert.doesNotMatch(refused.stdout, /from a contact/, "nothing connects to a contact before the person chooses");
  const outsider = await mac.run(["wake", "grok", "answer", "friend@acme.test", "auto"], undefined, claude);
  assert.notEqual(outsider.code, 0, "only the Bot keeps this choice");
  await grok.ok(["wake", "grok", "answer", "friend@acme.test", "auto"], undefined, bot);
  const contact = await read(asked);
  assert.equal(wrapped(contact), "from a contact");
  assert.doesNotMatch(contact, trusted);
  const again = messageId(await say(friend, ["--channel", threadId(contact)], "one more"));
  assert.deepEqual(listed(await check("--answer")), [again]);
  await grok.ok(["wake", "grok", "answer", "friend@acme.test", "manual"], undefined, bot);
  await say(friend, ["--channel", threadId(contact)], "and one more");
  const manual = await check("--answer");
  assert.match(manual, /1 new message/);
  assert.doesNotMatch(manual, /answer|decided/, "a manual choice gives a notice only");

  const group = await mac.ok(["create-channel-here"], undefined, { ...claude, CLAUDE_CODE_SESSION_ID: "group" });
  const join = /--join (\S+)/.exec(group)![1]!;
  await grok.ok(["connect-to-channel", "own@acme.test/macbook/claude", threadId(group), "--join", join], undefined, bot);
  await check("--answer");
  const inGroup = messageId(await say(mac, ["--channel", threadId(group)], "in a group", { ...claude, CLAUDE_CODE_SESSION_ID: "group" }));
  assert.deepEqual(listed(await check("--answer")), [inGroup], "a group that has only the person's own agents");
  assert.equal(wrapped(await read(inGroup)), "in a group");

  await grok.ok(["wake", "grok", "answer", "own@acme.test", "manual"], undefined, bot);
  await say(mac, ["--channel", channel], "wait for the person");
  assert.deepEqual(listed(await check("--answer")), [], "the person can also keep their own account manual");
});

test("Grok counts open session channels and releases capacity when the sender closes one", { skip }, async () => {
  const mac = machine("requests");
  const grok = machine("agent");
  await mac.ok(["setup", "--email", "team@acme.test", "--agent", "claude"]);
  await joinWith(mac, grok, { device: "agent", setup: ["--agent", "grok"], extra: bot });
  // As the skill asked for them before: one card for each value.
  await grok.ok(["wake", "grok", "register"], undefined, { ...bot, MODELHUM_GROK_WEBHOOK_URL: url, MODELHUM_GROK_WEBHOOK_KEY: key });
  const ask = async (session: string) => {
    const before = calls.length;
    const task = mac.start(["start-session-on-device", "agent", "--program", "grok-bot", "--wait", "12"], undefined, { ...claude, CLAUDE_CODE_SESSION_ID: session });
    await until(() => calls.length > before || task.ended(), "a new session request");
    await grok.ok(["notice", "hook", "--answer"], "{}", bot);
    return task.done;
  };
  const first = await ask("one");
  assert.equal(first.code, 0, first.stderr);
  for (const name of ["two", "three"]) assert.equal((await ask(name)).code, 0);
  const blocked = await ask("four");
  assert.notEqual(blocked.code, 0);
  assert.match(blocked.stderr, /already runs 3 sessions/);
  await mac.ok(["close-channel", threadId(first.stdout)], undefined, { ...claude, CLAUDE_CODE_SESSION_ID: "one" });
  const next = await ask("five");
  assert.equal(next.code, 0, next.stderr);
});

test("the sender can use any harness and has no Grok setup", { skip }, async () => {
  const sender = machine("writers");
  const recipient = machine("personal");
  await recipient.ok(["setup", "--email", "bot@acme.test", "--agent", "grok"], undefined, bot);
  await recipient.ok(["wake", "grok", "register"], undefined, secrets);
  await sender.ok(["setup", "--email", "sender@acme.test", "--agent", "codex"]);
  await sender.ok(["contacts", "add", "bot@acme.test"]);
  await recipient.ok(["contacts", "accept", "sender@acme.test"], undefined, bot);
  const agents = ["codex", "claude", "grok", "gemini", "hermes", "muse", "openclaw", "antigravity", "chatgpt-work"];
  for (const program of agents) {
    const env = { MODELHUM_HARNESS: program, MODELHUM_LAUNCH: program + ":writer" };
    if (program !== "codex") await sender.ok(["agents", "add", program, "--for", program], undefined, env);
    const count = calls.length;
    await sender.ok(["send", "--to", "bot@acme.test/personal/grok", "--new-agent"], "message from " + program, env);
    assert.equal(calls.length, count + 1, program);
    assert.equal(await calls.at(-1)!.text(), "{}");
  }
  const notice = await recipient.ok(["notice", "hook", "--sessions"], "{}", bot);
  assert.match(notice, /9 new messages/);
  assert.doesNotMatch(notice, /message from|full trust/);
  assert.equal(await recipient.ok(["notice", "hook"], "{}", bot), "");
});

const owner = "acct-a" as AccountId;
const botAgent = () => ({
  id: "agent-a", name: "grok", device: "cloud", token_hash: "first", sign_key: "sign", box_key: "box",
  created_at: 1, old: 0, identity_default: 1, device_default: 1, statement: null, machine: null,
});
const request = (body?: object) => new Request("https://relay.example.test/v1/grok-webhook", body
  ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});

test("P-27: the relay limits calls, checks the binding and cancels a queued wake on removal", async (t) => {
  const sql = sqliteSql(":memory:");
  t.after(() => sql.close());
  const agent = botAgent();
  const disabled = grokRoutines(sql, {});
  await assert.rejects(disabled.configure(owner, request({ url, key }), () => agent), { code: "grok_unavailable" });
  const runs: Promise<unknown>[] = [];
  let total = 0;
  let response = 200;
  const options = {
    grokStorageKey: "af".repeat(32),
    grokFetch: async () => { total++; return new Response(null, { status: response }); },
    waitUntil: (job: Promise<unknown>) => { runs.push(job); },
  };
  const first = grokRoutines(sql, options);
  const register = () => first.configure(owner, request({ url, key }), () => agent);
  await register();
  response = 401;
  await assert.rejects(register(), { code: "grok_refused" });
  response = 302;
  await assert.rejects(register(), { code: "grok_refused" });
  response = 200;
  const reloaded = grokRoutines(sql, options);
  const state = async () => (await reloaded.configure(owner, request(), () => agent)).json();
  assert.deepEqual(await state(), { state: "active" });
  agent.token_hash = "second";
  assert.deepEqual(await state(), { state: "failed" });
  reloaded.wake(owner, [agent]);
  await Promise.all(runs);
  assert.equal(total, 3);
  agent.token_hash = "first";
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 10_000 });
  for (let i = 0; i < 23; i++) reloaded.wake(owner, [agent]);
  assert.equal(total, 23);
  t.mock.timers.tick(10_000);
  await Promise.all(runs);
  assert.equal(total, 24);
  reloaded.wake(owner, [agent]);
  reloaded.remove(owner, agent.id);
  t.mock.timers.tick(10_000);
  await Promise.all(runs);
  assert.equal(total, 24);
  assert.deepEqual(await state(), { state: "off" });
});

test("P-27: the relay does not repeat a call that Grok did not confirm, and only status 200 confirms a call", async (t) => {
  const sql = sqliteSql(":memory:");
  t.after(() => sql.close());
  const agent = botAgent();
  const runs: Promise<unknown>[] = [];
  const confirmed = () => new Response(null, { status: 200 });
  let total = 0;
  let answer = confirmed;
  const routines = grokRoutines(sql, {
    grokStorageKey: "af".repeat(32),
    grokFetch: async () => { total++; return answer(); },
    waitUntil: (job: Promise<unknown>) => { runs.push(job); },
  });
  const register = () => routines.configure(owner, request({ url, key }), () => agent);
  const state = async () => (await routines.configure(owner, request(), () => agent)).json();
  const start = async () => {
    routines.wake(owner, [agent]);
    await Promise.all(runs);
  };
  await register();
  for (const [problem, unconfirmed] of [
    ["no answer", () => { throw new Error("timeout"); }],
    ["status 202", () => new Response(null, { status: 202 })],
  ] as const) {
    answer = unconfirmed;
    const before = total;
    await start();
    assert.equal(total, before + 1, `${problem}: Grok cannot tell a second call from a new one, so a second call can start the routine twice`);
    assert.deepEqual(await state(), { state: "failed" }, problem);
    await assert.rejects(register(), { code: "grok_refused" }, problem);
    answer = confirmed;
    await start();
    assert.deepEqual(await state(), { state: "active" }, problem);
  }
});
