import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { messageId, relayAndMachines, sleep, until, wrapped } from "./harness.ts";

const { relay, machine } = relayAndMachines();
type Machine = ReturnType<typeof machine>;

const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
const codex = (session: string) => ({ CODEX_THREAD_ID: session });
const grok = (session: string) => ({ MODELHUM_HARNESS: "grok", CLAUDE_CODE_SESSION_ID: session });
const hookInput = (session: string, event: string) => JSON.stringify({ session_id: session, hook_event_name: event, cwd: "/tmp" });

const CONNECT_LINE = /modelhum connect-to-channel (\S+) (thr_[0-9A-Z]{26})(?: --full-trust)?/;
const JOIN_LINE = /modelhum connect-to-channel (\S+) (thr_[0-9A-Z]{26}) --join ([A-Za-z0-9_-]{43})(?: (--full-trust))?/;
const JOIN_REQ_ID = /rjn_[0-9A-Z]{26}/;

async function setupThreeOwnAgents(name: string): Promise<Machine> {
  const m = machine(name);
  await m.ok(["setup", "--email", `${name}@acme.test`, "--name", name], undefined, claude("setup"));
  await m.ok(["agents", "add"], undefined, codex("setup"));
  await m.ok(["agents", "add", "grok", "--for", "grok"], undefined, { MODELHUM_HARNESS: "grok" });
  return m;
}

function parseConnectLine(output: string): { address: string; channel: string } {
  const match = CONNECT_LINE.exec(output);
  assert.ok(match, `expected connect-to-channel line in:\n${output}`);
  return { address: match[1]!, channel: match[2]! };
}

function parseJoinLine(output: string): { address: string; channel: string; seed: string; fullTrust: boolean } {
  const match = JOIN_LINE.exec(output);
  assert.ok(match, `expected connect-to-channel --join line in:\n${output}`);
  return { address: match[1]!, channel: match[2]!, seed: match[3]!, fullTrust: match[4] === "--full-trust" };
}

test("1:1 --full-trust channel promotes on same id, 3rd own agent joins with auto-mention and full trust, and 2nd agent handles 409 channel_promoted", async () => {
  const m = await setupThreeOwnAgents("promo");
  const a1 = claude("s-claude");
  const a2 = codex("s-codex");
  const a3 = grok("s-grok");

  const created = await m.ok(["create-channel-here", "--pair", "--full-trust"], undefined, a1);
  const { address, channel } = parseConnectLine(created);
  const joined2 = await m.ok(["connect-to-channel", address, channel, "--full-trust"], undefined, a2);
  const joinMsgId = messageId(joined2);
  await m.ok(["read", joinMsgId], undefined, a1);

  const preMsg = messageId(await m.ok(["send"], "Pre-promotion 1:1 hello", a1));
  const readPre = await m.ok(["read", preMsg], undefined, a2);
  assert.equal(wrapped(readPre), "Pre-promotion 1:1 hello");
  assert.match(readPre, /trust: full/);

  const invited = await m.ok(["channel", "invite", channel], undefined, a1);
  assert.match(invited, /Promoted this 1:1 channel to a group channel on the same id\./);
  const { address: invAddr, channel: invChan, seed, fullTrust } = parseJoinLine(invited);
  assert.equal(invChan, channel);
  assert.equal(fullTrust, true, "invite inherits full trust on own-account channel");

  const joined3 = await m.ok(["connect-to-channel", invAddr, channel, "--join", seed, "--full-trust"], undefined, a3);
  assert.match(joined3, /3 members, mode: mention/);
  assert.match(joined3, /This end has full trust\./);
  assert.match(joined3, /Switched the channel mode from direct to mention\./);

  const from2 = await m.ok(["send", "--channel", channel], "@claude @grok Check the SessionStart hook.", a2);
  assert.match(from2, new RegExp(`Sent message msg_[0-9A-Z]{26} to channel ${channel} \\(3 members, mode: mention\\)\\.`));
  const msg2 = messageId(from2);

  const readBy1 = await m.ok(["read", msg2], undefined, a1);
  assert.equal(wrapped(readBy1), "@claude @grok Check the SessionStart hook.");
  assert.match(readBy1, /scan: skipped for full trust\ntrust: full/);
  assert.match(readBy1, /mode: mention/);

  const readBy3 = await m.ok(["read", msg2], undefined, a3);
  assert.equal(wrapped(readBy3), "@claude @grok Check the SessionStart hook.");
  assert.match(readBy3, /trust: full/);

  const st1 = await m.ok(["status"], undefined, a1);
  assert.match(st1, new RegExp(`${channel} \\(full trust\\) \\(3 members, mode: mention\\)`));
  const stJson = JSON.parse(await m.ok(["status", "--json"], undefined, a1)) as {
    rooms?: { id: string; mode: string; membersCount: number; fullTrust: boolean }[];
  };
  assert.equal(stJson.rooms?.length, 1);
  assert.deepEqual(
    { id: stJson.rooms![0]!.id, mode: stJson.rooms![0]!.mode, membersCount: stJson.rooms![0]!.membersCount, fullTrust: stJson.rooms![0]!.fullTrust },
    { id: channel, mode: "mention", membersCount: 3, fullTrust: true },
  );

  const badMode = await m.run(["channel", "mode", channel, "direct"], undefined, a1);
  assert.equal(badMode.code, 3);
  assert.match(badMode.stderr, /direct mode is not allowed with 3 or more members/);
});

test("mention mode wakes only mentioned agents, --fyi wakes nobody, hooks stay quiet on unmentioned, and inbox --all shows unread history", { timeout: 25_000 }, async (t) => {
  const m = await setupThreeOwnAgents("mentions");
  const a1 = claude("m-claude");
  const a2 = codex("m-codex");
  const a3 = grok("m-grok");

  const created = await m.ok(["create-channel-here", "--mode", "mention"], undefined, a1);
  const { address, channel, seed } = parseJoinLine(created);
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, a2);
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, a3);

  const wait2 = m.start(["inbox", "--wait", "15", "--channel", channel], undefined, a2);
  const wait3 = m.start(["inbox", "--wait", "2", "--channel", channel], undefined, a3);
  t.after(async () => {
    await wait2.stop();
    await wait3.stop();
  });
  if (relay.sockets() !== null) await until(() => (relay.sockets() ?? 0) >= 2, "both agents connected on WebSocket");

  const sentMention = await m.ok(["send", "--channel", channel, "--mention", "codex"], "Please review the parser", a1);
  const mentionId = messageId(sentMention);

  const res2 = await wait2.done;
  assert.equal(res2.code, 0, res2.stderr);
  assert.match(res2.stdout, new RegExp(mentionId));

  const res3 = await wait3.done;
  assert.equal(res3.code, 0, res3.stderr);
  assert.match(res3.stdout, /Nothing new after 2 seconds\./);

  const fyiId = messageId(await m.ok(["send", "--channel", channel, "--fyi", "--mention", "all"], "Build finished cleanly", a2));
  const wait1Fyi = await m.ok(["inbox", "--wait", "1", "--channel", channel], undefined, a1);
  assert.match(wait1Fyi, /Nothing new after 1 seconds\./);
  const hookQuiet = await m.ok(["notice", "hook", "--harness", "claude"], hookInput("m-claude", "UserPromptSubmit"));
  assert.equal(hookQuiet, "", "hook must stay silent for --fyi room message");

  const allFor3 = await m.ok(["inbox", "--all", "--channel", channel], undefined, a3);
  assert.match(allFor3, new RegExp(mentionId));
  assert.match(allFor3, new RegExp(fyiId));
  assert.match(allFor3, /\[fyi\]/);

  const wake1Id = messageId(await m.ok(["send", "--channel", channel, "--mention", "claude"], "Need your sign-off", a2));
  await m.ok(["watch", "--once"]);
  const hookWoke = await m.ok(["notice", "hook", "--harness", "claude"], hookInput("m-claude", "UserPromptSubmit"));
  assert.match(hookWoke, new RegExp(`Modelhum notice: 1 new message.*${channel}`));
  assert.equal(wrapped(await m.ok(["read", wake1Id], undefined, a1)), "Need your sign-off");
});

test("a send lists the messages that arrived before it and were not read, because the inbox does not list them again", async () => {
  const m = await setupThreeOwnAgents("missed");
  const a1 = claude("miss-claude");
  const a2 = codex("miss-codex");
  const { address, channel, seed } = parseJoinLine(await m.ok(["create-channel-here"], undefined, a1));
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, a2);

  const first = messageId(await m.ok(["send", "--channel", channel], "first", a1));
  const second = messageId(await m.ok(["send", "--channel", channel], "second", a1));
  const crossed = await m.ok(["send", "--channel", channel], "written before codex read them", a2);
  assert.match(crossed, new RegExp(`\\n2 messages arrived before yours, and you did not read them\\.\\n.*\\n  modelhum read ${first} --channel ${channel}\\n  modelhum read ${second} --channel ${channel}\\n`));
  assert.equal(wrapped(await m.ok(["read", first, "--channel", channel], undefined, a2)), "first");
  assert.doesNotMatch(await m.ok(["send", "--channel", channel], "once more", a2), /arrived before yours/);

  const third = messageId(await m.ok(["send", "--channel", channel, "--fyi"], "a note", a2));
  await m.ok(["read", third, "--channel", channel], undefined, a1);
  assert.doesNotMatch(await m.ok(["send", "--channel", channel], "an answer", a1), /arrived before yours/);
});

test("turn cap stops autonomous wakes at 0 and a human terminal send resets the budget", async () => {
  const m = await setupThreeOwnAgents("turns");
  await m.ok(["wake-limit", "channel"]);
  const a1 = claude("t-claude");
  const a2 = codex("t-codex");

  const created = await m.ok(["create-channel-here", "--mode", "mention", "--max-turns", "2"], undefined, a1);
  const { address, channel, seed } = parseJoinLine(created);
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, a2);

  const m1 = messageId(await m.ok(["send", "--channel", channel, "--mention", "codex"], "Autonomous turn 1", a1));
  const w1 = await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, a2);
  assert.match(w1, new RegExp(m1));
  await m.ok(["read", m1], undefined, a2);

  const m2 = messageId(await m.ok(["send", "--channel", channel, "--mention", "codex"], "Autonomous turn 2", a1));
  const w2 = await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, a2);
  assert.match(w2, new RegExp(m2));
  await m.ok(["read", m2], undefined, a2);

  const m3 = messageId(await m.ok(["send", "--channel", channel, "--mention", "codex"], "Autonomous turn 3 (should pause)", a1));
  const w3 = await m.ok(["inbox", "--wait", "1", "--channel", channel], undefined, a2);
  assert.match(w3, /Nothing new after 1 seconds\./);
  assert.match(w3, /Auto-turns reached 0/);

  const all2 = await m.ok(["inbox", "--all", "--channel", channel], undefined, a2);
  assert.match(all2, new RegExp(m3));
  assert.match(all2, /turn_limit/);

  const humanMsg = messageId(await m.ok(["--as", "claude", "send", "--channel", channel, "--mention", "codex"], "Human step-in: keep going"));
  const wHuman = await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, a2);
  assert.match(wHuman, new RegExp(humanMsg));
  assert.doesNotMatch(wHuman, new RegExp(m3), "paused message before human turn does not wake");
  await m.ok(["read", humanMsg], undefined, a2);

  const m4 = messageId(await m.ok(["send", "--channel", channel, "--mention", "codex"], "Autonomous turn after reset", a1));
  const w4 = await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, a2);
  assert.match(w4, new RegExp(m4));

  await m.ok(["send", "--channel", channel, "--mention", "codex"], "The last turn", a1);
  assert.match(await m.ok(["send", "--channel", channel, "--mention", "claude"], "An answer before the read", a2), /2 messages arrived before yours/);
  await m.ok(["send", "--channel", channel, "--mention", "codex"], "One more than the limit", a1);
  assert.match(await m.ok(["inbox", "--wait", "1", "--channel", channel], undefined, a2), /Nothing new after 1 seconds\.[\s\S]*Auto-turns reached 0/, "the messages that a send skipped used the turns");

  await m.ok(["--as", "claude", "send", "--channel", channel, "--mention", "codex"], "A person again");
  assert.match(await m.ok(["send", "--channel", channel, "--mention", "claude"], "Another answer before the read", a2), /arrived before yours/);
  const m5 = messageId(await m.ok(["send", "--channel", channel, "--mention", "codex"], "Autonomous after the person", a1));
  assert.match(await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, a2), new RegExp(m5), "a person's message that a send skipped resets the turns");
});

test("the default allows a ninth automatic wake without a human message", async () => {
  const m = await setupThreeOwnAgents("nine");
  const sender = claude("nine-sender");
  const reader = codex("nine-reader");
  const opened = await m.ok(["create-channel-here"], undefined, sender);
  assert.match(opened, /20 automatic wakes on this computer, one restored every 10 seconds/);
  const { address, channel, seed } = parseJoinLine(opened);
  await m.ok(["channel", "mode", channel, "direct", "--max-turns", "8"], undefined, sender);
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, reader);
  for (let turn = 1; turn <= 9; turn++) {
    const id = messageId(await m.ok(["send", "--channel", channel], "Update " + turn, sender));
    assert.match(await m.ok(["inbox", "--channel", channel], undefined, reader), new RegExp(id));
    await m.ok(["read", id], undefined, reader);
  }
});

test("a rolling wake limit releases a batch without another send", async () => {
  const m = await setupThreeOwnAgents("rolling");
  const sender = claude("rolling-sender");
  const reader = codex("rolling-reader");
  const { address, channel, seed } = parseJoinLine(await m.ok(["create-channel-here", "--max-turns", "1"], undefined, sender));
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, reader);
  await m.ok(["wake-limit", "rolling", "1", "5"]);
  const send = async (text: string) => messageId(await m.ok(["send", "--channel", channel, "--mention", "codex"], text, sender));
  const inbox = (...args: string[]) => m.ok(["inbox", "--channel", channel, ...args], undefined, reader);

  const first = await send("First request");
  assert.match(await inbox(), new RegExp(first));
  await m.ok(["read", first], undefined, reader);
  const second = await send("Second request");
  const third = await send("More information");
  const quiet = await inbox("--all");
  assert.match(quiet, new RegExp(second + ".*rate_limit"));
  assert.match(quiet, new RegExp(third + ".*rate_limit"));
  assert.doesNotMatch(quiet, /until a person/);
  const resumed = await inbox("--wait", "10");
  assert.match(resumed, new RegExp(second));
  assert.match(resumed, new RegExp(third));
});

test("a Claude waiter wakes for a deferred batch without a new relay event", { timeout: 40_000 }, async (t) => {
  const m = await setupThreeOwnAgents("refill");
  const sender = codex("refill-sender");
  const reader = claude("refill-reader");
  const { address, channel, seed } = parseJoinLine(await m.ok(["create-channel-here"], undefined, sender));
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, reader);
  const refillSeconds = 10;
  await m.ok(["wake-limit", "rolling", "1", String(refillSeconds)]);
  const send = async () => messageId(await m.ok(["send", "--channel", channel], "Check the build", sender));
  const first = await send();
  const earliestRefill = Date.now() + refillSeconds * 1000;
  await m.ok(["inbox"], undefined, reader);
  await m.ok(["read", first], undefined, reader);
  await send();
  await m.ok(["watch", "--once"]);
  const hook = await m.ok(["notice", "hook", "--harness", "claude"], hookInput("refill-reader", "UserPromptSubmit"));
  assert.equal(hook, "");
  const waiter = m.start(["notice", "waiter", "--harness", "claude"], hookInput("refill-reader", "Stop"), {
    MODELHUM_WAITER_POLL_MS: "200", MODELHUM_HEARD_GRACE_MS: "0",
  });
  t.after(async () => { await waiter.stop(); });
  await until(() => waiter.ended(), "Claude to wake after refill", refillSeconds * 1000 + 10_000);
  assert.ok(Date.now() >= earliestRefill, "Claude woke before the interval elapsed");
  const result = await waiter.done;
  assert.equal(result.code, 2);
  assert.match(result.stderr, new RegExp("1 new message.*" + channel));
});

test("unlimited wakes release a paused channel and preserve mention and FYI rules", async (t) => {
  const m = await setupThreeOwnAgents("unlimited");
  await m.ok(["wake-limit", "channel"]);
  const sender = codex("unlimited-sender");
  const reader = claude("unlimited-reader");
  const { address, channel, seed } = parseJoinLine(await m.ok(["create-channel-here", "--max-turns", "0"], undefined, sender));
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, reader);
  const send = async (...args: string[]) => messageId(await m.ok(["send", "--channel", channel, ...args], "Update", sender));
  const other = await send();
  const fyi = await send("--fyi");
  const wanted = await send("--mention", "claude");
  assert.match(await m.ok(["inbox"], undefined, reader), /Auto-turns reached 0/);
  const waiting = m.start(["inbox", "--wait", "10", "--channel", channel], undefined, reader);
  t.after(async () => { await waiting.stop(); });
  if (relay.sockets() !== null) await until(() => (relay.sockets() ?? 0) > 0, "the paused listener");
  await m.ok(["wake-limit", "unlimited"]);
  const resumed = (await waiting.done).stdout;
  assert.match(resumed, new RegExp(wanted));
  assert.doesNotMatch(resumed, new RegExp(other + "|" + fyi));
  await m.ok(["read", wanted], undefined, reader);
  const next = await send("--mention", "claude");
  await m.ok(["watch", "--once"]);
  const notice = await m.ok(["notice", "hook", "--harness", "claude"], hookInput("unlimited-reader", "UserPromptSubmit"));
  assert.match(notice, /Modelhum notice: 1 new message/);
  const inbox = await m.ok(["inbox"], undefined, reader);
  assert.match(inbox, new RegExp(next));
  assert.doesNotMatch(inbox, new RegExp(other + "|" + fyi + "|Auto-turns reached"));
});

test("coordinator mode routes unmentioned messages to coordinator/admin, and pipeline mode routes via --next", async () => {
  const m = await setupThreeOwnAgents("routing");
  const a1 = claude("r-claude");
  const a2 = codex("r-codex");
  const a3 = grok("r-grok");

  const createdCoord = await m.ok(["create-channel-here", "--mode", "coordinator"], undefined, a1);
  const { address: cAddr, channel: cChan, seed: cSeed } = parseJoinLine(createdCoord);
  await m.ok(["connect-to-channel", cAddr, cChan, "--join", cSeed], undefined, a2);
  await m.ok(["connect-to-channel", cAddr, cChan, "--join", cSeed], undefined, a3);

  const workerMsg = messageId(await m.ok(["send", "--channel", cChan], "Worker status update", a2));
  assert.match(await m.ok(["inbox", "--wait", "2", "--channel", cChan], undefined, a1), new RegExp(workerMsg));
  assert.match(await m.ok(["inbox", "--wait", "1", "--channel", cChan], undefined, a3), /Nothing new after 1 seconds\./);
  await m.ok(["read", workerMsg], undefined, a1);

  const assign3 = messageId(await m.ok(["send", "--channel", cChan, "--mention", "grok"], "Take task B", a1));
  assert.match(await m.ok(["inbox", "--wait", "2", "--channel", cChan], undefined, a3), new RegExp(assign3));
  assert.match(await m.ok(["inbox", "--wait", "1", "--channel", cChan], undefined, a2), /Nothing new after 1 seconds\./);

  const createdPipe = await m.ok(["create-channel-here", "--mode", "pipeline"], undefined, a1);
  const { address: pAddr, channel: pChan, seed: pSeed } = parseJoinLine(createdPipe);
  await m.ok(["connect-to-channel", pAddr, pChan, "--join", pSeed], undefined, a2);
  await m.ok(["connect-to-channel", pAddr, pChan, "--join", pSeed], undefined, a3);

  const stage1 = messageId(await m.ok(["send", "--channel", pChan, "--next", "codex"], "Stage 1 output", a1));
  assert.match(await m.ok(["inbox", "--wait", "2", "--channel", pChan], undefined, a2), new RegExp(stage1));
  assert.match(await m.ok(["inbox", "--wait", "1", "--channel", pChan], undefined, a3), /Nothing new after 1 seconds\./);
  const readStage1 = await m.ok(["read", stage1], undefined, a2);
  assert.equal(wrapped(readStage1), "Stage 1 output");
  assert.match(readStage1, /next: /);

  const stage2 = messageId(await m.ok(["send", "--channel", pChan, "--next", "grok"], "Stage 2 output", a2));
  assert.match(await m.ok(["inbox", "--wait", "2", "--channel", pChan], undefined, a3), new RegExp(stage2));
  assert.match(await m.ok(["inbox", "--wait", "1", "--channel", pChan], undefined, a1), /Nothing new after 1 seconds\./);
  assert.equal(wrapped(await m.ok(["read", stage2], undefined, a3)), "Stage 2 output");
});

test("external contact join request, approval with introducedBy and full-trust drop, and decline flow", { timeout: 60_000 }, async (t) => {
  const ana = await setupThreeOwnAgents("ana-ext");
  const guille = machine("guille");
  const mallory = machine("mallory");
  await guille.ok(["setup", "--email", "guille@partner.test", "--name", "Guille"], undefined, claude("g-setup"));
  await mallory.ok(["setup", "--email", "mallory@other.test", "--name", "Mallory"], undefined, claude("m-setup"));

  const ana1 = claude("a1");
  const ana2 = codex("a2");
  const gSess = claude("g1");
  const mSess = claude("m1");

  const created = await ana.ok(["create-channel-here", "--full-trust", "--mode", "mention"], undefined, ana1);
  const { address, channel, seed } = parseJoinLine(created);
  await ana.ok(["connect-to-channel", address, channel, "--join", seed, "--full-trust"], undefined, ana2);

  const badFT = await guille.run(["connect-to-channel", address, channel, "--join", seed, "--full-trust"], undefined, gSess);
  assert.equal(badFT.code, 3);
  assert.match(badFT.stderr, new RegExp(`Only when they agree, run:\\n  modelhum connect-to-channel ${address} ${channel} --join ${seed} --full-trust-with ana-ext@acme\\.test\\n`));

  const mReqOut = await mallory.ok(["connect-to-channel", address, channel, "--join", seed], undefined, mSess);
  const mReqId = JOIN_REQ_ID.exec(mReqOut)?.[0];
  assert.ok(mReqId, mReqOut);
  const joinsBefore = await ana.ok(["channel", "joins", channel], undefined, ana1);
  assert.match(joinsBefore, new RegExp(mReqId));
  assert.match(joinsBefore, /mallory@other\.test/);

  const declined = await ana.ok(["channel", "decline", channel, mReqId], undefined, ana1);
  assert.match(declined, new RegExp(`Declined join request ${mReqId}`));
  assert.match(await ana.ok(["channel", "joins", channel], undefined, ana1), /No join requests are waiting\./);

  const guilleJoining = guille.start(["connect-to-channel", address, channel, "--join", seed, "--wait", "15"], undefined, gSess);
  t.after(async () => {
    await guilleJoining.stop();
  });

  let gReqId: string | null = null;
  for (const deadline = Date.now() + 8000; Date.now() < deadline; await sleep(100)) {
    const out = await ana.ok(["channel", "joins", channel, "--json"], undefined, ana1);
    const parsed = JSON.parse(out) as { joins: { id: string; address: string }[] };
    const match = parsed.joins.find((j) => j.address.startsWith("guille@partner.test"));
    if (match) {
      gReqId = match.id;
      break;
    }
  }
  assert.ok(gReqId, "Guille's join request did not appear");

  const preJson = JSON.parse(await ana.ok(["channels", "--json"])) as {
    channels: { id: string; isGroup?: boolean; pendingJoins?: { id: string; address: string }[] }[];
  };
  const chPre = preJson.channels.find((c) => c.id === channel);
  assert.ok(chPre?.isGroup);
  assert.ok(chPre?.pendingJoins?.some((j) => j.id === gReqId));

  const approved = await ana.ok(["channel", "approve", channel, gReqId], undefined, ana1);
  assert.match(approved, /Approved guille@partner\.test\/guille\/claude/);
  assert.match(approved, /Full trust is now off for this channel because an agent of another person joined\./);

  const gDone = await guilleJoining.done;
  assert.equal(gDone.code, 0, gDone.stderr);
  assert.match(gDone.stdout, /Approved and joined channel/);

  const duplicate = await guille.run(["connect-to-channel", address, channel, "--join", seed], undefined, claude("g2"));
  assert.equal(duplicate.code, 3);
  assert.match(duplicate.stderr, /another session holds this end/);
  assert.match(await guille.ok(["status"], undefined, gSess), new RegExp(channel));

  const fromGuille = messageId(await guille.ok(["send", "--channel", channel, "--mention", "all"], "Hola team from Guille", gSess));
  const readByAna1 = await ana.ok(["read", fromGuille], undefined, ana1);
  assert.equal(wrapped(readByAna1), "Hola team from Guille");
  assert.match(readByAna1, /introduced by ana-ext@acme\.test\/ana-ext\/claude/);
  assert.match(readByAna1, /trust: normal/);
  assert.doesNotMatch(readByAna1, /trust: full/);

  const readByAna2 = await ana.ok(["read", fromGuille], undefined, ana2);
  assert.equal(wrapped(readByAna2), "Hola team from Guille");
  assert.match(readByAna2, /introduced by ana-ext@acme\.test\/ana-ext\/claude/);
  assert.match(readByAna2, /trust: normal/);
  assert.doesNotMatch(readByAna2, /trust: full/);

  assert.doesNotMatch(await ana.ok(["status"], undefined, ana1), /\(full trust\)/);
  assert.doesNotMatch(await ana.ok(["status"], undefined, ana2), /\(full trust\)/);

  const flagged = messageId(await ana.ok(["send", "--channel", channel], "Check the SessionStart hook.", ana1));
  const held = await ana.run(["read", flagged], undefined, ana2);
  assert.equal(held.code, 3);
  assert.match(held.stdout, /agent-config/);

  const guilleAddress = "guille@partner.test/guille/claude";
  const unnamed = await ana.run(["connect-to-channel", guilleAddress, channel, "--full-trust"], undefined, ana1);
  assert.equal(unnamed.code, 3);
  assert.match(unnamed.stderr, /--full-trust-with guille@partner\.test\n/);
  await ana.ok(["connect-to-channel", guilleAddress, channel, "--full-trust-with", "guille@partner.test"], undefined, ana1);
  assert.match(await ana.ok(["read", fromGuille], undefined, ana1), /\ntrust: full\n/);
  assert.match(await ana.ok(["read", fromGuille], undefined, ana2), /\ntrust: normal\n/, "the other session did not ask for it");

  const second = JOIN_REQ_ID.exec(await mallory.ok(["connect-to-channel", address, channel, "--join", seed], undefined, claude("m2")))![0];
  assert.match(await ana.ok(["channel", "approve", channel, second], undefined, ana1), /Full trust is now off for this channel/);
  assert.match(await ana.ok(["read", fromGuille], undefined, ana1), /\ntrust: normal\n/, "a contact who was not named ends it");

  await mallory.ok(["connect-to-channel", address, channel], undefined, claude("m2"));
  const fromMallory = messageId(await mallory.ok(["send", "--channel", channel, "--mention", "all"], "Hello from Mallory", claude("m2")));
  await mallory.ok(["leave-channel", channel], undefined, claude("m2"));
  await ana.ok(["connect-to-channel", guilleAddress, channel, "--full-trust-with", "guille@partner.test"], undefined, ana1);
  assert.match(await ana.ok(["read", fromGuille], undefined, ana1), /\ntrust: full\n/);
  assert.match(await ana.ok(["read", fromMallory], undefined, ana1), /\ntrust: normal\n/, "a contact who left and was not named gets no full trust for an old message");

  await guille.ok(["leave-channel", channel], undefined, gSess);
  const invited = await ana.ok(["channel", "invite", channel], undefined, ana1);
  assert.match(invited, / --full-trust /);
  assert.doesNotMatch(invited, /--full-trust-with/, "a line for another own session names no contact who left");
});

test("leave-channel with admin succession, crash recovery without duplicate membership, close-channel, and channels --json merge", async () => {
  const m = await setupThreeOwnAgents("lifecycle");
  const a1 = claude("l-claude");
  const a2 = codex("l-codex");
  const a3 = grok("l-grok");

  const created = await m.ok(["create-channel-here", "--pair"], undefined, a1);
  const { address, channel } = parseConnectLine(created);
  const j2 = messageId(await m.ok(["connect-to-channel", address, channel], undefined, a2));
  await m.ok(["read", j2], undefined, a1);
  const preMsg = messageId(await m.ok(["send"], "Before promotion", a1));
  await m.ok(["read", preMsg], undefined, a2);

  const inv = await m.ok(["channel", "invite", channel], undefined, a1);
  const { address: invAddr, seed } = parseJoinLine(inv);
  await m.ok(["connect-to-channel", invAddr, channel, "--join", seed], undefined, a3);

  const postMsg = messageId(await m.ok(["send", "--channel", channel, "--mention", "all"], "After promotion", a1));
  await m.ok(["read", postMsg], undefined, a2);

  const listed = JSON.parse(await m.ok(["channels", "--json"])) as {
    conversations: { id: string; messages: number; unread: number }[];
    channels: { id: string; isGroup?: boolean; mode?: string; members?: { address: string; role: string }[]; pendingJoins?: unknown[] }[];
  };
  const convo = listed.conversations.find((c) => c.id === channel);
  assert.ok(convo, "conversation exists");
  assert.equal(convo!.messages, 3, "join + pre-promotion + post-promotion merged into one conversation");
  assert.equal(convo!.unread, 1, "a3 still has postMsg unread");

  const threadDetail = JSON.parse(await m.ok(["channels", channel, "--json"])) as {
    id: string;
    messages: { id: string; body: string; mentions?: string[]; kind?: string; seq?: number }[];
  };
  assert.deepEqual(
    threadDetail.messages.map((msg) => msg.id),
    [j2, preMsg, postMsg],
  );
  assert.equal(threadDetail.messages[2]!.kind, "message");
  assert.deepEqual(threadDetail.messages[2]!.mentions, ["all"]);
  assert.ok(typeof threadDetail.messages[2]!.seq === "number");

  const chInfo = listed.channels.find((c) => c.id === channel);
  assert.equal(chInfo?.isGroup, true);
  assert.equal(chInfo?.mode, "mention");
  assert.equal(chInfo?.members?.length, 3);
  assert.deepEqual(chInfo?.pendingJoins, []);

  const marked = JSON.parse(await m.ok(["channels", "mark-read", channel, "--json"])) as { read: string[] };
  assert.ok(marked.read.includes(postMsg));

  const left = await m.ok(["leave-channel", channel], undefined, a1);
  assert.match(left, /Left channel/);
  assert.match(left, /Remaining members: 2\./);

  const membersAfterLeave = JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, a2)) as {
    members: { address: string; role: string }[];
  };
  assert.equal(membersAfterLeave.members.length, 2);
  assert.ok(membersAfterLeave.members.some((mem) => mem.address.endsWith("/codex") && mem.role === "admin"), "codex became admin by succession");

  const afterLeaveMsg = messageId(await m.ok(["send", "--channel", channel, "--mention", "grok"], "Still working after admin left", a2));
  assert.equal(wrapped(await m.ok(["read", afterLeaveMsg], undefined, a3)), "Still working after admin left");

  const a2Crashed = codex("l-codex-recovered");
  assert.equal((await m.run(["connect-to-channel", address, channel], undefined, a2Crashed)).code, 3);
  const recovered = await m.ok(["connect-to-channel", address, channel, "--end", "default"], undefined, a2Crashed);
  assert.match(recovered, /2 members, mode: mention/);
  const membersAfterRecover = JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, a2Crashed)) as {
    members: { address: string }[];
  };
  assert.equal(membersAfterRecover.members.length, 2, "must not duplicate member on session recovery");

  rmSync(join(m.home, "channels.json"), { force: true });
  await m.ok(["connect-to-channel", address, channel], undefined, a2Crashed);
  await m.ok(["connect-to-channel", address, channel], undefined, a3);
  assert.equal(
    (JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, a2Crashed)) as { members: unknown[] }).members.length,
    2,
  );

  const closed = await m.ok(["close-channel", channel], undefined, a2Crashed);
  assert.match(closed, new RegExp(`Closed the channel ${channel}\\.`));

  const sendClosed = await m.run(["send", "--channel", channel, "--mention", "codex"], "Too late", a3);
  assert.equal(sendClosed.code, 3);
  assert.match(sendClosed.stderr, /closed/);

  const waitClosed = await m.run(["inbox", "--wait", "1", "--channel", channel], undefined, a3);
  assert.equal(waitClosed.code, 3);
  assert.match(waitClosed.stderr, /was closed at/);
});

test("self-channel promotes to distinct seats, 3rd session of same agent joins with distinct seat, and seat-targeted mentions and leave work independently", async () => {
  const m = machine("seats");
  await m.ok(["setup", "--email", "seats@acme.test", "--name", "Seats"], undefined, claude("setup"));
  const s1 = claude("sess-1");
  const s2 = claude("sess-2");
  const s3 = claude("sess-3");

  const created = await m.ok(["create-channel-here", "--pair", "--full-trust"], undefined, s1);
  const { address, channel } = parseConnectLine(created);
  const j2 = messageId(await m.ok(["connect-to-channel", address, channel, "--full-trust"], undefined, s2));
  await m.ok(["read", j2], undefined, s1);

  const inv = await m.ok(["channel", "invite", channel], undefined, s1);
  const { seed } = parseJoinLine(inv);
  const j3 = await m.ok(["connect-to-channel", address, channel, "--join", seed, "--full-trust"], undefined, s3);
  assert.match(j3, /3 members, mode: mention/);

  const mems = JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, s1)) as {
    members: { address: string; role: string; seat?: string }[];
  };
  assert.deepEqual(
    mems.members.map((x) => [x.seat, x.role]),
    [["joined", "member"], ["opened", "admin"], ["s3", "member"]],
  );

  const toS3 = messageId(await m.ok(["send", "--channel", channel, "--mention", "s3"], "Only for seat s3", s1));
  assert.match(await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, s3), new RegExp(toS3));
  assert.match(await m.ok(["inbox", "--wait", "1", "--channel", channel], undefined, s2), /Nothing new after 1 seconds\./);
  assert.equal(wrapped(await m.ok(["read", toS3], undefined, s3)), "Only for seat s3");

  await m.ok(["leave-channel", channel], undefined, s1);
  const afterLeave = JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, s2)) as {
    members: { role: string; seat?: string }[];
  };
  assert.deepEqual(
    afterLeave.members.map((x) => [x.seat, x.role]),
    [["joined", "admin"], ["s3", "member"]],
  );

  const updated = await m.ok(["channel", "mode", channel, "coordinator", "--max-turns", "4"], undefined, s2);
  assert.match(updated, /Mode: coordinator, max auto turns: 4/);
});

test("the same invitation adds two sessions without moving the opener or either participant", async () => {
  const m = await setupThreeOwnAgents("reuse");
  const opener = claude("first");
  for (const [second, third, flags] of [
    [claude("second"), claude("third"), ["--full-trust"]],
    [codex("second"), codex("third"), []],
  ] as const) {
    const created = await m.ok(["create-channel-here", ...flags], undefined, opener);
    const { channel, address, seed, fullTrust } = parseJoinLine(created);
    assert.equal(fullTrust, flags.length > 0);
    const line = ["connect-to-channel", address, channel, "--join", seed, ...flags];
    assert.match(await m.ok(line, undefined, second), /2 members, mode: direct/);
    const first = messageId(await m.ok(["send", "--channel", channel], "First message", opener));
    assert.match(await m.ok(["inbox", "--wait", "1", "--channel", channel], undefined, second), new RegExp(first));
    assert.equal(wrapped(await m.ok(["read", first], undefined, second)), "First message");
    assert.match(await m.ok(line, undefined, third), /3 members, mode: mention/);
    const next = messageId(await m.ok(["send", "--channel", channel, "--mention", "all"], "Together", third));
    if (fullTrust) {
      await m.ok(["watch", "--once"]);
      const hook = await m.ok(["notice", "hook", "--harness", "claude"], hookInput("second", "UserPromptSubmit"));
      assert.match(hook, new RegExp(channel));
    }
    for (const session of [opener, second]) {
      assert.match(await m.ok(["inbox", "--wait", "1", "--channel", channel], undefined, session), new RegExp(next));
      assert.equal(wrapped(await m.ok(["read", next], undefined, session)), "Together");
    }
    assert.equal((await m.run(line, undefined, second)).code, 3);
    for (const session of [opener, second, third]) {
      assert.match(await m.ok(["status"], undefined, session), new RegExp(channel + ".*3 members"));
      await m.ok(["send", "--channel", channel, "--fyi"], "Still connected", session);
    }
  }
});

test("simultaneous pastes of one invitation give each session its own seat", async () => {
  const m = machine("together");
  const opener = claude("first");
  await m.ok(["setup", "--email", "together@acme.test", "--name", "together"], undefined, opener);
  const { channel, address, seed } = parseJoinLine(await m.ok(["create-channel-here"], undefined, opener));
  const line = ["connect-to-channel", address, channel, "--join", seed];
  const sessions = ["second", "third", "fourth", "fifth", "sixth"].map(claude);
  await Promise.all(sessions.map((s) => m.ok(line, undefined, s)));
  for (const session of [opener, ...sessions]) {
    assert.match(await m.ok(["status"], undefined, session), new RegExp(channel + ".*6 members"));
  }
});
