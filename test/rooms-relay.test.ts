import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { AddressInfo, Socket } from "node:net";
import { after, test } from "node:test";
import type { WebSocket as UndiciWebSocket } from "undici-types";
import {
  defaultPolicy,
  membershipHash,
  membersHash,
  signInviteGrant,
  signMembership,
  signRoomJoinRequest,
  verifyMembershipChain,
  verifyRoomJoinRequest,
  type InviteGrantBody,
  type MembershipBody,
  type RoomJoinRequestBody,
  type RoomMember,
  type SignedInviteGrant,
  type SignedMembership,
} from "../client/src/rooms.ts";
import {
  atOf,
  newAgentKeys,
  newId,
  newInviteKey,
  openRoomMessage,
  registration,
  keyHash,
  sealMessage,
  sealRoomMessage,
  type AgentKeys,
  type RoomEnvelope,
  type RoomPayload,
  type SealedV5,
} from "../client/src/seal.ts";
import { DAY, FIRST_AGENT, LIMITS, type RoomEventWire, type RoomJoinView, type RoomRef } from "../relay/src/core.ts";
import { serve, sqliteSql } from "../relay/src/node.ts";

const PROTOCOL = { "modelhum-protocol": "5" };
const NodeWebSocket = WebSocket as unknown as typeof UndiciWebSocket;

let clockOffset = 0;
const now = () => Date.now() + clockOffset;
const { server, relay } = serve({ sql: sqliteSql(":memory:"), now });
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;
const served: Socket[] = [];
server.on("upgrade", (_req, socket) => served.push(socket as Socket));

after(async () => {
  for (const socket of served) socket.destroy();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(check: () => T | null | undefined | false, what: string): Promise<T> {
  for (const deadline = Date.now() + 5000; ; await sleep(15)) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
  }
}

async function req(
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...PROTOCOL,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function ok<T = Record<string, unknown>>(method: string, path: string, token: string | null, body?: unknown): Promise<T> {
  const res = await req(method, path, token, body);
  assert.ok(res.status >= 200 && res.status < 300, `${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as T;
}

interface TestAgent {
  email: string;
  token: string;
  address: string;
  keys: AgentKeys;
}

let seqAcc = 0;
async function makeAccount(prefix: string, device = "studio", agent = FIRST_AGENT): Promise<TestAgent> {
  const tag = `${prefix}-${++seqAcc}-${randomBytes(3).toString("hex")}`;
  const email = `${tag}@acme.test`;
  const created = await ok<{ token: string }>("POST", "/v1/accounts", null, { email, device, agent, machine: `${tag}-m1` });
  const address = `${email}/${device}/${agent}`;
  const keys = newAgentKeys();
  await ok("POST", "/v1/agents/keys", created.token, registration(keys, address));
  return { email, token: created.token, address, keys };
}

async function addAgentTo(owner: TestAgent, device: string, agent: string): Promise<TestAgent> {
  const created = await ok<{ token: string }>("POST", "/v1/agents", owner.token, { device, agent, machine: `${owner.email.split("@")[0]}-${device}` });
  const address = `${owner.email}/${device}/${agent}`;
  const keys = newAgentKeys();
  await ok("POST", "/v1/agents/keys", created.token, registration(keys, address));
  return { email: owner.email, token: created.token, address, keys };
}

async function connectContacts(a: TestAgent, b: TestAgent): Promise<void> {
  await ok("POST", "/v1/contacts", a.token, { email: b.email });
  await ok("POST", "/v1/contacts/accept", b.token, { email: a.email });
}

const asMember = (a: TestAgent, role: RoomMember["role"], extra: Pick<RoomMember, "seat" | "introducedBy"> = {}): RoomMember => ({
  address: a.address,
  sign: a.keys.sign.public,
  box: a.keys.box.public,
  role,
  ...extra,
});

function watch(token: string) {
  const socket = new NodeWebSocket(`${base.replace("http", "ws")}/v1/inbox/socket`, {
    headers: { ...PROTOCOL, authorization: `Bearer ${token}` },
  });
  const frames: string[] = [];
  socket.onmessage = (event) => frames.push(String(event.data));
  return {
    socket,
    states: () => frames.filter((f) => f !== "pong").map((f) => JSON.parse(f) as { revision: string; requests: number }),
    async settled() {
      await until(() => socket.readyState === WebSocket.OPEN, "socket open");
      const pongs = frames.filter((f) => f === "pong").length;
      socket.send("ping");
      await until(() => frames.filter((f) => f === "pong").length > pongs, "pong");
    },
  };
}

function buildMessage(sender: TestAgent, room: string, epoch: number, members: readonly RoomMember[], body: string, re: string | null = null): {
  envelope: RoomEnvelope;
  sealed: SealedV5;
  payload: RoomPayload;
} {
  const envelope: RoomEnvelope = {
    id: newId("msg", now()),
    room,
    epoch,
    membersHash: membersHash(members),
    from: sender.address,
    fromSign: keyHash(sender.keys.sign.public),
    re,
    at: atOf(now()),
  };
  const payload: RoomPayload = { client: "0.30.0", kind: "message", title: "Sync", body, mentions: [] };
  const sealed = sealRoomMessage(payload, envelope, sender.keys, members.map((m) => m.box));
  return { envelope, sealed, payload };
}

async function createRoomAndAdd(
  room: string,
  admin: TestAgent,
  extraMembers: readonly RoomMember[],
  policy: MembershipBody["policy"],
  invite?: SignedInviteGrant,
): Promise<MembershipBody> {
  let current: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [asMember(admin, "admin")],
    policy,
    actor: admin.address,
    actorSign: admin.keys.sign.public,
    action: "create",
    at: atOf(now()),
  };
  await ok("POST", "/v1/rooms", admin.token, {
    membership: signMembership(current, admin.keys),
    ...(invite ? { invite } : {}),
  });
  for (const extra of extraMembers) {
    const nextPolicy =
      current.members.length === 2 && current.policy.mode === "direct"
        ? { ...current.policy, mode: "mention" as const }
        : current.policy;
    const next: MembershipBody = {
      kind: "room-membership",
      v: 1,
      room,
      epoch: current.epoch + 1,
      prevHash: membershipHash(current),
      members: [...current.members, extra],
      policy: nextPolicy,
      actor: admin.address,
      actorSign: admin.keys.sign.public,
      action: "join",
      at: atOf(now()),
    };
    await ok("POST", `/v1/rooms/${room}/membership`, admin.token, { membership: signMembership(next, admin.keys) });
    current = next;
  }
  return current;
}

test("a pair join from another account cannot reuse a room ID", async () => {
  const host = await makeAccount("host");
  const guest = await makeAccount("guest");
  await connectContacts(host, guest);
  const thread = newId("thr", now());
  await createRoomAndAdd(thread, host, [], defaultPolicy(1));
  const envelope = {
    id: newId("msg", now()), thread, from: guest.address, to: host.address,
    toBox: keyHash(host.keys.box.public), re: null, at: atOf(now()),
  };
  const sealed = sealMessage({ title: "Join", body: "Pair" }, envelope, guest.keys, host.keys.box.public, "0.30.0");
  const join = () => req("POST", "/v1/messages", guest.token, { envelope, sealed, channel: "join" });
  for (const result of [await join(), await join()]) {
    assert.deepEqual([result.status, result.body.error], [409, "room_invitation_required"]);
  }
});

test("promote 1:1 channel blocks v4 messages with 409 channel_promoted, lists rooms, and wakes WebSocket", async () => {
  const [ana, bob] = [await makeAccount("ana"), await makeAccount("bob")];
  await connectContacts(ana, bob);

  const thread = newId("thr", now());
  const firstEnv = {
    id: newId("msg", now()),
    thread,
    from: ana.address,
    to: bob.address,
    toBox: keyHash(bob.keys.box.public),
    re: null,
    at: atOf(now()),
  };
  const firstSealed = sealMessage({ title: "Hi", body: "1:1 message" }, firstEnv, ana.keys, bob.keys.box.public, "0.30.0");
  await ok("POST", "/v1/messages", ana.token, { envelope: firstEnv, sealed: firstSealed, channel: "join" });
  await ok("POST", `/v1/messages/${firstEnv.id}/read`, bob.token, {});

  const bobSocket = watch(bob.token);
  await bobSocket.settled();
  assert.equal(bobSocket.states()[0]!.revision, "0:", "zero-room revision keeps legacy format");

  const members = [asMember(ana, "admin"), asMember(bob, "member")];
  const e1Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room: thread,
    epoch: 1,
    prevHash: null,
    members,
    policy: defaultPolicy(2),
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "promote",
    at: atOf(now()),
  };
  const e1 = signMembership(e1Body, ana.keys);

  const promoted = await ok<{ room: string; epoch: number; seq: number; membersCount: number; mode: string; closesAt: number | null }>(
    "POST", "/v1/rooms", ana.token, { membership: e1 },
  );
  assert.deepEqual(promoted, { room: thread, epoch: 1, seq: 1, membersCount: 2, mode: "direct", closesAt: null });

  const retry = await req("POST", "/v1/rooms", ana.token, { membership: e1 });
  assert.equal(retry.status, 201);
  const conflict = await req("POST", "/v1/rooms", ana.token, {
    membership: signMembership({ ...e1Body, policy: { ...e1Body.policy, maxAutoTurns: 4 } }, ana.keys),
  });
  assert.deepEqual([conflict.status, conflict.body.error], [409, "room_exists"]);

  await until(() => bobSocket.states().length >= 2, "Bob socket wake on promotion");
  assert.ok(bobSocket.states().at(-1)!.revision.includes(thread));

  for (const [sender, peer] of [[ana, bob], [bob, ana]] as const) {
    const v4Env = {
      id: newId("msg", now()),
      thread,
      from: sender.address,
      to: peer.address,
      toBox: keyHash(peer.keys.box.public),
      re: firstEnv.id,
      at: atOf(now()),
    };
    const v4Sealed = sealMessage({ title: "Stale", body: "still v4" }, v4Env, sender.keys, peer.keys.box.public, "0.30.0");
    const blocked = await req("POST", "/v1/messages", sender.token, { envelope: v4Env, sealed: v4Sealed });
    assert.deepEqual([blocked.status, blocked.body.error], [409, "channel_promoted"]);
  }

  const anaChannels = await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", ana.token);
  const bobChannels = await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", bob.token);
  assert.equal(anaChannels.rooms.length, 1);
  assert.equal(anaChannels.rooms[0]!.unread, 0);
  assert.equal(anaChannels.rooms[0]!.promoted, true);
  assert.equal(bobChannels.rooms.length, 1);
  assert.equal(bobChannels.rooms[0]!.unread, 1);
  assert.equal(bobChannels.rooms[0]!.promoted, true);

  const beforeReadFrames = bobSocket.states().length;
  const readRes = await ok<{ room: string; readSeq: number }>("POST", `/v1/rooms/${thread}/read`, bob.token, { seq: 1 });
  assert.deepEqual(readRes, { room: thread, readSeq: 1 });
  await until(() => bobSocket.states().length > beforeReadFrames, "Bob socket wake on roomRead");
  const bobAfterRead = await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", bob.token);
  assert.equal(bobAfterRead.rooms[0]!.unread, 0);

  bobSocket.socket.close();
});

test("own-account self-join with ephemeral invite key auto-upgrades 2->3 to mention and enforces maxUses", async () => {
  const ana = await makeAccount("ana-self");
  const anaLaptop = await addAgentTo(ana, "laptop", "codex");
  const anaExtra = await addAgentTo(ana, "desk", "gemini");
  const bob = await makeAccount("bob-self");
  const carol = await makeAccount("carol-self");
  const room = newId("thr", now());

  const inv = newInviteKey();
  const grantBody: InviteGrantBody = {
    kind: "room-invite",
    v: 1,
    room,
    invitePub: inv.public,
    by: ana.address,
    bySign: ana.keys.sign.public,
    autoEmail: ana.email,
    role: "member",
    maxUses: 1,
    expiresAt: now() + 60 * 60 * 1000,
    at: atOf(now()),
  };
  const grant = signInviteGrant(grantBody, ana.keys);

  const e2Body = await createRoomAndAdd(room, ana, [asMember(bob, "member")], defaultPolicy(2), grant);

  const denied = await req("GET", `/v1/rooms/${room}`, anaLaptop.token);
  assert.deepEqual([denied.status, denied.body.error], [403, "not_room_member"]);
  const peeked = await ok<{
    epoch: number;
    current: SignedMembership;
    chain: SignedMembership[];
    invites: SignedInviteGrant[];
    pendingJoins: unknown[];
    readSeq: number;
  }>("GET", `/v1/rooms/${room}?invite=${keyHash(inv.public)}`, anaLaptop.token);
  assert.equal(peeked.epoch, 2);
  assert.deepEqual(peeked.pendingJoins, []);
  assert.equal(peeked.readSeq, 0);
  assert.equal(verifyMembershipChain(peeked.chain, peeked.invites).ok, true);
  const withKey = await req("GET", `/v1/rooms/${room}?invite=${encodeURIComponent(inv.public)}`, anaLaptop.token);
  assert.deepEqual([withKey.status, withKey.body.error], [403, "bad_invite"], "the address names the invite key by SHA-256");

  const badDirect: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: [...e2Body.members, asMember(anaLaptop, "member")],
    policy: { mode: "direct", maxAutoTurns: 8, whoCanInvite: "admins" },
    actor: anaLaptop.address,
    actorSign: anaLaptop.keys.sign.public,
    action: "join",
    at: atOf(now()),
    invitePub: inv.public,
  };
  const directRejected = await req("POST", `/v1/rooms/${room}/membership`, anaLaptop.token, {
    membership: signMembership(badDirect, anaLaptop.keys, inv.seed),
  });
  assert.equal(directRejected.status, 400);

  const carolSelfJoin: MembershipBody = {
    ...badDirect,
    members: [...e2Body.members, asMember(carol, "member")],
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
    actor: carol.address,
    actorSign: carol.keys.sign.public,
  };
  const carolDenied = await req("POST", `/v1/rooms/${room}/membership`, carol.token, {
    membership: signMembership(carolSelfJoin, carol.keys, inv.seed),
  });
  assert.deepEqual([carolDenied.status, carolDenied.body.error], [403, "invite_email_mismatch"]);

  const e3Body: MembershipBody = {
    ...badDirect,
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
  };
  const e3 = signMembership(e3Body, anaLaptop.keys, inv.seed);
  const joined = await ok<{ epoch: number; seq: number; membersCount: number; mode: string }>(
    "POST", `/v1/rooms/${room}/membership`, anaLaptop.token, { membership: e3 },
  );
  assert.deepEqual(joined, { room, epoch: 3, seq: 3, membersCount: 3, mode: "mention", closesAt: null });

  const e4Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 4,
    prevHash: membershipHash(e3Body),
    members: [...e3Body.members, asMember(anaExtra, "member")],
    policy: e3Body.policy,
    actor: anaExtra.address,
    actorSign: anaExtra.keys.sign.public,
    action: "join",
    at: atOf(now()),
    invitePub: inv.public,
  };
  const exhausted = await req("POST", `/v1/rooms/${room}/membership`, anaExtra.token, {
    membership: signMembership(e4Body, anaExtra.keys, inv.seed),
  });
  assert.deepEqual([exhausted.status, exhausted.body.error], [403, "invite_exhausted"]);

  const state = await ok<{ chain: SignedMembership[]; invites: SignedInviteGrant[] }>("GET", `/v1/rooms/${room}`, bob.token);
  const verified = verifyMembershipChain(state.chain, state.invites);
  assert.equal(verified.ok, true);
  if (verified.ok) assert.equal(verified.current.policy.mode, "mention");
});

test("external join request wakes admin WebSocket, supports approve, decline, and joiner polling", async () => {
  const [ana, bob, carol, dan] = [
    await makeAccount("ana-ext"),
    await makeAccount("bob-ext"),
    await makeAccount("carol-ext"),
    await makeAccount("dan-ext"),
  ];
  const room = newId("thr", now());

  const e2Body = await createRoomAndAdd(room, ana, [asMember(bob, "member")], defaultPolicy(2));

  const inv = newInviteKey();
  const grant = signInviteGrant(
    {
      kind: "room-invite",
      v: 1,
      room,
      invitePub: inv.public,
      by: ana.address,
      bySign: ana.keys.sign.public,
      autoEmail: "",
      role: "member",
      maxUses: 5,
      expiresAt: now() + 60 * 60 * 1000,
      at: atOf(now()),
    },
    ana.keys,
  );
  const bobInv = await req("POST", `/v1/rooms/${room}/invites`, bob.token, {
    invite: signInviteGrant({ ...grant.body, by: bob.address, bySign: bob.keys.sign.public }, bob.keys),
  });
  assert.equal(bobInv.status, 403);
  await ok("POST", `/v1/rooms/${room}/invites`, ana.token, { invite: grant });

  const anaSocket = watch(ana.token);
  const bobSocket = watch(bob.token);
  await anaSocket.settled();
  await bobSocket.settled();
  const anaBefore = anaSocket.states().length;
  const bobBefore = bobSocket.states().length;

  const carolReqBody: RoomJoinRequestBody = {
    kind: "room-join-request",
    v: 1,
    id: newId("rjn", now()),
    room,
    invitePub: inv.public,
    address: carol.address,
    sign: carol.keys.sign.public,
    box: carol.keys.box.public,
    at: atOf(now()),
  };
  const carolReq = signRoomJoinRequest(carolReqBody, carol.keys, inv.seed);
  const submitted = await ok<{ id: string; room: string; state: string }>("POST", `/v1/rooms/${room}/joins`, carol.token, { request: carolReq });
  assert.deepEqual(submitted, { id: carolReqBody.id, room, state: "waiting" });

  await until(() => anaSocket.states().length > anaBefore, "Ana socket wake on join request");
  await bobSocket.settled();
  assert.equal(bobSocket.states().length, bobBefore);

  const danReqBody: RoomJoinRequestBody = {
    kind: "room-join-request",
    v: 1,
    id: newId("rjn", now()),
    room,
    invitePub: inv.public,
    address: dan.address,
    sign: dan.keys.sign.public,
    box: dan.keys.box.public,
    at: atOf(now()),
  };
  await ok("POST", `/v1/rooms/${room}/joins`, dan.token, { request: signRoomJoinRequest(danReqBody, dan.keys, inv.seed) });

  const listed = await ok<{ requests: RoomJoinView[] }>("GET", `/v1/rooms/${room}/joins`, ana.token);
  assert.equal(listed.requests.length, 2);
  assert.equal(verifyRoomJoinRequest(listed.requests[0]!, grant), true);
  assert.equal((await req("GET", `/v1/rooms/${room}/joins`, bob.token)).status, 403);
  assert.equal((await req("GET", `/v1/rooms/${room}/joins?id=${danReqBody.id}`, carol.token)).status, 403);
  const polledWaiting = await ok<{ request: RoomJoinView }>("GET", `/v1/rooms/${room}/joins?id=${carolReqBody.id}`, carol.token);
  assert.equal(polledWaiting.request.state, "waiting");

  const declined = await ok<{ id: string; state: string }>("POST", `/v1/rooms/${room}/joins/${danReqBody.id}/decline`, ana.token, {});
  assert.deepEqual(declined, { id: danReqBody.id, state: "declined" });
  const danPolled = await ok<{ request: RoomJoinView }>("GET", `/v1/rooms/${room}/joins?id=${danReqBody.id}`, dan.token);
  assert.equal(danPolled.request.state, "declined");

  const e3Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: [...e2Body.members, asMember(carol, "member", { introducedBy: ana.address })],
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "join",
    at: atOf(now()),
  };
  await ok("POST", `/v1/rooms/${room}/membership`, ana.token, {
    membership: signMembership(e3Body, ana.keys),
    joinRequestId: carolReqBody.id,
  });

  const carolPolled = await ok<{ request: RoomJoinView }>("GET", `/v1/rooms/${room}/joins?id=${carolReqBody.id}`, carol.token);
  assert.equal(carolPolled.request.state, "approved");
  const carolRoom = await ok<{ epoch: number; lastSeq: number }>("GET", `/v1/rooms/${room}`, carol.token);
  assert.equal(carolRoom.epoch, 3);

  anaSocket.socket.close();
  bobSocket.socket.close();
});

test("v5 room messages, events pagination, error guards, read receipts, leave, close, and cleanup", async () => {
  const [ana, bob, carol, eve] = [
    await makeAccount("ana-msg"),
    await makeAccount("bob-msg"),
    await makeAccount("carol-msg"),
    await makeAccount("eve-msg"),
  ];
  const room = newId("thr", now());
  const members1 = [asMember(ana, "admin"), asMember(bob, "member"), asMember(carol, "member")];
  const e3Body = await createRoomAndAdd(
    room,
    ana,
    [asMember(bob, "member"), asMember(carol, "member")],
    { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
  );

  const bobSocket = watch(bob.token);
  await bobSocket.settled();
  const bobFramesBefore = bobSocket.states().length;

  const m1 = buildMessage(ana, room, 3, members1, "Hello room!");
  const sent1 = await ok<{ id: string; room: string; seq: number; epoch: number }>(
    "POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: m1.envelope, sealed: m1.sealed },
  );
  assert.equal(sent1.seq, 4);
  assert.equal(sent1.epoch, 3);

  const dupOk = await ok<{ seq: number }>("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: m1.envelope, sealed: m1.sealed });
  assert.equal(dupOk.seq, 4);
  const dupConflict = await req("POST", `/v1/rooms/${room}/messages`, ana.token, {
    envelope: m1.envelope,
    sealed: sealRoomMessage({ ...m1.payload, body: "tampered" }, m1.envelope, ana.keys, members1.map((m) => m.box)),
  });
  assert.deepEqual([dupConflict.status, dupConflict.body.error], [409, "duplicate"]);

  await until(() => bobSocket.states().length > bobFramesBefore, "Bob socket wake on v5 message");

  const mMissing = buildMessage(ana, room, 3, [members1[0]!, members1[1]!], "forgot carol");
  const missingRes = await req("POST", `/v1/rooms/${room}/messages`, ana.token, {
    envelope: { ...mMissing.envelope, membersHash: membersHash(members1) },
    sealed: mMissing.sealed,
  });
  assert.deepEqual([missingRes.status, missingRes.body.error], [400, "missing_member_keys"]);

  const mStale = buildMessage(ana, room, 4, members1, "wrong epoch");
  const staleRes = await req("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: mStale.envelope, sealed: mStale.sealed });
  assert.deepEqual([staleRes.status, staleRes.body.error, staleRes.body.currentEpoch], [409, "stale_epoch", 3]);

  assert.equal((await req("GET", `/v1/rooms/${room}`, eve.token)).status, 403);
  assert.equal((await req("GET", `/v1/rooms/${room}/events`, eve.token)).status, 403);
  assert.equal((await req("POST", `/v1/rooms/${room}/read`, eve.token, { seq: 1 })).status, 403);
  const mEve = buildMessage(eve, room, 3, members1, "intruder");
  assert.equal((await req("POST", `/v1/rooms/${room}/messages`, eve.token, { envelope: mEve.envelope, sealed: mEve.sealed })).status, 403);

  const m2 = buildMessage(bob, room, 3, members1, "Hi Ana!", m1.envelope.id);
  const sent2 = await ok<{ seq: number }>("POST", `/v1/rooms/${room}/messages`, bob.token, { envelope: m2.envelope, sealed: m2.sealed });
  assert.equal(sent2.seq, 5);

  const page1 = await ok<{ events: RoomEventWire[]; lastSeq: number; readSeq: number }>(
    "GET", `/v1/rooms/${room}/events?after=2&limit=2`, carol.token,
  );
  assert.equal(page1.events.length, 2);
  assert.deepEqual(page1.events.map((e) => [e.seq, e.kind]), [[3, "membership"], [4, "message"]]);
  const ev2 = page1.events[1]!;
  assert.equal(ev2.kind, "message");
  if (ev2.kind === "message") {
    assert.deepEqual(openRoomMessage(ev2.sealed, ev2.envelope, ana.keys.sign.public, carol.keys.box), m1.payload);
  }

  const page2 = await ok<{ events: RoomEventWire[] }>("GET", `/v1/rooms/${room}/events?after=4&limit=10`, carol.token);
  assert.equal(page2.events.length, 1);
  assert.equal(page2.events[0]!.seq, 5);

  assert.equal((await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", carol.token)).rooms[0]!.unread, 5);
  await ok("POST", `/v1/rooms/${room}/read`, carol.token, { seq: 5 });
  assert.equal((await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", carol.token)).rooms[0]!.unread, 0);

  const members2 = [asMember(ana, "admin"), asMember(bob, "member")];
  const e4Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 4,
    prevHash: membershipHash(e3Body),
    members: members2,
    policy: e3Body.policy,
    actor: carol.address,
    actorSign: carol.keys.sign.public,
    action: "leave",
    at: atOf(now()),
  };
  const left = await ok<{ epoch: number; seq: number; membersCount: number }>(
    "POST", `/v1/rooms/${room}/membership`, carol.token, { membership: signMembership(e4Body, carol.keys) },
  );
  assert.deepEqual([left.epoch, left.seq, left.membersCount], [4, 6, 2]);

  assert.deepEqual((await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", carol.token)).rooms, []);
  const carolAfterLeave = buildMessage(carol, room, 4, members2, "ghost");
  assert.equal((await req("POST", `/v1/rooms/${room}/messages`, carol.token, { envelope: carolAfterLeave.envelope, sealed: carolAfterLeave.sealed })).status, 403);

  const staleAfterLeave = buildMessage(ana, room, 3, members1, "old epoch");
  const staleRes2 = await req("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: staleAfterLeave.envelope, sealed: staleAfterLeave.sealed });
  assert.deepEqual([staleRes2.status, staleRes2.body.error, staleRes2.body.currentEpoch], [409, "stale_epoch", 4]);

  const m3 = buildMessage(ana, room, 4, members2, "After Carol left");
  const sent3 = await ok<{ seq: number }>("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: m3.envelope, sealed: m3.sealed });
  assert.equal(sent3.seq, 7);

  const carolEvents = await ok<{ lastSeq: number; events: RoomEventWire[] }>("GET", `/v1/rooms/${room}/events?after=0&limit=50`, carol.token);
  assert.equal(carolEvents.lastSeq, 6);
  assert.deepEqual(carolEvents.events.map((e) => e.seq), [1, 2, 3, 4, 5, 6]);

  const closesAt = now();
  const e5Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 5,
    prevHash: membershipHash(e4Body),
    members: members2,
    policy: e4Body.policy,
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "close",
    at: atOf(now()),
    closesAt,
  };
  const closed = await ok<{ epoch: number; closesAt: number }>(
    "POST", `/v1/rooms/${room}/membership`, ana.token, { membership: signMembership(e5Body, ana.keys) },
  );
  assert.deepEqual([closed.epoch, closed.closesAt], [5, closesAt]);

  const mClosed = buildMessage(bob, room, 5, members2, "too late");
  const closedRes = await req("POST", `/v1/rooms/${room}/messages`, bob.token, { envelope: mClosed.envelope, sealed: mClosed.sealed });
  assert.deepEqual([closedRes.status, closedRes.body.error], [409, "channel_closed"]);

  clockOffset += (LIMITS.keepDays + 1) * DAY;
  try {
    await relay.cleanup();
    const afterCleanup = await ok<{ events: RoomEventWire[] }>("GET", `/v1/rooms/${room}/events?after=0&limit=50`, ana.token);
    assert.deepEqual(afterCleanup.events.map((e) => e.kind), ["membership", "membership", "membership", "membership", "membership"]);
    const synced = await ok<{ chain: SignedMembership[]; invites: SignedInviteGrant[] }>("GET", `/v1/rooms/${room}`, ana.token);
    assert.equal(verifyMembershipChain(synced.chain, synced.invites).ok, true);
  } finally {
    clockOffset = 0;
    bobSocket.socket.close();
  }
});

test("max-size 20-member v5 message passes Node HTTP server room request limit", async () => {
  const ana = await makeAccount("ana-big");
  const extra = Array.from({ length: LIMITS.roomMembers - 1 }, (_, i) => {
    const k = newAgentKeys();
    return { address: `m${i}@acme.test/dev/agent`, sign: k.sign.public, box: k.box.public, role: "member" as const };
  });
  const members = [asMember(ana, "admin"), ...extra];
  const room = newId("thr", now());
  const finalBody = await createRoomAndAdd(room, ana, extra, { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" });

  const envelope: RoomEnvelope = {
    id: newId("msg", now()),
    room,
    epoch: finalBody.epoch,
    membersHash: membersHash(members),
    from: ana.address,
    fromSign: keyHash(ana.keys.sign.public),
    re: null,
    at: atOf(now()),
  };
  const payload: RoomPayload = {
    client: "0.30.0",
    kind: "message",
    title: "Big room payload",
    body: "a".repeat(256 * 1024),
    mentions: [],
  };
  const sealed = sealRoomMessage(payload, envelope, ana.keys, members.map((m) => m.box));
  const res = await ok<{ seq: number }>("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope, sealed });
  assert.equal(res.seq, finalBody.epoch + 1);
});

test("a group send shares its daily count with direct sends by every agent of the account", async () => {
  const [ana, bob] = [await makeAccount("ana-many"), await makeAccount("bob-many")];
  const room = newId("thr", now());
  const members = [asMember(ana, "admin"), asMember(bob, "member")];
  const { epoch } = await createRoomAndAdd(room, ana, [asMember(bob, "member")], { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" });
  const other = await addAgentTo(ana, "other", "second");
  const path = `/v1/rooms/${room}/messages`;
  const post = (body: string) => {
    const { envelope, sealed } = buildMessage(ana, room, epoch, members, body);
    return { envelope, sealed };
  };
  const first = post("first");
  await ok("POST", path, ana.token, first);
  const direct = () => {
    const envelope = { from: other.address, to: ana.address, toBox: keyHash(ana.keys.box.public), thread: newId("thr"), id: newId("msg"), re: null, at: atOf(now()) };
    return req("POST", "/v1/messages", other.token, { envelope, sealed: sealMessage({ title: "", body: "direct" }, envelope, other.keys, ana.keys.box.public, "dev") });
  };
  assert.equal((await direct()).status, 201);
  for (let i = 2; i < 99; i++) await ok("POST", path, ana.token, post(`m${i}`));
  const results = await Promise.all([direct(), req("POST", path, ana.token, post("race"))]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 429]);
  await ok("POST", path, ana.token, first);
  assert.equal((await req("POST", path, ana.token, post("over"))).status, 429);
  assert.equal((await direct()).status, 429);
  clockOffset += DAY;
  await ok("POST", path, ana.token, post("next day"));
});

test("a room has no cap on active invites", async () => {
  const [ana, bob] = [await makeAccount("ana-invites"), await makeAccount("bob-invites")];
  const room = newId("thr", now());
  await createRoomAndAdd(room, ana, [asMember(bob, "member")], { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" });
  for (let i = 0; i < 25; i++) {
    const grant = signInviteGrant(
      {
        kind: "room-invite",
        v: 1,
        room,
        invitePub: newInviteKey().public,
        by: ana.address,
        bySign: ana.keys.sign.public,
        autoEmail: "",
        role: "member",
        maxUses: 1,
        expiresAt: now() + 60 * 60 * 1000,
        at: atOf(now()),
      },
      ana.keys,
    );
    const added = await req("POST", `/v1/rooms/${room}/invites`, ana.token, { invite: grant });
    assert.equal(added.status, 201, `invite ${i}: ${JSON.stringify(added.body)}`);
  }
  const state = await ok<{ invites: SignedInviteGrant[] }>("GET", `/v1/rooms/${room}`, ana.token);
  assert.equal(state.invites.length, 25);
});

test("long-poll wakes on room message, policy/remove/succession work, and cleanup preserves used invites", async () => {
  const [ana, bob, carol] = [
    await makeAccount("ana-pol"),
    await makeAccount("bob-pol"),
    await makeAccount("carol-pol"),
  ];
  const anaLaptop = await addAgentTo(ana, "laptop", "codex");
  const room = newId("thr", now());

  assert.equal((await req("GET", `/v1/rooms/${room}`, null)).status, 401);
  assert.equal((await req("GET", `/v1/rooms/${room}`, ana.token)).status, 404);
  assert.equal((await req("GET", "/v1/rooms/not_a_room_id", ana.token)).status, 404);

  const usedInv = newInviteKey();
  const usedGrant = signInviteGrant(
    {
      kind: "room-invite",
      v: 1,
      room,
      invitePub: usedInv.public,
      by: ana.address,
      bySign: ana.keys.sign.public,
      autoEmail: ana.email,
      role: "member",
      maxUses: 1,
      expiresAt: now() + 60_000,
      at: atOf(now()),
    },
    ana.keys,
  );
  const unusedInv = newInviteKey();
  const unusedGrant = signInviteGrant(
    {
      kind: "room-invite",
      v: 1,
      room,
      invitePub: unusedInv.public,
      by: ana.address,
      bySign: ana.keys.sign.public,
      autoEmail: "",
      role: "member",
      maxUses: 1,
      expiresAt: now() + 60_000,
      at: atOf(now()),
    },
    ana.keys,
  );

  const e2Body = await createRoomAndAdd(room, ana, [asMember(bob, "member")], defaultPolicy(2), usedGrant);
  await ok("POST", `/v1/rooms/${room}/invites`, ana.token, { invite: unusedGrant });

  const e3Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: [...e2Body.members, asMember(anaLaptop, "member")],
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
    actor: anaLaptop.address,
    actorSign: anaLaptop.keys.sign.public,
    action: "join",
    at: atOf(now()),
    invitePub: usedInv.public,
  };
  await ok("POST", `/v1/rooms/${room}/membership`, anaLaptop.token, { membership: signMembership(e3Body, anaLaptop.keys, usedInv.seed) });

  const e4Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 4,
    prevHash: membershipHash(e3Body),
    members: e3Body.members,
    policy: { mode: "mention", maxAutoTurns: 6, whoCanInvite: "any_member" },
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "policy",
    at: atOf(now()),
  };
  await ok("POST", `/v1/rooms/${room}/membership`, ana.token, { membership: signMembership(e4Body, ana.keys) });

  const bobGoodInv = newInviteKey();
  const bobInvBody: InviteGrantBody = {
    kind: "room-invite",
    v: 1,
    room,
    invitePub: bobGoodInv.public,
    by: bob.address,
    bySign: bob.keys.sign.public,
    autoEmail: "",
    role: "member",
    maxUses: 1,
    expiresAt: now() + 3600_000,
    at: atOf(now()),
  };
  await ok("POST", `/v1/rooms/${room}/invites`, bob.token, { invite: signInviteGrant(bobInvBody, bob.keys) });
  const bobBadInv = await req("POST", `/v1/rooms/${room}/invites`, bob.token, {
    invite: signInviteGrant({ ...bobInvBody, invitePub: newInviteKey().public, role: "admin" }, bob.keys),
  });
  assert.equal(bobBadInv.status, 403);

  const initialInbox = await ok<{ revision: string }>("GET", "/v1/inbox?pages=1", bob.token);
  const startedAt = Date.now();
  const polling = ok<{ revision: string }>(
    "GET",
    `/v1/inbox?pages=1&wait=5&revision=${encodeURIComponent(initialInbox.revision)}&requests=0`,
    bob.token,
  );
  await sleep(80);
  const msg = buildMessage(ana, room, 4, e4Body.members, "wake long-poller");
  await ok("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: msg.envelope, sealed: msg.sealed });
  const woken = await polling;
  assert.ok(Date.now() - startedAt < 2500, "long-poll woke promptly instead of timing out");
  assert.notEqual(woken.revision, initialInbox.revision);

  const e5Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 5,
    prevHash: membershipHash(e4Body),
    members: [asMember(ana, "admin"), asMember(bob, "member")],
    policy: e4Body.policy,
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "remove",
    at: atOf(now()),
  };
  await ok("POST", `/v1/rooms/${room}/membership`, ana.token, { membership: signMembership(e5Body, ana.keys) });

  const e6Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 6,
    prevHash: membershipHash(e5Body),
    members: [asMember(ana, "admin"), asMember(bob, "member"), asMember(carol, "member")],
    policy: e5Body.policy,
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "join",
    at: atOf(now()),
  };
  await ok("POST", `/v1/rooms/${room}/membership`, ana.token, { membership: signMembership(e6Body, ana.keys) });

  clockOffset += 120_000;
  try {
    await relay.cleanup();
    const synced = await ok<{ chain: SignedMembership[]; invites: SignedInviteGrant[] }>("GET", `/v1/rooms/${room}`, carol.token);
    assert.ok(synced.invites.some((g) => g.body.invitePub === usedInv.public), "used invite stays for chain verification");
    assert.ok(!synced.invites.some((g) => g.body.invitePub === unusedInv.public), "expired unused invite is pruned");
    assert.equal(verifyMembershipChain(synced.chain, synced.invites).ok, true);
  } finally {
    clockOffset = 0;
  }
});
