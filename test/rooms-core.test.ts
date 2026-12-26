import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canonical,
  defaultPolicy,
  extractMentions,
  memberKey,
  membershipHash,
  membersHash,
  roomTrust,
  shouldWake,
  signInviteGrant,
  signMembership,
  signRoomJoinRequest,
  sortMembers,
  validateEventStreamOrder,
  verifyInviteGrant,
  verifyMembershipChain,
  verifyNoRollback,
  verifyPromotionAgainstPeer,
  verifyRoomJoinRequest,
  type InviteGrantBody,
  type MembershipBody,
  type RoomJoinRequestBody,
  type RoomMember,
  type RoomPolicy,
} from "../client/src/rooms.ts";
import {
  signatureHolds,
  idTime,
  invitePublicOf,
  isSealedV5,
  keyHash,
  MAX_ROOM_MEMBERS,
  newAgentKeys,
  newId,
  newInviteKey,
  openRoomMessage,
  publicKeysOf,
  roomSignedBy,
  SealError,
  sealRoomMessage,
  signWithSeed,
  type AgentKeys,
  type RoomEnvelope,
  type RoomPayload,
  type SealedV5,
  keyCode,
} from "../client/src/seal.ts";
import type { ContactTrust, ContactTrusts, Pin } from "../client/src/trust.ts";
import {
  HttpError,
  LIMITS,
  readJson,
  ROOM_JOIN_ID,
  roomEnvelopeIn,
  sealedV5In,
  signedRoomInviteIn,
  signedRoomJoinRequestIn,
  signedRoomMembershipIn,
} from "../relay/src/core.ts";

const T1 = "2026-11-15T10:00:00Z";
const T2 = "2026-11-15T10:05:00Z";
const T3 = "2026-11-15T10:10:00Z";
const T4 = "2026-11-15T10:15:00Z";

interface FixtureAgent {
  address: string;
  keys: AgentKeys;
}

const makeAgent = (address: string): FixtureAgent => ({ address, keys: newAgentKeys() });

const memberOf = (agent: FixtureAgent, role: RoomMember["role"], extra: Pick<RoomMember, "seat" | "introducedBy"> = {}): RoomMember => {
  const m: RoomMember = { address: agent.address, sign: agent.keys.sign.public, box: agent.keys.box.public, role };
  if (extra.seat !== undefined) m.seat = extra.seat;
  if (extra.introducedBy !== undefined) m.introducedBy = extra.introducedBy;
  return m;
};

const flip = (part: string): string => {
  const bytes = Buffer.from(part, "base64url");
  bytes[bytes.length - 1]! ^= 1;
  return bytes.toString("base64url");
};

const ana = makeAgent("ana@acme.test/studio/claude");
const anaLaptop = makeAgent("ana@acme.test/laptop/codex");
const bob = makeAgent("bob@acme.test/laptop/codex");
const carol = makeAgent("carol@acme.test/desk/claude");
const eve = makeAgent("eve@evil.test/box/agent");

test("newId supports rjn prefix and encodes timestamp recoverable by idTime", () => {
  const ts = 1_794_736_800_000;
  const id = newId("rjn", ts);
  assert.match(id, ROOM_JOIN_ID);
  assert.equal(idTime(id), ts);
});

test("ephemeral invite keys derive matching public key and sign/verify data", () => {
  const inv = newInviteKey();
  assert.equal(invitePublicOf(inv.seed), inv.public);
  const data = Buffer.from("invite payload", "utf8");
  const sig = signWithSeed(inv.seed, data);
  assert.equal(signatureHolds(inv.public, data, sig), true);
  assert.equal(signatureHolds(inv.public, Buffer.from("tampered", "utf8"), sig), false);
  assert.equal(signatureHolds(newInviteKey().public, data, sig), false);

  for (const bad of ["", "short", "!".repeat(43), "A".repeat(42), "A".repeat(44)]) {
    assert.throws(() => invitePublicOf(bad), SealError, `invitePublicOf(${JSON.stringify(bad)})`);
    assert.throws(() => signWithSeed(bad, data), SealError, `signWithSeed(${JSON.stringify(bad)})`);
  }
});

test("v5 sealing opens for sender and all recipients, deduplicates and sorts key slots, and blocks non-members", () => {
  const members = [memberOf(ana, "admin"), memberOf(bob, "member"), memberOf(carol, "member")];
  const envelope: RoomEnvelope = {
    id: newId("msg"),
    room: newId("thr"),
    epoch: 1,
    membersHash: membersHash(members),
    from: ana.address,
    fromSign: keyHash(ana.keys.sign.public),
    re: null,
    at: T1,
  };
  const payload: RoomPayload = {
    client: "0.14.0",
    kind: "message",
    title: "Release sync",
    body: "Ready for rollout?\nEmoji: 🚀",
    mentions: [bob.address],
    fromSeat: "lead",
    human: true,
    next: carol.address,
  };

  const sealed = sealRoomMessage(payload, envelope, ana.keys, [carol.keys.box.public, bob.keys.box.public, bob.keys.box.public]);
  assert.ok(isSealedV5(JSON.parse(JSON.stringify(sealed))));
  assert.equal(sealed.keys.length, 3);
  const boxes = sealed.keys.map((k) => k.box);
  assert.deepEqual(boxes, [...boxes].sort());
  assert.ok(boxes.includes(keyHash(ana.keys.box.public)));
  assert.ok(boxes.every((box) => Buffer.from(box, "base64url").length === 32), "a slot names its box key by SHA-256, and does not hold the key");
  assert.equal(Buffer.from(envelope.fromSign, "base64url").length, 32);

  for (const reader of [ana, bob, carol]) {
    assert.deepEqual(openRoomMessage(sealed, envelope, ana.keys.sign.public, reader.keys.box), payload);
  }
  assert.throws(() => openRoomMessage(sealed, envelope, ana.keys.sign.public, eve.keys.box), SealError);

  const minimal: RoomPayload = { client: "dev", kind: "fyi", title: "", body: "just noting", mentions: [] };
  const sealedMin = sealRoomMessage(minimal, envelope, ana.keys, []);
  assert.equal(sealedMin.keys.length, 1);
  assert.deepEqual(openRoomMessage(sealedMin, envelope, ana.keys.sign.public, ana.keys.box), minimal);
});

test("v5 sealing scales to MAX_ROOM_MEMBERS (20) and rejects tampering on every envelope and ciphertext field", () => {
  const agents = Array.from({ length: MAX_ROOM_MEMBERS }, (_, i) => makeAgent(`u${i}@acme.test/dev/agent`));
  const sender = agents[0]!;
  const envelope: RoomEnvelope = {
    id: newId("msg"),
    room: newId("thr"),
    epoch: 3,
    membersHash: membersHash(agents.map((a, i) => memberOf(a, i === 0 ? "admin" : "member"))),
    from: sender.address,
    fromSign: keyHash(sender.keys.sign.public),
    re: newId("msg"),
    at: T2,
  };
  const payload: RoomPayload = { client: "0.14.0", kind: "handoff", title: "Big room", body: "hello 20", mentions: [] };
  const sealed = sealRoomMessage(payload, envelope, sender.keys, agents.map((a) => a.keys.box.public));
  assert.equal(sealed.keys.length, MAX_ROOM_MEMBERS);
  assert.deepEqual(openRoomMessage(sealed, envelope, sender.keys.sign.public, agents[19]!.keys.box), payload);

  const extra = newAgentKeys();
  assert.throws(
    () => sealRoomMessage(payload, envelope, sender.keys, [...agents.map((a) => a.keys.box.public), extra.box.public]),
    SealError,
  );

  const target = agents[1]!;
  for (const [label, mutated] of Object.entries({
    id: { ...envelope, id: newId("msg") },
    room: { ...envelope, room: newId("thr") },
    epoch: { ...envelope, epoch: 4 },
    membersHash: { ...envelope, membersHash: flip(envelope.membersHash) },
    from: { ...envelope, from: eve.address },
    fromSign: { ...envelope, fromSign: keyHash(eve.keys.sign.public) },
    re: { ...envelope, re: null },
    at: { ...envelope, at: T3 },
  })) {
    assert.equal(roomSignedBy(sealed, mutated, sender.keys.sign.public), false, label);
    assert.throws(() => openRoomMessage(sealed, mutated, sender.keys.sign.public, target.keys.box), SealError, label);
  }

  for (const [label, mutated] of Object.entries<SealedV5>({
    nonce: { ...sealed, nonce: flip(sealed.nonce) },
    text: { ...sealed, text: flip(sealed.text) },
    signature: { ...sealed, signature: flip(sealed.signature) },
    wrapped: { ...sealed, keys: sealed.keys.map((k, i) => (i === 0 ? { ...k, wrapped: flip(k.wrapped) } : k)) },
    droppedSlot: { ...sealed, keys: sealed.keys.slice(1) },
    swappedWrapped: {
      ...sealed,
      keys: [
        { box: sealed.keys[0]!.box, wrapped: sealed.keys[1]!.wrapped },
        { box: sealed.keys[1]!.box, wrapped: sealed.keys[0]!.wrapped },
        ...sealed.keys.slice(2),
      ],
    },
  })) {
    assert.throws(() => openRoomMessage(mutated, envelope, sender.keys.sign.public, target.keys.box), SealError, label);
  }

  const forged = sealRoomMessage(payload, envelope, eve.keys, [target.keys.box.public]);
  assert.throws(() => openRoomMessage(forged, envelope, sender.keys.sign.public, target.keys.box), SealError);
  assert.throws(() => openRoomMessage(forged, envelope, eve.keys.sign.public, target.keys.box), SealError);
});

test("v5 sealing validates payload limits and box keys, and max payload fits relay room limits", () => {
  const envelope: RoomEnvelope = {
    id: newId("msg"),
    room: newId("thr"),
    epoch: 1,
    membersHash: membersHash([memberOf(ana, "admin"), memberOf(bob, "member")]),
    from: ana.address,
    fromSign: keyHash(ana.keys.sign.public),
    re: null,
    at: T1,
  };
  const valid: RoomPayload = { client: "0.14.0", kind: "message", title: "ok", body: "hi", mentions: [] };

  assert.throws(() => sealRoomMessage({ ...valid, title: "line1\nline2" }, envelope, ana.keys, [bob.keys.box.public]), SealError);
  assert.throws(() => sealRoomMessage({ ...valid, title: "a".repeat(121) }, envelope, ana.keys, [bob.keys.box.public]), SealError);
  assert.throws(() => sealRoomMessage({ ...valid, client: "bad version" }, envelope, ana.keys, [bob.keys.box.public]), SealError);
  assert.throws(() => sealRoomMessage({ ...valid, kind: "bogus" as RoomPayload["kind"] }, envelope, ana.keys, [bob.keys.box.public]), SealError);
  assert.throws(() => sealRoomMessage({ ...valid, body: "x".repeat(256 * 1024 + 1) }, envelope, ana.keys, [bob.keys.box.public]), SealError);
  assert.throws(() => sealRoomMessage({ ...valid, mentions: [123 as unknown as string] }, envelope, ana.keys, [bob.keys.box.public]), SealError);
  assert.throws(() => sealRoomMessage(valid, envelope, ana.keys, ["not-a-key"]), SealError);

  const twenty = Array.from({ length: MAX_ROOM_MEMBERS }, () => newAgentKeys().box.public);
  twenty[0] = ana.keys.box.public;
  const maxPayload: RoomPayload = {
    client: "9".repeat(40),
    kind: "message",
    title: "\u{1F600}".repeat(120),
    body: "a".repeat(256 * 1024),
    mentions: [],
  };
  const maxSealed = sealRoomMessage(maxPayload, envelope, ana.keys, twenty);
  assert.ok(Buffer.from(maxSealed.text, "base64url").length <= LIMITS.roomSealedBytes);
  assert.ok(JSON.stringify({ envelope, sealed: maxSealed }).length <= LIMITS.roomRequestBytes);
  assert.deepEqual(sealedV5In(maxSealed), maxSealed);
  assert.deepEqual(roomEnvelopeIn(envelope), envelope);
});

test("isSealedV5 rejects malformed objects, v4 sealed messages, empty keys, and duplicate box slots", () => {
  const envelope: RoomEnvelope = {
    id: newId("msg"),
    room: newId("thr"),
    epoch: 1,
    membersHash: membersHash([memberOf(ana, "admin")]),
    from: ana.address,
    fromSign: keyHash(ana.keys.sign.public),
    re: null,
    at: T1,
  };
  const s = sealRoomMessage({ client: "dev", kind: "message", title: "", body: "x", mentions: [] }, envelope, ana.keys, []);
  assert.equal(isSealedV5(s), true);
  assert.equal(isSealedV5(null), false);
  assert.equal(isSealedV5({ ...s, v: 4 }), false);
  assert.equal(isSealedV5({ ...s, keys: [] }), false);
  assert.equal(isSealedV5({ ...s, keys: [s.keys[0]!, s.keys[0]!] }), false);
  assert.equal(isSealedV5({ ...s, keys: [{ box: "bad", wrapped: s.keys[0]!.wrapped }] }), false);
});

test("sortMembers, memberKey, membersHash, membershipHash, and defaultPolicy are deterministic and order-independent", () => {
  const m1 = memberOf(bob, "member");
  const m2 = memberOf(ana, "admin", { seat: "reviewer" });
  const m3 = memberOf(ana, "admin", { seat: "architect" });
  const orig = [m1, m2, m3];
  const sorted = sortMembers(orig);
  assert.deepEqual(orig, [m1, m2, m3], "sortMembers does not mutate input");
  assert.deepEqual(sorted.map(memberKey), [
    "ana@acme.test/studio/claude#architect",
    "ana@acme.test/studio/claude#reviewer",
    "bob@acme.test/laptop/codex#",
  ]);

  assert.equal(membersHash([m1, m2, m3]), membersHash([m3, m1, m2]));
  assert.equal(
    membersHash([{ ...m1, address: "BOB@ACME.TEST/laptop/codex", role: "admin", introducedBy: ana.address }, m2]),
    membersHash([m1, m2]),
  );
  assert.notEqual(membersHash([m2]), membersHash([m3]));
  assert.notEqual(membersHash([m1]), membersHash([{ ...m1, box: eve.keys.box.public }]));

  assert.deepEqual(defaultPolicy(1), { mode: "direct", maxAutoTurns: 20, whoCanInvite: "admins" });
  assert.deepEqual(defaultPolicy(2), { mode: "direct", maxAutoTurns: 20, whoCanInvite: "admins" });
  assert.deepEqual(defaultPolicy(3), { mode: "mention", maxAutoTurns: 20, whoCanInvite: "admins" });
  assert.deepEqual(defaultPolicy(2, "pipeline"), { mode: "pipeline", maxAutoTurns: 20, whoCanInvite: "admins" });
});

test("invite grants and room join requests enforce authorization and dual signatures", () => {
  const room = newId("thr");
  const membership: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [memberOf(ana, "admin"), memberOf(bob, "member")],
    policy: { mode: "direct", maxAutoTurns: 8, whoCanInvite: "admins" },
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "create",
    at: T1,
  };
  const inv = newInviteKey();
  const grantBody: InviteGrantBody = {
    kind: "room-invite",
    v: 1,
    room,
    invitePub: inv.public,
    by: ana.address,
    bySign: ana.keys.sign.public,
    autoEmail: "ana@acme.test",
    role: "member",
    maxUses: 2,
    expiresAt: 1_800_000_000_000,
    at: T1,
  };
  const grant = signInviteGrant(grantBody, ana.keys);
  assert.equal(verifyInviteGrant(grant, membership), true);
  assert.equal(verifyInviteGrant(grant, { ...membership, room: newId("thr") }), false);
  assert.equal(verifyInviteGrant({ ...grant, signature: flip(grant.signature) }, membership), false);

  const bobGrant = signInviteGrant({ ...grantBody, by: bob.address, bySign: bob.keys.sign.public, autoEmail: "bob@acme.test" }, bob.keys);
  assert.equal(verifyInviteGrant(bobGrant, membership), false);

  const openMembership: MembershipBody = { ...membership, policy: { ...membership.policy, whoCanInvite: "any_member" } };
  assert.equal(verifyInviteGrant(bobGrant, openMembership), true);
  assert.equal(
    verifyInviteGrant(signInviteGrant({ ...grantBody, by: bob.address, bySign: bob.keys.sign.public, autoEmail: "" }, bob.keys), openMembership),
    true,
  );
  assert.equal(
    verifyInviteGrant(signInviteGrant({ ...grantBody, by: bob.address, bySign: bob.keys.sign.public, autoEmail: "eve@evil.test" }, bob.keys), openMembership),
    false,
    "member cannot bind autoEmail to another person's email",
  );
  assert.equal(
    verifyInviteGrant(signInviteGrant({ ...grantBody, autoEmail: "eve@evil.test" }, ana.keys), openMembership),
    false,
    "even admin cannot bind autoEmail to another person's email",
  );
  const bobEscalation = signInviteGrant({ ...grantBody, by: bob.address, bySign: bob.keys.sign.public, autoEmail: "bob@acme.test", role: "admin" }, bob.keys);
  assert.equal(verifyInviteGrant(bobEscalation, openMembership), false);

  const reqBody: RoomJoinRequestBody = {
    kind: "room-join-request",
    v: 1,
    id: newId("rjn"),
    room,
    invitePub: inv.public,
    address: carol.address,
    sign: carol.keys.sign.public,
    box: carol.keys.box.public,
    seat: "reviewer",
    at: T2,
  };
  const req = signRoomJoinRequest(reqBody, carol.keys, inv.seed);
  assert.equal(verifyRoomJoinRequest(req, grant), true);
  assert.equal(verifyRoomJoinRequest({ ...req, signature: flip(req.signature) }, grant), false);
  assert.equal(verifyRoomJoinRequest({ ...req, inviteSignature: flip(req.inviteSignature) }, grant), false);
  assert.equal(verifyRoomJoinRequest(signRoomJoinRequest(reqBody, eve.keys, inv.seed), grant), false);
  assert.equal(verifyRoomJoinRequest(signRoomJoinRequest(reqBody, carol.keys, newInviteKey().seed), grant), false);
  assert.equal(verifyRoomJoinRequest({ ...req, body: { ...req.body, room: newId("thr") } }, grant), false);
});

test("verifyMembershipChain accepts valid create, promote, admin join, 2->3 auto-upgrade, self-join, leave succession, remove, policy, and close", () => {
  const room = newId("thr");
  const e1Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [memberOf(ana, "admin"), memberOf(bob, "member")],
    policy: defaultPolicy(2),
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "promote",
    at: T1,
  };
  const e1 = signMembership(e1Body, ana.keys);

  const inv = newInviteKey();
  const grant = signInviteGrant(
    {
      kind: "room-invite",
      v: 1,
      room,
      invitePub: inv.public,
      by: ana.address,
      bySign: ana.keys.sign.public,
      autoEmail: "ana@acme.test",
      role: "member",
      maxUses: 2,
      expiresAt: 1_900_000_000_000,
      at: T1,
    },
    ana.keys,
  );

  const e2Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 2,
    prevHash: membershipHash(e1Body),
    members: [memberOf(ana, "admin"), memberOf(bob, "member"), memberOf(anaLaptop, "member")],
    policy: defaultPolicy(3),
    actor: anaLaptop.address,
    actorSign: anaLaptop.keys.sign.public,
    action: "join",
    at: T2,
    invitePub: inv.public,
  };
  const e2 = signMembership(e2Body, anaLaptop.keys, inv.seed);

  const e3Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: [...e2Body.members, memberOf(carol, "coordinator", { introducedBy: ana.address })],
    policy: e2Body.policy,
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "join",
    at: T2,
  };
  const e3 = signMembership(e3Body, ana.keys);

  const e4Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 4,
    prevHash: membershipHash(e3Body),
    members: e3Body.members,
    policy: { mode: "coordinator", maxAutoTurns: 12, whoCanInvite: "any_member" },
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "policy",
    at: T3,
  };
  const e4 = signMembership(e4Body, ana.keys);

  const e5Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 5,
    prevHash: membershipHash(e4Body),
    members: [memberOf(anaLaptop, "admin"), memberOf(bob, "member"), memberOf(carol, "coordinator", { introducedBy: ana.address })],
    policy: e4Body.policy,
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "leave",
    at: T3,
  };
  const e5 = signMembership(e5Body, ana.keys);

  const e6Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 6,
    prevHash: membershipHash(e5Body),
    members: [memberOf(anaLaptop, "admin"), memberOf(carol, "coordinator", { introducedBy: ana.address })],
    policy: e5Body.policy,
    actor: anaLaptop.address,
    actorSign: anaLaptop.keys.sign.public,
    action: "remove",
    at: T4,
  };
  const e6 = signMembership(e6Body, anaLaptop.keys);

  const e7Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 7,
    prevHash: membershipHash(e6Body),
    members: e6Body.members,
    policy: e6Body.policy,
    actor: carol.address,
    actorSign: carol.keys.sign.public,
    action: "close",
    at: T4,
    closesAt: 1_900_000_000_000,
  };
  const e7 = signMembership(e7Body, carol.keys);

  const result = verifyMembershipChain([e1, e2, e3, e4, e5, e6, e7], [grant]);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.current, e7Body);
  assert.equal(result.hash, membershipHash(e7Body));
  assert.equal(result.byEpoch.size, 7);
  assert.equal(result.byEpoch.get(2)?.membersHash, membersHash(e2Body.members));
  assert.equal(result.byEpoch.get(5)?.body.members.find((m) => m.address === anaLaptop.address)?.role, "admin");
});

test("verifyMembershipChain handles multi-seat leave and last-member leave cleanly", () => {
  const room = newId("thr");
  const e1Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [memberOf(ana, "admin", { seat: "architect" }), memberOf(ana, "member", { seat: "reviewer" })],
    policy: defaultPolicy(2),
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "create",
    at: T1,
  };
  const e1 = signMembership(e1Body, ana.keys);

  const e2Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 2,
    prevHash: membershipHash(e1Body),
    members: [memberOf(ana, "admin", { seat: "reviewer" })],
    policy: e1Body.policy,
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "leave",
    at: T2,
  };
  const e2 = signMembership(e2Body, ana.keys);

  const e3Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: [],
    policy: e2Body.policy,
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "leave",
    at: T3,
  };
  const e3 = signMembership(e3Body, ana.keys);

  const res = verifyMembershipChain([e1, e2, e3]);
  assert.equal(res.ok, true);

  const inv = newInviteKey();
  const grant = signInviteGrant(
    {
      kind: "room-invite",
      v: 1,
      room,
      invitePub: inv.public,
      by: ana.address,
      bySign: ana.keys.sign.public,
      autoEmail: "ana@acme.test",
      role: "member",
      maxUses: 1,
      expiresAt: 1_900_000_000_000,
      at: T1,
    },
    ana.keys,
  );
  const e4Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 4,
    prevHash: membershipHash(e3Body),
    members: [memberOf(anaLaptop, "member")],
    policy: e3Body.policy,
    actor: anaLaptop.address,
    actorSign: anaLaptop.keys.sign.public,
    action: "join",
    at: T4,
    invitePub: inv.public,
  };
  const e4 = signMembership(e4Body, anaLaptop.keys, inv.seed);
  const afterEmpty = verifyMembershipChain([e1, e2, e3, e4], [grant]);
  assert.equal(afterEmpty.ok, false);
});

test("verifyMembershipChain rejects every authorization, integrity, and policy attack", () => {
  const room = newId("thr");
  const base1Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [memberOf(ana, "admin"), memberOf(bob, "member")],
    policy: defaultPolicy(2),
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "create",
    at: T1,
  };
  const base1 = signMembership(base1Body, ana.keys);

  assert.equal(verifyMembershipChain([]).ok, false, "empty chain");
  assert.equal(verifyMembershipChain([signMembership({ ...base1Body, room: "bad_room" }, ana.keys)]).ok, false, "bad room id");
  assert.equal(verifyMembershipChain([signMembership({ ...base1Body, prevHash: membershipHash(base1Body) }, ana.keys)]).ok, false, "epoch 1 non-null prevHash");
  assert.equal(verifyMembershipChain([signMembership({ ...base1Body, action: "join" }, ana.keys)]).ok, false, "epoch 1 join");
  assert.equal(
    verifyMembershipChain([signMembership({ ...base1Body, actor: bob.address, actorSign: bob.keys.sign.public }, bob.keys)]).ok,
    false,
    "epoch 1 non-admin actor",
  );
  assert.equal(verifyMembershipChain([{ ...base1, signature: flip(base1.signature) }]).ok, false, "forged epoch 1 sig");
  assert.equal(
    verifyMembershipChain([signMembership({ ...base1Body, members: [memberOf(ana, "admin"), memberOf(ana, "member")] }, ana.keys)]).ok,
    false,
    "duplicate memberKey",
  );
  assert.equal(
    verifyMembershipChain([signMembership({ ...base1Body, members: [memberOf(ana, "admin"), memberOf(bob, "member"), memberOf(carol, "member")], policy: { mode: "direct", maxAutoTurns: 8, whoCanInvite: "admins" } }, ana.keys)]).ok,
    false,
    "direct mode with 3 members at epoch 1",
  );

  const goodJoinBody: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 2,
    prevHash: membershipHash(base1Body),
    members: [...base1Body.members, memberOf(carol, "member")],
    policy: defaultPolicy(3),
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "join",
    at: T2,
  };
  const goodJoin = signMembership(goodJoinBody, ana.keys);
  assert.equal(verifyMembershipChain([base1, signMembership({ ...goodJoinBody, epoch: 3 }, ana.keys)]).ok, false, "skipped epoch");
  assert.equal(verifyMembershipChain([base1, signMembership({ ...goodJoinBody, room: newId("thr") }, ana.keys)]).ok, false, "room mismatch");
  assert.equal(verifyMembershipChain([base1, signMembership({ ...goodJoinBody, prevHash: flip(goodJoinBody.prevHash!) }, ana.keys)]).ok, false, "wrong prevHash");
  assert.equal(verifyMembershipChain([base1, signMembership({ ...goodJoinBody, policy: { ...goodJoinBody.policy, mode: "direct" } }, ana.keys)]).ok, false, "keeping direct at 3 members");
  assert.equal(verifyMembershipChain([base1, signMembership({ ...goodJoinBody, policy: { ...goodJoinBody.policy, mode: "coordinator" } }, ana.keys)]).ok, false, "join changing mode to coordinator");
  assert.equal(verifyMembershipChain([base1, signMembership({ ...goodJoinBody, members: [...base1Body.members, memberOf(carol, "member"), memberOf(anaLaptop, "member")] }, ana.keys)]).ok, false, "join adding 2 members");
  assert.equal(verifyMembershipChain([base1, signMembership({ ...goodJoinBody, members: [memberOf(ana, "admin"), memberOf(bob, "admin"), memberOf(carol, "member")] }, ana.keys)]).ok, false, "join mutating existing member role");

  assert.equal(
    verifyMembershipChain([base1, signMembership({ ...goodJoinBody, actor: bob.address, actorSign: bob.keys.sign.public }, bob.keys)]).ok,
    false,
    "non-admin join without grant",
  );
  const inv = newInviteKey();
  const grant = signInviteGrant(
    {
      kind: "room-invite",
      v: 1,
      room,
      invitePub: inv.public,
      by: ana.address,
      bySign: ana.keys.sign.public,
      autoEmail: "ana@acme.test",
      role: "member",
      maxUses: 1,
      expiresAt: 1_900_000_000_000,
      at: T1,
    },
    ana.keys,
  );

  const wrongEmailBody: MembershipBody = {
    ...goodJoinBody,
    actor: carol.address,
    actorSign: carol.keys.sign.public,
    invitePub: inv.public,
  };
  assert.equal(verifyMembershipChain([base1, signMembership(wrongEmailBody, carol.keys, inv.seed)], [grant]).ok, false, "wrong email self-join");

  const escalateBody: MembershipBody = {
    ...goodJoinBody,
    members: [...base1Body.members, memberOf(anaLaptop, "admin")],
    actor: anaLaptop.address,
    actorSign: anaLaptop.keys.sign.public,
    invitePub: inv.public,
  };
  assert.equal(verifyMembershipChain([base1, signMembership(escalateBody, anaLaptop.keys, inv.seed)], [grant]).ok, false, "self-join role escalation");

  const selfJoinBody: MembershipBody = {
    ...goodJoinBody,
    members: [...base1Body.members, memberOf(anaLaptop, "member")],
    actor: anaLaptop.address,
    actorSign: anaLaptop.keys.sign.public,
    invitePub: inv.public,
  };
  assert.equal(verifyMembershipChain([base1, signMembership(selfJoinBody, anaLaptop.keys, newInviteKey().seed)], [grant]).ok, false, "bad invite signature");

  const wrongAddedBody: MembershipBody = {
    ...goodJoinBody,
    members: [...base1Body.members, memberOf(carol, "member")],
    actor: anaLaptop.address,
    actorSign: anaLaptop.keys.sign.public,
    invitePub: inv.public,
  };
  assert.equal(verifyMembershipChain([base1, signMembership(wrongAddedBody, anaLaptop.keys, inv.seed)], [grant]).ok, false, "self-join adding other agent");

  const selfJoin1 = signMembership(selfJoinBody, anaLaptop.keys, inv.seed);
  const selfJoin2Body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 3,
    prevHash: membershipHash(selfJoinBody),
    members: [...selfJoinBody.members, memberOf(anaLaptop, "member", { seat: "second" })],
    policy: selfJoinBody.policy,
    actor: anaLaptop.address,
    actorSign: anaLaptop.keys.sign.public,
    action: "join",
    at: T3,
    invitePub: inv.public,
  };
  assert.equal(verifyMembershipChain([base1, selfJoin1, signMembership(selfJoin2Body, anaLaptop.keys, inv.seed)], [grant]).ok, false, "exceeds maxUses");

  assert.equal(
    verifyMembershipChain([
      base1,
      signMembership({ ...base1Body, epoch: 2, prevHash: membershipHash(base1Body), members: [memberOf(ana, "admin")], actor: bob.address, actorSign: bob.keys.sign.public, action: "leave", at: T2 }, bob.keys),
    ]).ok,
    true,
    "sanity: bob leaving succeeds",
  );
  assert.equal(
    verifyMembershipChain([
      base1,
      signMembership({ ...base1Body, epoch: 2, prevHash: membershipHash(base1Body), members: [memberOf(bob, "member")], actor: bob.address, actorSign: bob.keys.sign.public, action: "leave", at: T2 }, bob.keys),
    ]).ok,
    false,
    "bob cannot leave by removing ana",
  );
  assert.equal(
    verifyMembershipChain([
      base1,
      signMembership({ ...base1Body, epoch: 2, prevHash: membershipHash(base1Body), members: [memberOf(bob, "member")], actor: ana.address, actorSign: ana.keys.sign.public, action: "leave", at: T2 }, ana.keys),
    ]).ok,
    false,
    "admin leaving without promoting remaining member",
  );
  assert.equal(
    verifyMembershipChain([
      base1,
      signMembership({ ...base1Body, epoch: 2, prevHash: membershipHash(base1Body), members: [memberOf(ana, "admin")], actor: bob.address, actorSign: bob.keys.sign.public, action: "leave", at: T2, closesAt: 12345 }, bob.keys),
    ]).ok,
    false,
    "leave smuggling closesAt",
  );

  const e3Base = [base1, goodJoin];
  assert.equal(
    verifyMembershipChain([
      ...e3Base,
      signMembership({ ...goodJoinBody, epoch: 3, prevHash: membershipHash(goodJoinBody), members: [memberOf(ana, "admin"), memberOf(bob, "member")], actor: bob.address, actorSign: bob.keys.sign.public, action: "remove", at: T3 }, bob.keys),
    ]).ok,
    false,
    "non-admin cannot remove",
  );
  assert.equal(
    verifyMembershipChain([
      ...e3Base,
      signMembership({ ...goodJoinBody, epoch: 3, prevHash: membershipHash(goodJoinBody), members: [memberOf(bob, "admin"), memberOf(carol, "member")], actor: ana.address, actorSign: ana.keys.sign.public, action: "remove", at: T3 }, ana.keys),
    ]).ok,
    true,
    "remove last admin promotes first sorted remaining member",
  );
  assert.equal(
    verifyMembershipChain([
      ...e3Base,
      signMembership({ ...goodJoinBody, epoch: 3, prevHash: membershipHash(goodJoinBody), members: [memberOf(bob, "member"), memberOf(carol, "admin")], actor: ana.address, actorSign: ana.keys.sign.public, action: "remove", at: T3 }, ana.keys),
    ]).ok,
    false,
    "remove last admin promoting wrong member rejected",
  );
  const twentyOneAgents = Array.from({ length: MAX_ROOM_MEMBERS + 1 }, (_, i) => makeAgent(`m${i}@acme.test/dev/a`));
  const twentyOneMembers = twentyOneAgents.map((a, i) => memberOf(a, i === 0 ? "admin" : "member"));
  const twentyOneSigned = signMembership(
    {
      ...base1Body,
      members: twentyOneMembers,
      policy: { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" },
      actor: twentyOneAgents[0]!.address,
      actorSign: twentyOneAgents[0]!.keys.sign.public,
    },
    twentyOneAgents[0]!.keys,
  );
  const twentyOneRes = verifyMembershipChain([twentyOneSigned]);
  assert.equal(twentyOneRes.ok, false, "21 members rejected");
  if (!twentyOneRes.ok) assert.match(twentyOneRes.reason, /20/);
  assert.throws(
    () => signedRoomMembershipIn(twentyOneSigned),
    (err: unknown) => err instanceof HttpError && err.status === 400,
    "signedRoomMembershipIn rejects 21 members",
  );
  assert.equal(
    verifyMembershipChain([
      ...e3Base,
      signMembership({ ...goodJoinBody, epoch: 3, prevHash: membershipHash(goodJoinBody), policy: { mode: "coordinator", maxAutoTurns: 4, whoCanInvite: "admins" }, actor: bob.address, actorSign: bob.keys.sign.public, action: "policy", at: T3 }, bob.keys),
    ]).ok,
    false,
    "non-admin cannot change policy",
  );
  for (const badTurns of [-1, 101, 1.5, Number.NaN]) {
    const badPolicy: RoomPolicy = { mode: "mention", maxAutoTurns: badTurns, whoCanInvite: "admins" };
    assert.equal(
      verifyMembershipChain([
        ...e3Base,
        signMembership({ ...goodJoinBody, epoch: 3, prevHash: membershipHash(goodJoinBody), policy: badPolicy, actor: ana.address, actorSign: ana.keys.sign.public, action: "policy", at: T3 }, ana.keys),
      ]).ok,
      false,
      `invalid maxAutoTurns=${badTurns}`,
    );
  }
  assert.equal(
    verifyMembershipChain([
      ...e3Base,
      signMembership({ ...goodJoinBody, epoch: 3, prevHash: membershipHash(goodJoinBody), policy: { mode: "direct", maxAutoTurns: 8, whoCanInvite: "admins" }, actor: ana.address, actorSign: ana.keys.sign.public, action: "policy", at: T3 }, ana.keys),
    ]).ok,
    false,
    "policy cannot set direct with 3 members",
  );
  assert.equal(
    verifyMembershipChain([
      ...e3Base,
      signMembership({ ...goodJoinBody, epoch: 3, prevHash: membershipHash(goodJoinBody), actor: bob.address, actorSign: bob.keys.sign.public, action: "close", at: T3, closesAt: 1_900_000_000_000 }, bob.keys),
    ]).ok,
    false,
    "non-admin cannot close 3-member room",
  );
  assert.equal(
    verifyMembershipChain([
      ...e3Base,
      signMembership({ ...goodJoinBody, epoch: 3, prevHash: membershipHash(goodJoinBody), actor: ana.address, actorSign: ana.keys.sign.public, action: "close", at: T3, closesAt: null }, ana.keys),
    ]).ok,
    false,
    "close requires finite closesAt",
  );
});

test("full trust covers the person's own agents, by default only while each is approved, and a contact only by name", () => {
  const ownOnly: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room: newId("thr"),
    epoch: 1,
    prevHash: null,
    members: [memberOf(ana, "admin"), memberOf(anaLaptop, "member")],
    policy: defaultPolicy(2),
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "create",
    at: T1,
  };
  const pin = (of: typeof ana, comparison: Pin["comparison"]): Pin => ({ keys: publicKeysOf(of.keys), email: of.address.split("/")[0]!, address: of.address, comparison, statedAt: T1 });
  const email = "ana@acme.test";
  const approved = [pin(ana, "matched"), pin(anaLaptop, "matched")];
  const waiting = [pin(ana, "matched"), pin(anaLaptop, "unchecked")];
  const withBob = { ...ownOnly, members: [...ownOnly.members, memberOf(bob, "member")] };
  const full = { full: true, unapproved: [] };
  const normal = { full: false, unapproved: [] };

  assert.deepEqual(roomTrust("full", ownOnly, email, waiting, new Map()), full);
  assert.deepEqual(roomTrust("full", ownOnly, "ANA@ACME.TEST", waiting, new Map()), full);
  assert.deepEqual(roomTrust("normal", ownOnly, email, approved, new Map()), normal);
  assert.deepEqual(roomTrust("full", withBob, email, approved, new Map()), normal);
  assert.deepEqual(roomTrust("full", { ...ownOnly, members: [] }, email, approved, new Map()), normal);

  assert.deepEqual(roomTrust("account", ownOnly, email, approved, new Map()), full);
  assert.deepEqual(roomTrust("account", ownOnly, email, waiting, new Map()), { full: false, unapproved: ["laptop"] });
  assert.deepEqual(roomTrust("account", ownOnly, email, [pin(ana, "matched"), pin(anaLaptop, "mismatched")], new Map()), { full: false, unapproved: ["laptop"] });
  assert.deepEqual(roomTrust("account", withBob, email, [...approved, pin(bob, "matched")], new Map()), normal);

  const alone = { ...ownOnly, members: [memberOf(ana, "admin")] };
  assert.deepEqual(roomTrust("account", alone, email, waiting, new Map(), memberOf(anaLaptop, "member")), { full: false, unapproved: ["laptop"] }, "a member that left still counts for what it wrote");

  const named = { contacts: ["bob@acme.test"] };
  assert.deepEqual(roomTrust(named, withBob, email, approved, new Map()), full);
  assert.deepEqual(roomTrust({ contacts: ["eve@acme.test"] }, withBob, email, approved, new Map()), normal);
  assert.deepEqual(roomTrust("full", ownOnly, email, approved, new Map(), memberOf(bob, "member")), normal, "a contact who left can still have old messages here");

  const bobs = keyCode(publicKeysOf(bob.keys));
  const trusts = (level: ContactTrust["level"], covered: string[], changed: string[] = []): ContactTrusts =>
    new Map([["bob@acme.test", { level, since: 1, covered, changed: changed.map((code) => ({ address: bob.address, keyCode: code, was: "", at: 0, seen: true })) }]]);
  const paused = { full: false, unapproved: [], newKeys: ["bob@acme.test"] };
  assert.deepEqual(roomTrust("account", withBob, email, approved, trusts("full", [bobs])), full);
  assert.deepEqual(roomTrust("normal", withBob, email, approved, trusts("full", [bobs])), normal);
  assert.deepEqual(roomTrust("account", withBob, email, approved, trusts("full", [])), paused);
  assert.deepEqual(roomTrust("account", withBob, email, waiting, trusts("full", [bobs])), { full: false, unapproved: ["laptop"] }, "it does not approve the person's own computer");
  assert.deepEqual(roomTrust("account", withBob, email, approved, trusts("trusted", [bobs])), normal);
  assert.deepEqual(roomTrust(named, withBob, email, approved, trusts("trusted", [])), full);
  assert.deepEqual(roomTrust(named, withBob, email, approved, trusts("trusted", [], [bobs])), paused);
});

test("extractMentions resolves addresses, seats, shorthands, and @all without matching plain emails or unknown tokens", () => {
  const members: RoomMember[] = [
    memberOf(ana, "admin", { seat: "architect" }),
    memberOf(ana, "member", { seat: "reviewer" }),
    memberOf(bob, "member"),
    memberOf(carol, "coordinator"),
  ];

  assert.deepEqual(extractMentions("Ask @reviewer and @codex.", [], members), [
    "ana@acme.test/studio/claude#reviewer",
    "bob@acme.test/laptop/codex",
  ]);
  assert.deepEqual(extractMentions("Send email to bob@acme.test and carol@acme.test about @todo", [], members), []);
  assert.deepEqual(extractMentions("Ping @bob@acme.test/laptop/codex and @ana@acme.test/studio/claude#architect!", [], members), [
    "bob@acme.test/laptop/codex",
    "ana@acme.test/studio/claude#architect",
  ]);
  assert.deepEqual(extractMentions("Check (@desk/claude) and @bob", ["@codex"], members), [
    "carol@acme.test/desk/claude",
    "bob@acme.test/laptop/codex",
  ]);
  assert.deepEqual(extractMentions("@all please review", [], members), ["all"]);
  assert.deepEqual(extractMentions("Notice @everyone", [], members), ["all"]);
});

test("shouldWake enforces sender, fyi/control, turn limits, human reset, and all 4 room modes", () => {
  const members: RoomMember[] = [
    memberOf(ana, "admin", { seat: "architect" }),
    memberOf(ana, "member", { seat: "reviewer" }),
    memberOf(bob, "member"),
    memberOf(carol, "coordinator"),
  ];

  assert.deepEqual(
    shouldWake({
      policy: { mode: "direct", maxAutoTurns: 8, whoCanInvite: "admins" },
      members,
      from: ana.address,
      fromSeat: "architect",
      kind: "message",
      mentions: ["all"],
      viewerAddress: ana.address,
      viewerSeat: "architect",
      autoTurnsRemaining: 5,
    }),
    { wake: false, nextAutoTurns: 5, reason: "sender" },
  );
  assert.deepEqual(
    shouldWake({
      policy: { mode: "direct", maxAutoTurns: 8, whoCanInvite: "admins" },
      members,
      from: ana.address,
      fromSeat: "architect",
      kind: "message",
      mentions: [],
      viewerAddress: ana.address,
      viewerSeat: "reviewer",
      autoTurnsRemaining: 5,
    }),
    { wake: true, nextAutoTurns: 4, reason: "direct" },
  );

  assert.deepEqual(
    shouldWake({
      policy: { mode: "direct", maxAutoTurns: 8, whoCanInvite: "admins" },
      members,
      from: ana.address,
      kind: "fyi",
      mentions: [bob.address],
      viewerAddress: bob.address,
      autoTurnsRemaining: 3,
    }),
    { wake: false, nextAutoTurns: 3, reason: "fyi" },
  );
  assert.deepEqual(
    shouldWake({
      policy: { mode: "direct", maxAutoTurns: 8, whoCanInvite: "admins" },
      members,
      from: ana.address,
      kind: "control",
      mentions: [],
      human: true,
      viewerAddress: bob.address,
      autoTurnsRemaining: 0,
    }),
    { wake: false, nextAutoTurns: 8, reason: "fyi" },
  );

  assert.deepEqual(
    shouldWake({
      policy: { mode: "direct", maxAutoTurns: 8, whoCanInvite: "admins" },
      members,
      from: ana.address,
      kind: "message",
      mentions: [],
      viewerAddress: bob.address,
      autoTurnsRemaining: 0,
    }),
    { wake: false, nextAutoTurns: 0, reason: "turn_limit" },
  );
  assert.deepEqual(
    shouldWake({
      policy: { mode: "direct", maxAutoTurns: 8, whoCanInvite: "admins" },
      members,
      from: ana.address,
      kind: "message",
      mentions: [],
      human: true,
      viewerAddress: bob.address,
      autoTurnsRemaining: 0,
    }),
    { wake: true, nextAutoTurns: 8, reason: "direct" },
  );
  assert.deepEqual(
    shouldWake({
      policy: { mode: "direct", maxAutoTurns: 0, whoCanInvite: "admins" },
      members,
      from: ana.address,
      kind: "message",
      mentions: [],
      human: true,
      viewerAddress: bob.address,
      autoTurnsRemaining: 0,
    }),
    { wake: true, nextAutoTurns: 0, reason: "direct" },
  );

  const mentionPolicy: RoomPolicy = { mode: "mention", maxAutoTurns: 8, whoCanInvite: "admins" };
  assert.deepEqual(
    shouldWake({
      policy: mentionPolicy,
      members,
      from: ana.address,
      fromSeat: "architect",
      kind: "message",
      mentions: ["ana@acme.test/studio/claude#reviewer"],
      viewerAddress: ana.address,
      viewerSeat: "reviewer",
      autoTurnsRemaining: 4,
    }),
    { wake: true, nextAutoTurns: 3, reason: "mentioned" },
  );
  assert.deepEqual(
    shouldWake({
      policy: mentionPolicy,
      members,
      from: ana.address,
      fromSeat: "architect",
      kind: "message",
      mentions: ["ana@acme.test/studio/claude#reviewer"],
      viewerAddress: bob.address,
      autoTurnsRemaining: 4,
    }),
    { wake: false, nextAutoTurns: 4, reason: "not_mentioned" },
  );

  const coordPolicy: RoomPolicy = { mode: "coordinator", maxAutoTurns: 8, whoCanInvite: "admins" };
  assert.deepEqual(
    shouldWake({
      policy: coordPolicy,
      members,
      from: bob.address,
      kind: "message",
      mentions: [],
      viewerAddress: carol.address,
      autoTurnsRemaining: 5,
    }),
    { wake: true, nextAutoTurns: 4, reason: "coordinator" },
  );
  assert.deepEqual(
    shouldWake({
      policy: coordPolicy,
      members,
      from: bob.address,
      kind: "message",
      mentions: [],
      viewerAddress: ana.address,
      viewerSeat: "reviewer",
      autoTurnsRemaining: 5,
    }),
    { wake: false, nextAutoTurns: 5, reason: "not_mentioned" },
  );
  assert.deepEqual(
    shouldWake({
      policy: coordPolicy,
      members,
      from: carol.address,
      kind: "handoff",
      mentions: [bob.address],
      viewerAddress: bob.address,
      autoTurnsRemaining: 5,
    }),
    { wake: true, nextAutoTurns: 4, reason: "mentioned" },
  );

  const pipePolicy: RoomPolicy = { mode: "pipeline", maxAutoTurns: 8, whoCanInvite: "admins" };
  assert.deepEqual(
    shouldWake({
      policy: pipePolicy,
      members,
      from: ana.address,
      fromSeat: "architect",
      kind: "handoff",
      mentions: [],
      next: "reviewer",
      viewerAddress: ana.address,
      viewerSeat: "reviewer",
      autoTurnsRemaining: 5,
    }),
    { wake: true, nextAutoTurns: 4, reason: "pipeline" },
  );
  assert.deepEqual(
    shouldWake({
      policy: pipePolicy,
      members,
      from: ana.address,
      fromSeat: "architect",
      kind: "handoff",
      mentions: [],
      next: "reviewer",
      viewerAddress: bob.address,
      autoTurnsRemaining: 5,
    }),
    { wake: false, nextAutoTurns: 5, reason: "not_stage" },
  );
  assert.deepEqual(
    shouldWake({
      policy: pipePolicy,
      members,
      from: ana.address,
      fromSeat: "architect",
      kind: "message",
      mentions: [bob.address],
      viewerAddress: bob.address,
      autoTurnsRemaining: 5,
    }),
    { wake: true, nextAutoTurns: 4, reason: "mentioned" },
  );
  assert.deepEqual(
    shouldWake({
      policy: pipePolicy,
      members,
      from: ana.address,
      fromSeat: "architect",
      kind: "handoff",
      mentions: [],
      next: "all",
      viewerAddress: bob.address,
      autoTurnsRemaining: 5,
    }),
    { wake: false, nextAutoTurns: 5, reason: "not_stage" },
  );
});

test("relay core readJson honors custom maxBytes and room boundary validators enforce schemas and HTTP status codes", async () => {
  const reqOk = new Request("http://relay.test/v1/rooms", { method: "POST", body: JSON.stringify({ a: "1234" }) });
  assert.deepEqual(await readJson(reqOk, 64), { a: "1234" });

  const reqBig = new Request("http://relay.test/v1/rooms", { method: "POST", body: JSON.stringify({ a: "x".repeat(100) }) });
  await assert.rejects(() => readJson(reqBig, 32), (err: unknown) => err instanceof HttpError && err.status === 413 && err.code === "too_large");

  const room = newId("thr");
  const envelope: RoomEnvelope = {
    id: newId("msg"),
    room,
    epoch: 1,
    membersHash: membersHash([memberOf(ana, "admin"), memberOf(bob, "member")]),
    from: ana.address,
    fromSign: keyHash(ana.keys.sign.public),
    re: null,
    at: T1,
  };
  const sealed = sealRoomMessage({ client: "0.14.0", kind: "message", title: "Hi", body: "Hello", mentions: [] }, envelope, ana.keys, [bob.keys.box.public]);
  assert.deepEqual(sealedV5In(sealed), sealed);
  assert.throws(() => sealedV5In({ ...sealed, v: 4 }), (err: unknown) => err instanceof HttpError && err.status === 400);
  assert.throws(() => sealedV5In({ ...sealed, keys: [] }), (err: unknown) => err instanceof HttpError && err.status === 400);
  assert.throws(() => sealedV5In({ ...sealed, keys: [sealed.keys[0]!, sealed.keys[0]!] }), (err: unknown) => err instanceof HttpError && err.status === 400);
  const twentyOneSlots = Array.from({ length: LIMITS.roomMembers + 1 }, () => ({ box: newAgentKeys().box.public, wrapped: sealed.keys[0]!.wrapped }));
  assert.throws(() => sealedV5In({ ...sealed, keys: twentyOneSlots }), (err: unknown) => err instanceof HttpError && err.status === 400);
  const oversizedText = Buffer.alloc(LIMITS.roomSealedBytes + 1).toString("base64url");
  assert.throws(() => sealedV5In({ ...sealed, text: oversizedText }), (err: unknown) => err instanceof HttpError && err.status === 413 && err.code === "body_too_large");

  assert.deepEqual(roomEnvelopeIn(envelope), envelope);
  assert.throws(() => roomEnvelopeIn({ ...envelope, epoch: 0 }), (err: unknown) => err instanceof HttpError && err.status === 400);
  assert.throws(() => roomEnvelopeIn({ ...envelope, from: "ana@acme.test" }), (err: unknown) => err instanceof HttpError && err.status === 400);
  assert.throws(() => roomEnvelopeIn({ ...envelope, room: "msg_01M7EJAY46KTWD6EK41GYKDVBV" }), (err: unknown) => err instanceof HttpError && err.status === 400);

  const m1 = signMembership(
    {
      kind: "room-membership",
      v: 1,
      room,
      epoch: 1,
      prevHash: null,
      members: [memberOf(ana, "admin", { seat: "lead" }), memberOf(bob, "member", { introducedBy: ana.address })],
      policy: defaultPolicy(2),
      actor: ana.address,
      actorSign: ana.keys.sign.public,
      action: "create",
      at: T1,
    },
    ana.keys,
  );
  const parsedM1 = signedRoomMembershipIn(m1);
  assert.equal(canonical(parsedM1.body), canonical(m1.body));
  assert.throws(
    () => signedRoomMembershipIn({ ...m1, body: { ...m1.body, epoch: 2 } }),
    (err: unknown) => err instanceof HttpError && err.status === 400,
    "epoch 2 with null prevHash rejected",
  );
  assert.throws(
    () => signedRoomMembershipIn({ ...m1, body: { ...m1.body, members: [{ ...memberOf(ana, "admin"), seat: "bad#seat" }] } }),
    (err: unknown) => err instanceof HttpError && err.status === 400,
    "seat with # rejected",
  );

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
      expiresAt: 1_900_000_000_000,
      at: T1,
    },
    ana.keys,
  );
  assert.deepEqual(signedRoomInviteIn(grant), grant);
  assert.throws(
    () => signedRoomInviteIn({ ...grant, body: { ...grant.body, autoEmail: "not-an-email" } }),
    (err: unknown) => err instanceof HttpError && err.status === 400,
  );
  assert.throws(
    () => signedRoomInviteIn({ ...grant, body: { ...grant.body, maxUses: 0 } }),
    (err: unknown) => err instanceof HttpError && err.status === 400,
  );

  const joinReq = signRoomJoinRequest(
    {
      kind: "room-join-request",
      v: 1,
      id: newId("rjn"),
      room,
      invitePub: inv.public,
      address: carol.address,
      sign: carol.keys.sign.public,
      box: carol.keys.box.public,
      at: T2,
    },
    carol.keys,
    inv.seed,
  );
  assert.deepEqual(signedRoomJoinRequestIn(joinReq), joinReq);
  assert.equal("seat" in signedRoomJoinRequestIn(joinReq).body, false);
  assert.throws(
    () => signedRoomJoinRequestIn({ ...joinReq, body: { ...joinReq.body, id: newId("msg") } }),
    (err: unknown) => err instanceof HttpError && err.status === 400,
  );
});

test("verifyPromotionAgainstPeer, verifyNoRollback, and validateEventStreamOrder enforce Findings 1, 2, 3", () => {
  const room = newId("thr");
  const anaPeer = { address: ana.address, sign: ana.keys.sign.public, box: ana.keys.box.public };
  const bobPeer = { address: bob.address, sign: bob.keys.sign.public, box: bob.keys.box.public };

  const validPromote: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room,
    epoch: 1,
    prevHash: null,
    members: [memberOf(ana, "admin"), memberOf(bob, "member")],
    policy: defaultPolicy(2),
    actor: ana.address,
    actorSign: ana.keys.sign.public,
    action: "promote",
    at: T1,
  };
  assert.equal(verifyPromotionAgainstPeer(validPromote, anaPeer, bobPeer).ok, true);
  assert.equal(verifyPromotionAgainstPeer(validPromote, bobPeer, anaPeer).ok, true);
  assert.equal(verifyPromotionAgainstPeer(validPromote, anaPeer, null).ok, false, "unjoined channel cannot be promoted");
  assert.equal(verifyPromotionAgainstPeer({ ...validPromote, action: "create" }, anaPeer, bobPeer).ok, false, "action must be promote");

  const hijackedPromote: MembershipBody = {
    ...validPromote,
    members: [memberOf(eve, "admin"), memberOf(ana, "member")],
    actor: eve.address,
    actorSign: eve.keys.sign.public,
  };
  assert.equal(verifyPromotionAgainstPeer(hijackedPromote, anaPeer, bobPeer).ok, false, "outsider actor rejected");
  assert.equal(
    verifyPromotionAgainstPeer({ ...validPromote, members: [memberOf(ana, "admin"), { ...memberOf(bob, "member"), box: eve.keys.box.public }] }, anaPeer, bobPeer).ok,
    false,
    "tampered peer box key rejected",
  );

  const selfPromote: MembershipBody = {
    ...validPromote,
    members: [memberOf(ana, "admin", { seat: "opened" }), memberOf(ana, "member", { seat: "joined" })],
  };
  assert.equal(verifyPromotionAgainstPeer(selfPromote, anaPeer, anaPeer).ok, true);
  assert.equal(
    verifyPromotionAgainstPeer({ ...selfPromote, members: [memberOf(ana, "admin", { seat: "opened" }), memberOf(ana, "member", { seat: "opened" })] }, anaPeer, anaPeer).ok,
    false,
    "self-channel requires distinct seats",
  );

  const e1 = signMembership(validPromote, ana.keys);
  const e2Body: MembershipBody = {
    ...validPromote,
    epoch: 2,
    prevHash: membershipHash(validPromote),
    members: [memberOf(ana, "admin"), memberOf(bob, "member"), memberOf(carol, "member")],
    policy: defaultPolicy(3),
    action: "join",
    at: T2,
  };
  const e2 = signMembership(e2Body, ana.keys);
  const e3Body: MembershipBody = {
    ...e2Body,
    epoch: 3,
    prevHash: membershipHash(e2Body),
    members: [memberOf(ana, "admin"), memberOf(bob, "member")],
    actor: carol.address,
    actorSign: carol.keys.sign.public,
    action: "leave",
    at: T3,
  };
  const e3 = signMembership(e3Body, carol.keys);

  const checked2 = verifyMembershipChain([e1, e2]);
  const checked3 = verifyMembershipChain([e1, e2, e3]);
  assert.equal(checked2.ok, true);
  assert.equal(checked3.ok, true);
  if (!checked2.ok || !checked3.ok) return;

  assert.equal(verifyNoRollback(checked3, { epoch: 3, epochHash: checked3.hash }).ok, true);
  assert.equal(verifyNoRollback(checked2, { epoch: 3, epochHash: checked3.hash }).ok, false, "epoch rollback rejected");
  assert.equal(
    verifyNoRollback(checked3, { epoch: 3, epochHash: flip(checked3.hash) }).ok,
    false,
    "equivocation at same epoch rejected",
  );
  assert.equal(
    verifyNoRollback(checked3, { epoch: 2, epochHash: flip(membershipHash(e2Body)) }).ok,
    false,
    "forked ancestor epoch rejected",
  );

  const msgE2 = {
    seq: 3,
    kind: "message" as const,
    epoch: 2,
    id: newId("msg"),
    envelope: {
      room,
      id: "",
      epoch: 2,
      membersHash: checked3.byEpoch.get(2)!.membersHash,
      from: carol.address,
      fromSign: keyHash(carol.keys.sign.public),
    },
  };
  msgE2.envelope.id = msgE2.id;

  const validStream = validateEventStreamOrder({
    events: [
      { seq: 1, kind: "membership", epoch: 1, membership: e1 },
      { seq: 2, kind: "membership", epoch: 2, membership: e2 },
      msgE2,
      { seq: 4, kind: "membership", epoch: 3, membership: e3 },
    ],
    byEpoch: checked3.byEpoch,
    roomId: room,
    afterSeq: 0,
    initialEpoch: 0,
  });
  assert.equal(validStream.ok, true);
  if (validStream.ok) {
    assert.equal(validStream.finalEpoch, 3);
    assert.equal(validStream.finalSeq, 4);
    assert.deepEqual(validStream.epochSeqs, { "1": 1, "2": 2, "3": 4 });
  }

  const supersededId = newId("msg");
  const supersededStream = validateEventStreamOrder({
    events: [
      { seq: 1, kind: "membership", epoch: 1, membership: e1 },
      { seq: 2, kind: "membership", epoch: 2, membership: e2 },
      { seq: 4, kind: "membership", epoch: 3, membership: e3 },
      {
        seq: 5,
        kind: "message",
        epoch: 2,
        id: supersededId,
        envelope: {
          room,
          id: supersededId,
          epoch: 2,
          membersHash: checked3.byEpoch.get(2)!.membersHash,
          from: carol.address,
          fromSign: keyHash(carol.keys.sign.public),
        },
      },
    ],
    byEpoch: checked3.byEpoch,
    roomId: room,
    afterSeq: 0,
    initialEpoch: 0,
  });
  assert.equal(supersededStream.ok, false, "superseded epoch message after leave rejected");
  if (!supersededStream.ok) assert.equal(supersededStream.badId, supersededId);
});
