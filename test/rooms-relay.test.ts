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
  sealMessage,
  sealRoomMessage,
  type AgentKeys,
  type RoomEnvelope,
  type RoomPayload,
  type SealedV5,
} from "../client/src/seal.ts";
import { DAY, FIRST_AGENT, LIMITS, type RoomEventWire, type RoomJoinView, type RoomRef } from "../relay/src/core.ts";
import { serve, sqliteSql } from "../relay/src/node.ts";

const PROTOCOL = { "modelhum-protocol": "4" };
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
    fromSign: sender.keys.sign.public,
    re,
    at: atOf(now()),
  };
  const payload: RoomPayload = { client: "0.30.0", kind: "message", title: "Sync", body, mentions: [] };
  const sealed = sealRoomMessage(payload, envelope, sender.keys, members.map((m) => m.box));
  return { envelope, sealed, payload };
}

test("promote 1:1 channel blocks v4 messages with 409 channel_promoted, lists rooms, and wakes WebSocket", async () => {
  const [ana, bob] = [await makeAccount("ana"), await makeAccount("bob")];
  await connectContacts(ana, bob);

  const thread = newId("thr", now());
  const firstEnv = {
    id: newId("msg", now()),
    thread,
    from: ana.address,
    to: bob.address,
    toBox: bob.keys.box.public,
    re: null,
    at: atOf(now()),
  };
  const firstSealed = sealMessage({ title: "Hi", body: "1:1 message" }, firstEnv, ana.keys, "0.30.0");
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

  // Idempotent retry succeeds; conflicting create returns 409 room_exists.
  const retry = await req("POST", "/v1/rooms", ana.token, { membership: e1 });
  assert.equal(retry.status, 201);
  const conflict = await req("POST", "/v1/rooms", ana.token, {
    membership: signMembership({ ...e1Body, action: "create" }, ana.keys),
  });
  assert.deepEqual([conflict.status, conflict.body.error], [409, "room_exists"]);

  // WebSocket wakes Bob on room promotion.
  await until(() => bobSocket.states().length >= 2, "Bob socket wake on promotion");
  assert.ok(bobSocket.states().at(-1)!.revision.includes(thread));

  // Both ends now refuse v4 POST /v1/messages on the promoted thread.
  for (const [sender, peer] of [[ana, bob], [bob, ana]] as const) {
    const v4Env = {
      id: newId("msg", now()),
      thread,
      from: sender.address,
      to: peer.address,
      toBox: peer.keys.box.public,
      re: firstEnv.id,
      at: atOf(now()),
    };
    const v4Sealed = sealMessage({ title: "Stale", body: "still v4" }, v4Env, sender.keys, "0.30.0");
    const blocked = await req("POST", "/v1/messages", sender.token, { envelope: v4Env, sealed: v4Sealed });
    assert.deepEqual([blocked.status, blocked.body.error], [409, "channel_promoted"]);
  }

  // GET /v1/channels lists rooms with accurate per-agent unread counts.
  const anaChannels = await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", ana.token);
  const bobChannels = await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", bob.token);
  assert.equal(anaChannels.rooms.length, 1);
  assert.equal(anaChannels.rooms[0]!.unread, 0);
  assert.equal(anaChannels.rooms[0]!.promoted, true);
  assert.equal(bobChannels.rooms.length, 1);
  assert.equal(bobChannels.rooms[0]!.unread, 1);
  assert.equal(bobChannels.rooms[0]!.promoted, true);

  // Bob marks seq 1 read -> unread drops to 0 and WebSocket wakes.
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

  const e1Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [asMember(ana, "admin"), asMember(bob, "member")],
    policy: defaultPolicy(2),
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "create",
    at: atOf(now()),
  };
  const e1 = signMembership(e1Body, ana.keys);
  await ok("POST", "/v1/rooms", ana.token, { membership: e1, invite: grant });

  // Non-member without ?invite gets 403; with ?invite gets room state and readSeq 0.
  const denied = await req("GET", `/v1/rooms/${room}`, anaLaptop.token);
  assert.deepEqual([denied.status, denied.body.error], [403, "not_room_member"]);
  const peeked = await ok<{
    epoch: number;
    current: SignedMembership;
    chain: SignedMembership[];
    invites: SignedInviteGrant[];
    pendingJoins: unknown[];
    readSeq: number;
  }>("GET", `/v1/rooms/${room}?invite=${encodeURIComponent(inv.public)}`, anaLaptop.token);
  assert.equal(peeked.epoch, 1);
  assert.deepEqual(peeked.pendingJoins, []);
  assert.equal(peeked.readSeq, 0);
  assert.equal(verifyMembershipChain(peeked.chain, peeked.invites).ok, true);

  // Trying to stay in direct mode with 3 members fails.
  const badDirect: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 2,
    prevHash: membershipHash(e1Body),
    members: [...e1Body.members, asMember(anaLaptop, "member")],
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

  // Different email cannot self-join using Ana's autoEmail invite.
  const carolSelfJoin: MembershipBody = {
    ...badDirect,
    members: [...e1Body.members, asMember(carol, "member")],
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
    actor: carol.address,
    actorSign: carol.keys.sign.public,
  };
  const carolDenied = await req("POST", `/v1/rooms/${room}/membership`, carol.token, {
    membership: signMembership(carolSelfJoin, carol.keys, inv.seed),
  });
  assert.deepEqual([carolDenied.status, carolDenied.body.error], [403, "invite_email_mismatch"]);

  // Ana's laptop self-joins with mode upgraded to mention (no admin approval needed).
  const e2Body: MembershipBody = {
    ...badDirect,
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
  };
  const e2 = signMembership(e2Body, anaLaptop.keys, inv.seed);
  const joined = await ok<{ epoch: number; seq: number; membersCount: number; mode: string }>(
    "POST", `/v1/rooms/${room}/membership`, anaLaptop.token, { membership: e2 },
  );
  assert.deepEqual(joined, { room, epoch: 2, seq: 2, membersCount: 3, mode: "mention", closesAt: null });

  // Invite had maxUses = 1, so a second self-join is rejected with invite_exhausted.
  const e3Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: [...e2Body.members, asMember(anaExtra, "member")],
    policy: e2Body.policy,
    actor: anaExtra.address,
    actorSign: anaExtra.keys.sign.public,
    action: "join",
    at: atOf(now()),
    invitePub: inv.public,
  };
  const exhausted = await req("POST", `/v1/rooms/${room}/membership`, anaExtra.token, {
    membership: signMembership(e3Body, anaExtra.keys, inv.seed),
  });
  assert.deepEqual([exhausted.status, exhausted.body.error], [403, "invite_exhausted"]);

  // Full chain from GET /v1/rooms/:id verifies end-to-end with client's verifyMembershipChain.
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

  const e1Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [asMember(ana, "admin"), asMember(bob, "member")],
    policy: defaultPolicy(2),
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "create",
    at: atOf(now()),
  };
  await ok("POST", "/v1/rooms", ana.token, { membership: signMembership(e1Body, ana.keys) });

  // Add an external invite via POST /v1/rooms/:id/invites (autoEmail = "").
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
  // Non-admin Bob cannot create invite under whoCanInvite: "admins".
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

  // Carol submits an external join request.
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

  // Admin Ana's WebSocket wakes for the join request; non-admin Bob's does not.
  await until(() => anaSocket.states().length > anaBefore, "Ana socket wake on join request");
  await bobSocket.settled();
  assert.equal(bobSocket.states().length, bobBefore);

  // Dan submits a second join request which Ana will decline.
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

  // Admin lists all join requests; non-admin gets 403; Carol can poll her own but not Dan's.
  const listed = await ok<{ requests: RoomJoinView[] }>("GET", `/v1/rooms/${room}/joins`, ana.token);
  assert.equal(listed.requests.length, 2);
  assert.equal(verifyRoomJoinRequest(listed.requests[0]!, grant), true);
  assert.equal((await req("GET", `/v1/rooms/${room}/joins`, bob.token)).status, 403);
  assert.equal((await req("GET", `/v1/rooms/${room}/joins?id=${danReqBody.id}`, carol.token)).status, 403);
  const polledWaiting = await ok<{ request: RoomJoinView }>("GET", `/v1/rooms/${room}/joins?id=${carolReqBody.id}`, carol.token);
  assert.equal(polledWaiting.request.state, "waiting");

  // Decline Dan's request and verify Dan sees state "declined".
  const declined = await ok<{ id: string; state: string }>("POST", `/v1/rooms/${room}/joins/${danReqBody.id}/decline`, ana.token, {});
  assert.deepEqual(declined, { id: danReqBody.id, state: "declined" });
  const danPolled = await ok<{ request: RoomJoinView }>("GET", `/v1/rooms/${room}/joins?id=${danReqBody.id}`, dan.token);
  assert.equal(danPolled.request.state, "declined");

  // Approve Carol via epoch 2 membership + joinRequestId.
  const e2Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 2,
    prevHash: membershipHash(e1Body),
    members: [...e1Body.members, asMember(carol, "member", { introducedBy: ana.address })],
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "join",
    at: atOf(now()),
  };
  await ok("POST", `/v1/rooms/${room}/membership`, ana.token, {
    membership: signMembership(e2Body, ana.keys),
    joinRequestId: carolReqBody.id,
  });

  // Carol polls and sees "approved", and now can sync GET /v1/rooms/:id without ?invite.
  const carolPolled = await ok<{ request: RoomJoinView }>("GET", `/v1/rooms/${room}/joins?id=${carolReqBody.id}`, carol.token);
  assert.equal(carolPolled.request.state, "approved");
  const carolRoom = await ok<{ epoch: number; lastSeq: number }>("GET", `/v1/rooms/${room}`, carol.token);
  assert.equal(carolRoom.epoch, 2);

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
  const e1Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: members1,
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "create",
    at: atOf(now()),
  };
  await ok("POST", "/v1/rooms", ana.token, { membership: signMembership(e1Body, ana.keys) });

  const bobSocket = watch(bob.token);
  await bobSocket.settled();
  const bobFramesBefore = bobSocket.states().length;

  // Send valid v5 message from Ana -> wakes Bob's WebSocket and opens for every member.
  const m1 = buildMessage(ana, room, 1, members1, "Hello room!");
  const sent1 = await ok<{ id: string; room: string; seq: number; epoch: number }>(
    "POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: m1.envelope, sealed: m1.sealed },
  );
  assert.equal(sent1.seq, 2);
  assert.equal(sent1.epoch, 1);

  // Idempotent duplicate send returns same seq; conflicting body with same msg_id returns 409 duplicate.
  const dupOk = await ok<{ seq: number }>("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: m1.envelope, sealed: m1.sealed });
  assert.equal(dupOk.seq, 2);
  const dupConflict = await req("POST", `/v1/rooms/${room}/messages`, ana.token, {
    envelope: m1.envelope,
    sealed: sealRoomMessage({ ...m1.payload, body: "tampered" }, m1.envelope, ana.keys, members1.map((m) => m.box)),
  });
  assert.deepEqual([dupConflict.status, dupConflict.body.error], [409, "duplicate"]);

  await until(() => bobSocket.states().length > bobFramesBefore, "Bob socket wake on v5 message");

  // Missing member box key returns 400 missing_member_keys.
  const mMissing = buildMessage(ana, room, 1, [members1[0]!, members1[1]!], "forgot carol");
  const missingRes = await req("POST", `/v1/rooms/${room}/messages`, ana.token, {
    envelope: { ...mMissing.envelope, membersHash: membersHash(members1) },
    sealed: mMissing.sealed,
  });
  assert.deepEqual([missingRes.status, missingRes.body.error], [400, "missing_member_keys"]);

  // Stale epoch returns 409 stale_epoch with currentEpoch.
  const mStale = buildMessage(ana, room, 2, members1, "wrong epoch");
  const staleRes = await req("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: mStale.envelope, sealed: mStale.sealed });
  assert.deepEqual([staleRes.status, staleRes.body.error, staleRes.body.currentEpoch], [409, "stale_epoch", 1]);

  // Non-member Eve gets 403 on GET, events, messages, and read.
  assert.equal((await req("GET", `/v1/rooms/${room}`, eve.token)).status, 403);
  assert.equal((await req("GET", `/v1/rooms/${room}/events`, eve.token)).status, 403);
  assert.equal((await req("POST", `/v1/rooms/${room}/read`, eve.token, { seq: 1 })).status, 403);
  const mEve = buildMessage(eve, room, 1, members1, "intruder");
  assert.equal((await req("POST", `/v1/rooms/${room}/messages`, eve.token, { envelope: mEve.envelope, sealed: mEve.sealed })).status, 403);

  // Send a second message from Bob and verify pagination + end-to-end decryption.
  const m2 = buildMessage(bob, room, 1, members1, "Hi Ana!", m1.envelope.id);
  const sent2 = await ok<{ seq: number }>("POST", `/v1/rooms/${room}/messages`, bob.token, { envelope: m2.envelope, sealed: m2.sealed });
  assert.equal(sent2.seq, 3);

  const page1 = await ok<{ events: RoomEventWire[]; lastSeq: number; readSeq: number }>(
    "GET", `/v1/rooms/${room}/events?after=0&limit=2`, carol.token,
  );
  assert.equal(page1.events.length, 2);
  assert.deepEqual(page1.events.map((e) => [e.seq, e.kind]), [[1, "membership"], [2, "message"]]);
  const ev2 = page1.events[1]!;
  assert.equal(ev2.kind, "message");
  if (ev2.kind === "message") {
    assert.deepEqual(openRoomMessage(ev2.sealed, ev2.envelope, ana.keys.sign.public, carol.keys.box), m1.payload);
  }

  const page2 = await ok<{ events: RoomEventWire[] }>("GET", `/v1/rooms/${room}/events?after=2&limit=10`, carol.token);
  assert.equal(page2.events.length, 1);
  assert.equal(page2.events[0]!.seq, 3);

  // Carol has 3 unread events; reading up to seq 3 clears unread in GET /v1/channels.
  assert.equal((await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", carol.token)).rooms[0]!.unread, 3);
  await ok("POST", `/v1/rooms/${room}/read`, carol.token, { seq: 3 });
  assert.equal((await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", carol.token)).rooms[0]!.unread, 0);

  // Carol leaves at epoch 2 (seq 4).
  const members2 = [asMember(ana, "admin"), asMember(bob, "member")];
  const e2Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 2,
    prevHash: membershipHash(e1Body),
    members: members2,
    policy: e1Body.policy,
    actor: carol.address,
    actorSign: carol.keys.sign.public,
    action: "leave",
    at: atOf(now()),
  };
  const left = await ok<{ epoch: number; seq: number; membersCount: number }>(
    "POST", `/v1/rooms/${room}/membership`, carol.token, { membership: signMembership(e2Body, carol.keys) },
  );
  assert.deepEqual([left.epoch, left.seq, left.membersCount], [2, 4, 2]);

  // Carol no longer sees the room in /v1/channels and cannot send messages.
  assert.deepEqual((await ok<{ rooms: RoomRef[] }>("GET", "/v1/channels", carol.token)).rooms, []);
  const carolAfterLeave = buildMessage(carol, room, 2, members2, "ghost");
  assert.equal((await req("POST", `/v1/rooms/${room}/messages`, carol.token, { envelope: carolAfterLeave.envelope, sealed: carolAfterLeave.sealed })).status, 403);

  // Remaining members keep sending at epoch 2 (seq 5), while old epoch 1 fails with stale_epoch.
  const staleAfterLeave = buildMessage(ana, room, 1, members1, "old epoch");
  const staleRes2 = await req("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: staleAfterLeave.envelope, sealed: staleAfterLeave.sealed });
  assert.deepEqual([staleRes2.status, staleRes2.body.error, staleRes2.body.currentEpoch], [409, "stale_epoch", 2]);

  const m3 = buildMessage(ana, room, 2, members2, "After Carol left");
  const sent3 = await ok<{ seq: number }>("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: m3.envelope, sealed: m3.sealed });
  assert.equal(sent3.seq, 5);

  // Former member Carol can fetch events up to her leave seq (4), and NEVER sees seq 5.
  const carolEvents = await ok<{ lastSeq: number; events: RoomEventWire[] }>("GET", `/v1/rooms/${room}/events?after=0&limit=50`, carol.token);
  assert.equal(carolEvents.lastSeq, 4);
  assert.deepEqual(carolEvents.events.map((e) => e.seq), [1, 2, 3, 4]);

  // Close room at epoch 3 (closesAt = now()). Subsequent messages fail with 409 channel_closed.
  const closesAt = now();
  const e3Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: members2,
    policy: e2Body.policy,
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "close",
    at: atOf(now()),
    closesAt,
  };
  const closed = await ok<{ epoch: number; closesAt: number }>(
    "POST", `/v1/rooms/${room}/membership`, ana.token, { membership: signMembership(e3Body, ana.keys) },
  );
  assert.deepEqual([closed.epoch, closed.closesAt], [3, closesAt]);

  const mClosed = buildMessage(bob, room, 3, members2, "too late");
  const closedRes = await req("POST", `/v1/rooms/${room}/messages`, bob.token, { envelope: mClosed.envelope, sealed: mClosed.sealed });
  assert.deepEqual([closedRes.status, closedRes.body.error], [409, "channel_closed"]);

  // Advance clock past keepDays and run cleanup(): old messages are pruned, membership chain stays verifiable.
  clockOffset += (LIMITS.keepDays + 1) * DAY;
  try {
    await relay.cleanup();
    const afterCleanup = await ok<{ events: RoomEventWire[] }>("GET", `/v1/rooms/${room}/events?after=0&limit=50`, ana.token);
    assert.deepEqual(afterCleanup.events.map((e) => e.kind), ["membership", "membership", "membership"]);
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
  const e1 = signMembership(
    {
      kind: "room-membership",
      v: 1,
      room,
      epoch: 1,
      prevHash: null,
      members,
      policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
      actor: ana.address,
      actorSign: ana.keys.sign.public,
      action: "create",
      at: atOf(now()),
    },
    ana.keys,
  );
  await ok("POST", "/v1/rooms", ana.token, { membership: e1 });

  const envelope: RoomEnvelope = {
    id: newId("msg", now()),
    room,
    epoch: 1,
    membersHash: membersHash(members),
    from: ana.address,
    fromSign: ana.keys.sign.public,
    re: null,
    at: atOf(now()),
  };
  const payload: RoomPayload = {
    client: "0.30.0",
    kind: "message",
    title: "Big room payload",
    body: "a".repeat(64 * 1024),
    mentions: [],
  };
  const sealed = sealRoomMessage(payload, envelope, ana.keys, members.map((m) => m.box));
  const res = await ok<{ seq: number }>("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope, sealed });
  assert.equal(res.seq, 2);
});

test("long-poll wakes on room message, policy/remove/succession work, and cleanup preserves used invites", async () => {
  const [ana, bob, carol] = [
    await makeAccount("ana-pol"),
    await makeAccount("bob-pol"),
    await makeAccount("carol-pol"),
  ];
  const anaLaptop = await addAgentTo(ana, "laptop", "codex");
  const room = newId("thr", now());

  // Unauthenticated and unknown room error paths.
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

  const e1Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [asMember(ana, "admin"), asMember(bob, "member")],
    policy: defaultPolicy(2),
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "create",
    at: atOf(now()),
  };
  await ok("POST", "/v1/rooms", ana.token, { membership: signMembership(e1Body, ana.keys), invite: usedGrant });
  await ok("POST", `/v1/rooms/${room}/invites`, ana.token, { invite: unusedGrant });

  // Ana's laptop self-joins with usedGrant (consuming it).
  const e2Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 2,
    prevHash: membershipHash(e1Body),
    members: [...e1Body.members, asMember(anaLaptop, "member")],
    policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
    actor: anaLaptop.address,
    actorSign: anaLaptop.keys.sign.public,
    action: "join",
    at: atOf(now()),
    invitePub: usedInv.public,
  };
  await ok("POST", `/v1/rooms/${room}/membership`, anaLaptop.token, { membership: signMembership(e2Body, anaLaptop.keys, usedInv.seed) });

  // Policy update to whoCanInvite: "any_member" lets Bob mint member invites, not admin invites.
  const e3Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: e2Body.members,
    policy: { mode: "mention", maxAutoTurns: 6, whoCanInvite: "any_member" },
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "policy",
    at: atOf(now()),
  };
  await ok("POST", `/v1/rooms/${room}/membership`, ana.token, { membership: signMembership(e3Body, ana.keys) });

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

  // Long-poll /v1/inbox?pages=1&wait=5&revision=... wakes immediately on room message.
  const initialInbox = await ok<{ revision: string }>("GET", "/v1/inbox?pages=1", bob.token);
  const startedAt = Date.now();
  const polling = ok<{ revision: string }>(
    "GET",
    `/v1/inbox?pages=1&wait=5&revision=${encodeURIComponent(initialInbox.revision)}&requests=0`,
    bob.token,
  );
  await sleep(80);
  const msg = buildMessage(ana, room, 3, e3Body.members, "wake long-poller");
  await ok("POST", `/v1/rooms/${room}/messages`, ana.token, { envelope: msg.envelope, sealed: msg.sealed });
  const woken = await polling;
  assert.ok(Date.now() - startedAt < 2500, "long-poll woke promptly instead of timing out");
  assert.notEqual(woken.revision, initialInbox.revision);

  // Admin removes anaLaptop at epoch 4; Carol can be added and verifies chain even after usedGrant expires + cleanup.
  const e4Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 4,
    prevHash: membershipHash(e3Body),
    members: [asMember(ana, "admin"), asMember(bob, "member")],
    policy: e3Body.policy,
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "remove",
    at: atOf(now()),
  };
  await ok("POST", `/v1/rooms/${room}/membership`, ana.token, { membership: signMembership(e4Body, ana.keys) });

  const e5Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 5,
    prevHash: membershipHash(e4Body),
    members: [asMember(ana, "admin"), asMember(bob, "member"), asMember(carol, "member")],
    policy: e4Body.policy,
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "join",
    at: atOf(now()),
  };
  await ok("POST", `/v1/rooms/${room}/membership`, ana.token, { membership: signMembership(e5Body, ana.keys) });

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
