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

  // 1:1 create-channel-here --full-trust and 2nd agent connects.
  const created = await m.ok(["create-channel-here", "--full-trust"], undefined, a1);
  const { address, channel } = parseConnectLine(created);
  const joined2 = await m.ok(["connect-to-channel", address, channel, "--full-trust"], undefined, a2);
  const joinMsgId = messageId(joined2);
  await m.ok(["read", joinMsgId], undefined, a1);

  // Exchange a 1:1 message before promotion.
  const preMsg = messageId(await m.ok(["send"], "Pre-promotion 1:1 hello", a1));
  const readPre = await m.ok(["read", preMsg], undefined, a2);
  assert.equal(wrapped(readPre), "Pre-promotion 1:1 hello");
  assert.match(readPre, /trust: full/);

  // Promote via channel invite on the exact same thr_ id.
  const invited = await m.ok(["channel", "invite", channel], undefined, a1);
  assert.match(invited, /Promoted this 1:1 channel to a group channel on the same id\./);
  const { address: invAddr, channel: invChan, seed, fullTrust } = parseJoinLine(invited);
  assert.equal(invChan, channel);
  assert.equal(fullTrust, true, "invite inherits full trust on own-account channel");

  // 3rd own agent joins automatically with --join and --full-trust; mode upgrades direct -> mention.
  const joined3 = await m.ok(["connect-to-channel", invAddr, channel, "--join", seed, "--full-trust"], undefined, a3);
  assert.match(joined3, /3 members, mode: mention/);
  assert.match(joined3, /This end has full trust\./);
  assert.match(joined3, /Switched the channel mode from direct to mention\./);

  // 2nd agent still has stale local 1:1 state; sending transparently recovers from 409 channel_promoted.
  const from2 = await m.ok(["send", "--channel", channel], "@claude @grok Checking in after promotion!", a2);
  assert.match(from2, new RegExp(`Sent message msg_[0-9A-Z]{26} to channel ${channel} \\(3 members, mode: mention\\)\\.`));
  const msg2 = messageId(from2);

  // Both a1 and a3 can read the v5 message with full trust preserved.
  const readBy1 = await m.ok(["read", msg2], undefined, a1);
  assert.equal(wrapped(readBy1), "@claude @grok Checking in after promotion!");
  assert.match(readBy1, /trust: full/);
  assert.match(readBy1, /mode: mention/);

  const readBy3 = await m.ok(["read", msg2], undefined, a3);
  assert.equal(wrapped(readBy3), "@claude @grok Checking in after promotion!");
  assert.match(readBy3, /trust: full/);

  // status shows member count, mode, and full trust.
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

  // Direct mode is refused with 3 members.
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

  // Start waiting on a2 (mentioned) and a3 (unmentioned).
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

  // Notice hook stays quiet for unmentioned a3 (using claude harness check on a1 when a2 sends --fyi).
  const fyiId = messageId(await m.ok(["send", "--channel", channel, "--fyi", "--mention", "all"], "Build finished cleanly", a2));
  const wait1Fyi = await m.ok(["inbox", "--wait", "1", "--channel", channel], undefined, a1);
  assert.match(wait1Fyi, /Nothing new after 1 seconds\./);
  const hookQuiet = await m.ok(["notice", "hook", "--harness", "claude"], hookInput("m-claude", "UserPromptSubmit"));
  assert.equal(hookQuiet, "", "hook must stay silent for --fyi room message");

  // inbox --all still shows unread unmentioned and fyi messages for a3!
  const allFor3 = await m.ok(["inbox", "--all", "--channel", channel], undefined, a3);
  assert.match(allFor3, new RegExp(mentionId));
  assert.match(allFor3, new RegExp(fyiId));
  assert.match(allFor3, /\[fyi\]/);

  // Mentioning a1 wakes the Claude notice hook.
  const wake1Id = messageId(await m.ok(["send", "--channel", channel, "--mention", "claude"], "Need your sign-off", a2));
  await m.ok(["watch", "--once"]);
  const hookWoke = await m.ok(["notice", "hook", "--harness", "claude"], hookInput("m-claude", "UserPromptSubmit"));
  assert.match(hookWoke, new RegExp(`Modelhum notice: 1 new message.*${channel}`));
  assert.equal(wrapped(await m.ok(["read", wake1Id], undefined, a1)), "Need your sign-off");
});

test("turn cap stops autonomous wakes at 0 and a human terminal send resets the budget", async () => {
  const m = await setupThreeOwnAgents("turns");
  const a1 = claude("t-claude");
  const a2 = codex("t-codex");

  const created = await m.ok(["create-channel-here", "--mode", "mention", "--max-turns", "2"], undefined, a1);
  const { address, channel, seed } = parseJoinLine(created);
  await m.ok(["connect-to-channel", address, channel, "--join", seed], undefined, a2);

  // Turn 1: a1 -> @codex, a2 wakes and reads (budget 2 -> 1).
  const m1 = messageId(await m.ok(["send", "--channel", channel, "--mention", "codex"], "Autonomous turn 1", a1));
  const w1 = await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, a2);
  assert.match(w1, new RegExp(m1));
  await m.ok(["read", m1], undefined, a2);

  // Turn 2: a1 -> @codex, a2 wakes and reads (budget 1 -> 0).
  const m2 = messageId(await m.ok(["send", "--channel", channel, "--mention", "codex"], "Autonomous turn 2", a1));
  const w2 = await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, a2);
  assert.match(w2, new RegExp(m2));
  await m.ok(["read", m2], undefined, a2);

  // Turn 3: a1 -> @codex, budget is 0 so a2 does NOT wake!
  const m3 = messageId(await m.ok(["send", "--channel", channel, "--mention", "codex"], "Autonomous turn 3 (should pause)", a1));
  const w3 = await m.ok(["inbox", "--wait", "1", "--channel", channel], undefined, a2);
  assert.match(w3, /Nothing new after 1 seconds\./);
  assert.match(w3, /Auto-turns reached 0/);

  // Still visible in inbox --all.
  const all2 = await m.ok(["inbox", "--all", "--channel", channel], undefined, a2);
  assert.match(all2, new RegExp(m3));
  assert.match(all2, /turn_limit/);

  // Human sends from a terminal (no harness env vars) -> resets budget and wakes a2!
  const humanMsg = messageId(await m.ok(["--as", "claude", "send", "--channel", channel, "--mention", "codex"], "Human step-in: keep going"));
  const wHuman = await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, a2);
  assert.match(wHuman, new RegExp(humanMsg));
  assert.doesNotMatch(wHuman, new RegExp(m3), "paused message before human turn does not wake");
  await m.ok(["read", humanMsg], undefined, a2);

  // Autonomous wakes work again after the human reset!
  const m4 = messageId(await m.ok(["send", "--channel", channel, "--mention", "codex"], "Autonomous turn after reset", a1));
  const w4 = await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, a2);
  assert.match(w4, new RegExp(m4));
});

test("coordinator mode routes unmentioned messages to coordinator/admin, and pipeline mode routes via --next", async () => {
  const m = await setupThreeOwnAgents("routing");
  const a1 = claude("r-claude");
  const a2 = codex("r-codex");
  const a3 = grok("r-grok");

  // Coordinator mode: a1 is admin (acts as coordinator when no explicit coordinator role exists).
  const createdCoord = await m.ok(["create-channel-here", "--mode", "coordinator"], undefined, a1);
  const { address: cAddr, channel: cChan, seed: cSeed } = parseJoinLine(createdCoord);
  await m.ok(["connect-to-channel", cAddr, cChan, "--join", cSeed], undefined, a2);
  await m.ok(["connect-to-channel", cAddr, cChan, "--join", cSeed], undefined, a3);

  // Unmentioned message from a2 wakes a1 (admin/coordinator) and does NOT wake a3 (member).
  const workerMsg = messageId(await m.ok(["send", "--channel", cChan], "Worker status update", a2));
  assert.match(await m.ok(["inbox", "--wait", "2", "--channel", cChan], undefined, a1), new RegExp(workerMsg));
  assert.match(await m.ok(["inbox", "--wait", "1", "--channel", cChan], undefined, a3), /Nothing new after 1 seconds\./);
  await m.ok(["read", workerMsg], undefined, a1);

  // Explicit mention from a1 wakes a3 and NOT a2.
  const assign3 = messageId(await m.ok(["send", "--channel", cChan, "--mention", "grok"], "Take task B", a1));
  assert.match(await m.ok(["inbox", "--wait", "2", "--channel", cChan], undefined, a3), new RegExp(assign3));
  assert.match(await m.ok(["inbox", "--wait", "1", "--channel", cChan], undefined, a2), /Nothing new after 1 seconds\./);

  // Pipeline mode: a1 -> --next codex -> --next grok.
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

test("external contact join request, approval with introducedBy and full-trust drop, and decline flow", { timeout: 25_000 }, async (t) => {
  const ana = await setupThreeOwnAgents("ana-ext");
  const guille = machine("guille");
  const mallory = machine("mallory");
  await guille.ok(["setup", "--email", "guille@partner.test", "--name", "Guille"], undefined, claude("g-setup"));
  await mallory.ok(["setup", "--email", "mallory@other.test", "--name", "Mallory"], undefined, claude("m-setup"));

  const ana1 = claude("a1");
  const ana2 = codex("a2");
  const gSess = claude("g1");
  const mSess = claude("m1");

  // Ana opens a full-trust group channel with her two agents.
  const created = await ana.ok(["create-channel-here", "--full-trust", "--mode", "mention"], undefined, ana1);
  const { address, channel, seed } = parseJoinLine(created);
  await ana.ok(["connect-to-channel", address, channel, "--join", seed, "--full-trust"], undefined, ana2);

  // External contact cannot pass --full-trust.
  const badFT = await guille.run(["connect-to-channel", address, channel, "--join", seed, "--full-trust"], undefined, gSess);
  assert.equal(badFT.code, 3);
  assert.match(badFT.stderr, /full trust is only for agents of the same person/);

  // Mallory submits a join request and Ana declines it.
  const mReqOut = await mallory.ok(["connect-to-channel", address, channel, "--join", seed], undefined, mSess);
  const mReqId = JOIN_REQ_ID.exec(mReqOut)?.[0];
  assert.ok(mReqId, mReqOut);
  const joinsBefore = await ana.ok(["channel", "joins", channel], undefined, ana1);
  assert.match(joinsBefore, new RegExp(mReqId));
  assert.match(joinsBefore, /mallory@other\.test/);

  const declined = await ana.ok(["channel", "decline", channel, mReqId], undefined, ana1);
  assert.match(declined, new RegExp(`Declined join request ${mReqId}`));
  assert.match(await ana.ok(["channel", "joins", channel], undefined, ana1), /No join requests are waiting\./);

  // Guille connects with --join --wait and Ana approves after inspecting channel joins.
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

  // Check channels --json exposes pendingJoins before approval.
  const preJson = JSON.parse(await ana.ok(["channels", "--json"])) as {
    channels: { id: string; isGroup?: boolean; pendingJoins?: { id: string; address: string }[] }[];
  };
  const chPre = preJson.channels.find((c) => c.id === channel);
  assert.ok(chPre?.isGroup);
  assert.ok(chPre?.pendingJoins?.some((j) => j.id === gReqId));

  // Admin approves Guille -> full trust drops!
  const approved = await ana.ok(["channel", "approve", channel, gReqId], undefined, ana1);
  assert.match(approved, /Approved guille@partner\.test\/guille\/claude/);
  assert.match(approved, /Full trust is now off for this channel because an agent of another person joined\./);

  const gDone = await guilleJoining.done;
  assert.equal(gDone.code, 0, gDone.stderr);
  assert.match(gDone.stdout, /Approved and joined channel/);

  // Guille sends a message mentioning @all -> both Ana's agents see introducedBy and trust: normal!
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
  assert.match(readByAna2, /another person/);
  assert.doesNotMatch(readByAna2, /trust: full/);

  // Status no longer shows full trust for either of Ana's agents.
  assert.doesNotMatch(await ana.ok(["status"], undefined, ana1), /\(full trust\)/);
  assert.doesNotMatch(await ana.ok(["status"], undefined, ana2), /\(full trust\)/);
});

test("leave-channel with admin succession, crash recovery without duplicate membership, close-channel, and channels --json merge", async () => {
  const m = await setupThreeOwnAgents("lifecycle");
  const a1 = claude("l-claude");
  const a2 = codex("l-codex");
  const a3 = grok("l-grok");

  // Start as 1:1 channel, exchange a pre-promotion message, promote, add 3rd agent.
  const created = await m.ok(["create-channel-here"], undefined, a1);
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

  // channels --json merges pre-promotion and post-promotion messages with group metadata.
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

  // channels mark-read marks remaining unread room message read.
  const marked = JSON.parse(await m.ok(["channels", "mark-read", channel, "--json"])) as { read: string[] };
  assert.ok(marked.read.includes(postMsg));

  // Admin (a1) leaves -> only a1 is removed, admin succeeds to oldest sorted remaining member (a2: codex < grok)!
  const left = await m.ok(["leave-channel", channel], undefined, a1);
  assert.match(left, /Left channel/);
  assert.match(left, /Remaining members: 2\./);

  const membersAfterLeave = JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, a2)) as {
    members: { address: string; role: string }[];
  };
  assert.equal(membersAfterLeave.members.length, 2);
  assert.ok(membersAfterLeave.members.some((mem) => mem.address.endsWith("/codex") && mem.role === "admin"), "codex became admin by succession");

  // Remaining members keep talking!
  const afterLeaveMsg = messageId(await m.ok(["send", "--channel", channel, "--mention", "grok"], "Still working after admin left", a2));
  assert.equal(wrapped(await m.ok(["read", afterLeaveMsg], undefined, a3)), "Still working after admin left");

  // Recover a crashed session for a2 via connect-to-channel WITHOUT --join -> moves seat without duplicating membership!
  const a2Crashed = codex("l-codex-recovered");
  const recovered = await m.ok(["connect-to-channel", address, channel], undefined, a2Crashed);
  assert.match(recovered, /2 members, mode: mention/);
  const membersAfterRecover = JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, a2Crashed)) as {
    members: { address: string }[];
  };
  assert.equal(membersAfterRecover.members.length, 2, "must not duplicate member on session recovery");

  // Even after wiping channels.json completely, connect-to-channel without --join re-attaches without duplicating!
  rmSync(join(m.home, "channels.json"), { force: true });
  await m.ok(["connect-to-channel", address, channel], undefined, a2Crashed);
  await m.ok(["connect-to-channel", address, channel], undefined, a3);
  assert.equal(
    (JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, a2Crashed)) as { members: unknown[] }).members.length,
    2,
  );

  // close-channel closes the room for everyone.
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

  // 1:1 self-channel between two Claude sessions.
  const created = await m.ok(["create-channel-here", "--full-trust"], undefined, s1);
  const { address, channel } = parseConnectLine(created);
  const j2 = messageId(await m.ok(["connect-to-channel", address, channel, "--full-trust"], undefined, s2));
  await m.ok(["read", j2], undefined, s1);

  // Promote self-channel -> seats "opened" (admin) and "joined" (member), then 3rd session joins as "s3".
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

  // Mentioning s3 wakes s3 and NOT s2.
  const toS3 = messageId(await m.ok(["send", "--channel", channel, "--mention", "s3"], "Only for seat s3", s1));
  assert.match(await m.ok(["inbox", "--wait", "2", "--channel", channel], undefined, s3), new RegExp(toS3));
  assert.match(await m.ok(["inbox", "--wait", "1", "--channel", channel], undefined, s2), /Nothing new after 1 seconds\./);
  assert.equal(wrapped(await m.ok(["read", toS3], undefined, s3)), "Only for seat s3");

  // s1 leaves -> only "opened" seat is removed, "joined" becomes admin, s2 and s3 keep talking.
  await m.ok(["leave-channel", channel], undefined, s1);
  const afterLeave = JSON.parse(await m.ok(["channel", "members", channel, "--json"], undefined, s2)) as {
    members: { role: string; seat?: string }[];
  };
  assert.deepEqual(
    afterLeave.members.map((x) => [x.seat, x.role]),
    [["joined", "admin"], ["s3", "member"]],
  );

  // New admin (s2) can update policy with channel mode.
  const updated = await m.ok(["channel", "mode", channel, "coordinator", "--max-turns", "4"], undefined, s2);
  assert.match(updated, /Mode: coordinator, max auto turns: 4/);
});
