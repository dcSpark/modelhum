import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { signInviteGrant, type SignedInviteGrant } from "../client/src/rooms.ts";
import type { RoomJoinWire, RoomStateResponse, RoomEventsResponse, RoomRef } from "../client/src/room-client.ts";
import { messageId, relayAndMachines } from "./harness.ts";
import { lyingRelay } from "./lying-relay.ts";

const { relay, machine } = relayAndMachines();
const session = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "here" };

async function room(t: TestContext, name: string) {
  const admin = machine(name);
  const guest = machine(name + "-guest");
  const front = lyingRelay();
  await front.start(relay.url);
  t.after(() => front.stop());
  await admin.ok(["setup", "--email", name + "@acme.test", "--relay", front.url], undefined, session);
  await guest.ok(["setup", "--email", name + "@partner.test", "--relay", front.url], undefined, session);
  const out = await admin.ok(["create-channel-here", "--mode", "mention"], undefined, session);
  const match = /connect-to-channel (\S+) (thr_[0-9A-Z]{26}) --join ([\w-]{43})/.exec(out);
  assert.ok(match);
  const channel = match[2]!;
  const path = "/v1/rooms/" + channel;
  const joinArgs = ["connect-to-channel", match[1]!, channel, "--join", match[3]!];
  const submit = async () => {
    const output = await guest.ok(joinArgs, undefined, session);
    return /rjn_[0-9A-Z]{26}/.exec(output)![0];
  };
  const approve = (id: string) => admin.run(["channel", "approve", channel, id], undefined, session);
  return { admin, guest, front, channel, path, joinArgs, submit, approve };
}

for (const wait of [false, true]) {
  test("the joining agent checks its signed membership after " + (wait ? "polling" : "submission"), async t => {
    const { guest, front, channel, path, joinArgs } = await room(t, wait ? "poll" : "immediate");
    let view: RoomStateResponse | undefined;
    let claimed = false;
    front.lie({
      pre(q) {
        if (!claimed || !view) return;
        if (q.path === path) return view;
        if (q.path.startsWith(path + "/events?")) {
          return { ...view, events: [{ kind: "membership", epoch: 1, seq: 1, at: 1, membership: view.current }] };
        }
      },
      post(q, a) {
        if (q.path.startsWith(path + "?invite=")) view = a as unknown as RoomStateResponse;
        if (!wait && q.path === path + "/joins") {
          claimed = true;
          return { ...a, state: "approved" };
        }
        if (wait && q.path.startsWith(path + "/joins?id=")) {
          claimed = true;
          return { request: { ...a.request as RoomJoinWire, state: "approved" } };
        }
        return a;
      },
    });
    const result = await guest.run(wait ? [...joinArgs, "--wait", "10"] : joinArgs, undefined, session);
    assert.ok(claimed);
    const file = join(guest.home, "channels.json");
    assert.ok(!existsSync(file) || !readFileSync(file, "utf8").includes(channel), "saved a seat that is absent from the signed roster");
    assert.equal(result.code, 3);
    assert.match(result.stderr, /signed membership/);
  });
}

for (const change of ["id", "approved", "expired"] as const) {
  test("the admin checks the signed request and current authorization before approval (" + change + ")", async t => {
    const { admin, front, path, channel, submit, approve } = await room(t, "request" + change);
    const original = await submit();
    const id = change === "id" ? "rjn_" + "3".repeat(26) : original;
    let signed = false;
    front.lie({
      pre(q) {
        if (q.path === path + "/membership" && q.method === "POST") signed = true;
      },
      post(q, a) {
        if (q.path === path + "/joins") {
          return { requests: (a.requests as RoomJoinWire[]).map(r => ({ ...r, id, state: change === "approved" ? "approved" : r.state })) };
        }
        if (q.path === path && change === "expired") {
          const keys = admin.config().agents.claude!.keys;
          return { ...a, invites: (a.invites as SignedInviteGrant[]).map(g =>
            signInviteGrant({ ...g.body, expiresAt: Date.now() - 1000 }, keys)) };
        }
        return a;
      },
    });
    const listed = await admin.ok(["channel", "joins", channel], undefined, session);
    const result = await approve(id);
    assert.equal(signed, false, "the client signed an unauthorized membership");
    assert.equal(result.code, 3);
    assert.doesNotMatch(listed, /rjn_/);
    front.honest();
    assert.equal((await approve(original)).code, 0);
  });
}

test("the channel invitation names its signer", async t => {
  const { guest, front, path, joinArgs } = await room(t, "wrongissuer");
  const other = "wrongissuer@partner.test/wrongissuer-guest/claude";
  let sent = false;
  front.lie({ pre(q) {
    if (q.path === path + "/joins") sent = true;
  } });
  const result = await guest.run([joinArgs[0]!, other, ...joinArgs.slice(2)], undefined, session);
  assert.equal(sent, false);
  assert.equal(result.code, 3);
  assert.match(result.stderr, /invitation.*address/);
});

test("a membership reply cannot set a later epoch than the one the client signed", async t => {
  const { admin, channel, front, path } = await room(t, "later");
  front.lie({ post(q, a) {
    return q.path === path + "/membership" ? { ...a, epoch: 999 } : a;
  } });
  const result = await admin.run(["channel", "mode", channel, "pipeline"], undefined, session);
  assert.equal(result.code, 3);
  assert.match(result.stderr, /membership change/);
  front.honest();
  assert.match(await admin.ok(["channel", "mode", channel, "--max-turns", "3"], undefined, session), /pipeline/);
});

test("a send reply must identify the room message the client signed", async t => {
  const { admin, channel, front, path, approve, submit } = await room(t, "ack");
  assert.equal((await approve(await submit())).code, 0);
  let tampered = false;
  front.lie({ post(q, a) {
    if (q.path !== path + "/messages") return a;
    tampered = true;
    return { ...a, id: "msg_" + "9".repeat(26) };
  } });
  const result = await admin.run(["send", "--channel", channel, "--mention", "all"], "hello", session);
  assert.ok(tampered);
  assert.equal(result.code, 3);
  assert.match(result.stderr, /sent message/);
});

test("channel history excludes requests with an unsigned replacement ID", async t => {
  const { admin, front, path, submit } = await room(t, "historyid");
  const id = await submit();
  const alias = "rjn_" + "6".repeat(26);
  const view = () => admin.ok(["channels", "--json"]);
  assert.match(await view(), new RegExp(id));
  front.lie({ post(q, a) {
    if (q.path !== path) return a;
    return { ...a, pendingJoins: (a.pendingJoins as RoomJoinWire[]).map(r => ({ ...r, id: alias })) };
  } });
  assert.doesNotMatch(await view(), new RegExp(alias));
});

test("a reported key mismatch holds group text in history and suppresses the inbox wake", async t => {
  const { admin, guest, channel, approve, submit, joinArgs } = await room(t, "roomhold");
  assert.equal((await approve(await submit())).code, 0);
  await guest.ok(joinArgs, undefined, session);
  const target = "roomhold@partner.test";
  await admin.ok(["contacts", "add", target]);
  await guest.ok(["contacts", "accept", "roomhold@acme.test"]);
  await admin.ok(["send", "--to", target, "--new-agent"], "establish a pin");
  const address = target + "/roomhold-guest/claude";
  const mismatch = await admin.run(["contacts", "verify", address, "--differ"]);
  assert.match(mismatch.stdout, /Recorded that the key code/);
  const content = "unique group payload";
  const sent = await guest.ok(["send", "--channel", channel, "--mention", "all"], content, session);
  const id = /msg_[A-Z0-9]{26}/.exec(sent)![0];
  const view = () => admin.ok(["channels", "--json"]);
  const held = await view();
  const inbox = await admin.run(["inbox", "--channel", channel], undefined, session);
  assert.ok(held.includes(id));
  assert.ok(!held.includes(content), "history displayed text from a mismatched key");
  assert.doesNotMatch(inbox.stdout, new RegExp(id));
  await admin.ok(["contacts", "verify", address, "--same"]);
  assert.ok((await view()).includes(content));
  assert.match(await admin.ok(["inbox", "--channel", channel], undefined, session), new RegExp(id));
});

async function connected(t: TestContext, name: string) {
  const pair = await room(t, name);
  assert.equal((await pair.approve(await pair.submit())).code, 0);
  await pair.guest.ok(pair.joinArgs, undefined, session);
  const action = ["send", "--channel", pair.channel, "--mention", "all"];
  const id = messageId(await pair.admin.ok(action, "previous activity", session));
  const inbox = ["inbox", "--channel", pair.channel];
  return { ...pair, action, id, inbox };
}

test("a message from an earlier membership stays in history without waking a session", async t => {
  const { admin, guest, channel, id, inbox, action } = await connected(t, "pastview");
  await admin.ok(["channel", "mode", channel, "coordinator"], undefined, session);
  const after = await guest.ok(inbox, undefined, session);
  assert.doesNotMatch(after, new RegExp(id));
  assert.match(await guest.ok([...inbox, "--all"], undefined, session), new RegExp(id));
  assert.match(await guest.ok(["read", id], undefined, session), /previous activity/);
  const next = messageId(await admin.ok(action, "new activity", session));
  assert.match(await guest.ok(inbox, undefined, session), new RegExp(next));
});

test("a message that this agent read cannot wake it at a new sequence number", async t => {
  const { guest, front, path, id, inbox, admin, action } = await connected(t, "movedpost");
  let original: RoomEventsResponse | undefined;
  front.lie({ post(q, a) {
    if (q.path.startsWith(path + "/events?")) original = a as unknown as RoomEventsResponse;
    return a;
  } });
  assert.match(await guest.ok(["read", id], undefined, session), /previous activity/);
  assert.ok(original);
  const event = original.events.find(e => e.kind === "message" && e.id === id)!;
  assert.ok(event);
  let delivered = false;
  front.lie({
    pre(q) {
      if (q.path.startsWith(path + "/events?")) {
        delivered = true;
        return { ...original, events: [{ ...event, seq: event.seq + 1 }], lastSeq: event.seq + 1 };
      }
    },
    post(q, a) {
      if (q.path === "/v1/channels") {
        return { ...a, rooms: (a.rooms as RoomRef[]).map(r => ({ ...r, lastSeq: event.seq + 1, unread: 1 })) };
      }
      return a;
    },
  });
  const changed = await guest.run(inbox, undefined, session);
  assert.ok(delivered);
  assert.doesNotMatch(changed.stdout, new RegExp(id));
  assert.equal(changed.code, 3);
  front.honest();
  const fresh = messageId(await admin.ok(action, "new activity", session));
  assert.match(await guest.ok(inbox, undefined, session), new RegExp(fresh));
});
