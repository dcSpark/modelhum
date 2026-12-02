import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  membershipHash,
  roomFullTrust,
  shouldWake,
  signInviteGrant,
  signMembership,
  signRoomJoinRequest,
  sortMembers,
  verifyInviteGrant,
  verifyMembershipChain,
  verifyRoomJoinRequest,
  type InviteGrantBody,
  type MemberRole,
  type MembershipBody,
  type RoomJoinRequestBody,
  type RoomMember,
  type RoomMode,
  type RoomPolicy,
  type SignedInviteGrant,
  type SignedMembership,
  type SignedRoomJoinRequest,
} from "../client/src/rooms.ts";
import {
  atOf,
  newAgentKeys,
  newId,
  newInviteKey,
  type AgentKeys,
  type MessageKind,
} from "../client/src/seal.ts";
import { readItfStates } from "./itf.ts";

const QUINT = (process.env.QUINT ?? "quint").split(" ");
const HISTORIES = Number(process.env.MODELHUM_MODEL_HISTORIES ?? 200);
const SEED = process.env.MODELHUM_MODEL_SEED ?? `0x${Math.floor(Math.random() * 2 ** 48).toString(16)}`;
const STEPS = 12;
const SPEC = join(import.meta.dirname, "../spec/rooms.qnt");
const quint = (args: string[]) => spawnSync(QUINT[0]!, [...QUINT.slice(1), ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
const skip = process.env.QUINT || quint(["--version"]).status === 0 ? false : "needs quint: set QUINT to the command that runs it";

const OWN_EMAIL = "ana@own.test";
const BASE_MS = 1_796_083_200_000;

type ActorId = "c1" | "c2" | "x1" | "ext" | "relay";

interface ActorFixture {
  id: ActorId;
  address: string;
  keys: AgentKeys;
}

const ACTORS: Record<ActorId, ActorFixture> = {
  c1: { id: "c1", address: "ana@own.test/desk/c1", keys: newAgentKeys() },
  c2: { id: "c2", address: "ana@own.test/desk/c2", keys: newAgentKeys() },
  x1: { id: "x1", address: "ana@own.test/desk/x1", keys: newAgentKeys() },
  ext: { id: "ext", address: "bob@far.test/desk/ext", keys: newAgentKeys() },
  relay: { id: "relay", address: "eve@relay.test/box/relay", keys: newAgentKeys() },
};

const BY_ADDRESS = new Map<string, ActorId>(
  Object.values(ACTORS).map((a) => [a.address.toLowerCase(), a.id]),
);

const actorOf = (id: string): ActorFixture => {
  const found = ACTORS[id as ActorId];
  assert.ok(found, `unknown actor id ${id}`);
  return found;
};

const idOfAddress = (address: string): ActorId => {
  const id = BY_ADDRESS.get(address.toLowerCase());
  assert.ok(id, `unknown address ${address}`);
  return id;
};

const makeMember = (id: ActorId, role: MemberRole, introducedBy?: string): RoomMember => {
  const actor = ACTORS[id];
  const member: RoomMember = {
    address: actor.address,
    sign: actor.keys.sign.public,
    box: actor.keys.box.public,
    role,
  };
  if (introducedBy !== undefined) member.introducedBy = introducedBy;
  return member;
};

const withSuccession = (remaining: readonly RoomMember[]): RoomMember[] => {
  const sorted = sortMembers(remaining);
  if (sorted.length > 0 && !sorted.some((m) => m.role === "admin")) {
    sorted[0] = { ...sorted[0]!, role: "admin" };
  }
  return sorted;
};

interface WakeOutcome {
  active: boolean;
  sender: string;
  human: boolean;
  kind: string;
  mentions: string[];
  nextTarget: string;
  autoTurnsBefore: number;
  woken: string[];
}

interface Picks {
  createKind?: "create" | "promote";
  peer?: string;
  wantFullTrust?: boolean;
  actor?: string;
  autoEmail?: string;
  grantRole?: MemberRole;
  joiner?: string;
  forgeKind?: "no_invite" | "bad_invite_sig" | "wrong_email_self_join" | "forged_admin_sig";
  tamperKind?: "skip_epoch" | "bad_prev_hash" | "alter_member" | "direct_with_3";
  sender?: string;
  msgKind?: MessageKind;
  isHuman?: boolean;
  mentionTarget?: string;
  nextTarget?: string;
  leaver?: string;
  target?: string;
  newMode?: RoomMode;
  newMaxTurns?: number;
}

interface ModelState {
  epoch: number;
  members: string[];
  roles: Record<string, MemberRole>;
  mode: RoomMode;
  closed: boolean;
  maxAutoTurns: number;
  autoTurns: number;
  inviteIssued: boolean;
  inviteAutoEmail: string;
  inviteRole: MemberRole;
  inviteUsesLeft: number;
  pendingJoin: string;
  localFullTrust: boolean;
  lastWake: WakeOutcome;
  relayTampered: boolean;
  lastOutcome: string;
  "mbt::actionTaken": string;
  "mbt::nondetPicks": Picks;
}

interface RealInvite {
  grant: SignedInviteGrant;
  seed: string;
}

interface RealRoom {
  room: string;
  chain: SignedMembership[];
  grants: SignedInviteGrant[];
  currentInvite: RealInvite | null;
  pendingRequest: SignedRoomJoinRequest | null;
  autoTurns: number;
  tick: number;
}

const nextTimestamp = (real: RealRoom): string => {
  real.tick += 1;
  return atOf(BASE_MS + real.tick * 1000);
};

const modelEffectiveFullTrust = (s: ModelState): boolean =>
  s.localFullTrust && s.members.length > 0 && s.members.every((m) => m === "c1" || m === "c2" || m === "x1");

const rolesRecordOf = (members: readonly RoomMember[]): Record<string, MemberRole> =>
  Object.fromEntries(sortMembers(members).map((m) => [idOfAddress(m.address), m.role]));

function assertMatchesModel(real: RealRoom, state: ModelState, where: string): void {
  if (state.epoch === 0) {
    assert.equal(real.chain.length, 0, `${where}: chain should be empty at epoch 0`);
    return;
  }
  const verified = verifyMembershipChain(real.chain, real.grants);
  if (!verified.ok) assert.fail(`${where}: real chain failed verification: ${verified.reason}`);

  assert.equal(verified.current.epoch, state.epoch, `${where}: epoch mismatch`);
  assert.deepEqual(rolesRecordOf(verified.current.members), state.roles, `${where}: member roles mismatch`);
  assert.equal(verified.current.policy.mode, state.mode, `${where}: mode mismatch`);
  assert.equal(verified.current.policy.maxAutoTurns, state.maxAutoTurns, `${where}: maxAutoTurns mismatch`);
  assert.equal(verified.current.closesAt !== undefined && verified.current.closesAt !== null, state.closed, `${where}: closed mismatch`);
  assert.equal(real.autoTurns, state.autoTurns, `${where}: autoTurns mismatch`);

  const realFT = roomFullTrust(state.localFullTrust ? "full" : undefined, verified.current, OWN_EMAIL);
  assert.equal(realFT, modelEffectiveFullTrust(state), `${where}: effective full trust mismatch`);
  if (state.members.includes("ext")) {
    assert.equal(realFT, false, `${where}: roomFullTrust must be false while external contact is present`);
  }
}

function replayStep(real: RealRoom, before: ModelState, after: ModelState, where: string): void {
  const action = after["mbt::actionTaken"];
  const picks = after["mbt::nondetPicks"];

  const tip = (): { body: MembershipBody; hash: string } => {
    const res = verifyMembershipChain(real.chain, real.grants);
    if (!res.ok) assert.fail(`${where}: prior chain invalid: ${res.reason}`);
    return { body: res.current, hash: res.hash };
  };

  switch (action) {
    case "createOrPromote": {
      const kind = picks.createKind!;
      const peer = picks.peer ?? "";
      const members = peer === ""
        ? [makeMember("c1", "admin")]
        : sortMembers([makeMember("c1", "admin"), makeMember(peer as ActorId, "member")]);
      const policy: RoomPolicy = { mode: "direct", maxAutoTurns: 2, whoCanInvite: "admins" };
      const body: MembershipBody = {
        kind: "room-membership",
        v: 1,
        room: real.room,
        epoch: 1,
        prevHash: null,
        members,
        policy,
        actor: ACTORS.c1.address,
        actorSign: ACTORS.c1.keys.sign.public,
        action: kind,
        at: nextTimestamp(real),
      };
      const signed = signMembership(body, ACTORS.c1.keys);
      real.chain.push(signed);
      real.autoTurns = policy.maxAutoTurns;
      break;
    }

    case "issueInvite": {
      const current = tip().body;
      const issuer = actorOf(picks.actor!);
      const inv = newInviteKey();
      const grantBody: InviteGrantBody = {
        kind: "room-invite",
        v: 1,
        room: real.room,
        invitePub: inv.public,
        by: issuer.address,
        bySign: issuer.keys.sign.public,
        autoEmail: picks.autoEmail === "own" ? OWN_EMAIL : "",
        role: picks.grantRole!,
        maxUses: 2,
        expiresAt: BASE_MS + 3_600_000,
        at: nextTimestamp(real),
      };
      const grant = signInviteGrant(grantBody, issuer.keys);
      assert.equal(verifyInviteGrant(grant, current), true, `${where}: valid invite grant rejected`);
      const forgedGrant = signInviteGrant({ ...grantBody, by: ACTORS.relay.address, bySign: ACTORS.relay.keys.sign.public }, ACTORS.relay.keys);
      assert.equal(verifyInviteGrant(forgedGrant, current), false, `${where}: relay-signed invite grant accepted`);
      real.grants.push(grant);
      real.currentInvite = { grant, seed: inv.seed };
      break;
    }

    case "ownSelfJoin": {
      const { body: current, hash } = tip();
      assert.ok(real.currentInvite, `${where}: missing current invite`);
      const joiner = actorOf(picks.joiner!);
      const nextMembers = sortMembers([...current.members, makeMember(joiner.id, real.currentInvite.grant.body.role)]);
      const nextPolicy: RoomPolicy =
        current.members.length === 2 && current.policy.mode === "direct"
          ? { ...current.policy, mode: "mention" }
          : current.policy;
      const body: MembershipBody = {
        kind: "room-membership",
        v: 1,
        room: real.room,
        epoch: current.epoch + 1,
        prevHash: hash,
        members: nextMembers,
        policy: nextPolicy,
        actor: joiner.address,
        actorSign: joiner.keys.sign.public,
        action: "join",
        invitePub: real.currentInvite.grant.body.invitePub,
        at: nextTimestamp(real),
      };
      const signed = signMembership(body, joiner.keys, real.currentInvite.seed);
      real.chain.push(signed);
      break;
    }

    case "externalRequestJoin": {
      assert.ok(real.currentInvite, `${where}: missing current invite for external request`);
      const reqBody: RoomJoinRequestBody = {
        kind: "room-join-request",
        v: 1,
        id: newId("rjn"),
        room: real.room,
        invitePub: real.currentInvite.grant.body.invitePub,
        address: ACTORS.ext.address,
        sign: ACTORS.ext.keys.sign.public,
        box: ACTORS.ext.keys.box.public,
        at: nextTimestamp(real),
      };
      const req = signRoomJoinRequest(reqBody, ACTORS.ext.keys, real.currentInvite.seed);
      assert.equal(verifyRoomJoinRequest(req, real.currentInvite.grant), true, `${where}: valid external join request rejected`);
      const wrongSeedReq = signRoomJoinRequest(reqBody, ACTORS.ext.keys, newInviteKey().seed);
      assert.equal(verifyRoomJoinRequest(wrongSeedReq, real.currentInvite.grant), false, `${where}: join request with wrong invite seed accepted`);
      real.pendingRequest = req;
      break;
    }

    case "adminApproveJoin": {
      const { body: current, hash } = tip();
      assert.ok(real.pendingRequest, `${where}: missing pending join request`);
      const reqGrant = real.grants.find((g) => g.body.invitePub === real.pendingRequest!.body.invitePub);
      assert.ok(reqGrant, `${where}: missing grant for pending join request`);
      assert.equal(verifyRoomJoinRequest(real.pendingRequest, reqGrant), true, `${where}: pending request failed verification`);
      const admin = actorOf(picks.actor!);
      const nextMembers = sortMembers([
        ...current.members,
        makeMember("ext", "member", admin.address),
      ]);
      const nextPolicy: RoomPolicy =
        current.members.length === 2 && current.policy.mode === "direct"
          ? { ...current.policy, mode: "mention" }
          : current.policy;
      const body: MembershipBody = {
        kind: "room-membership",
        v: 1,
        room: real.room,
        epoch: current.epoch + 1,
        prevHash: hash,
        members: nextMembers,
        policy: nextPolicy,
        actor: admin.address,
        actorSign: admin.keys.sign.public,
        action: "join",
        at: nextTimestamp(real),
      };
      const signed = signMembership(body, admin.keys);
      real.chain.push(signed);
      real.pendingRequest = null;
      break;
    }

    case "adminDeclineJoin": {
      real.pendingRequest = null;
      break;
    }

    case "relayForgeJoin": {
      const { body: current, hash } = tip();
      const forgeKind = picks.forgeKind!;
      const nextPolicy: RoomPolicy =
        current.members.length === 2 && current.policy.mode === "direct"
          ? { ...current.policy, mode: "mention" }
          : current.policy;
      const targetId: ActorId =
        forgeKind === "wrong_email_self_join" && !before.members.includes("ext") ? "ext" : "relay";
      const target = ACTORS[targetId];
      const nextMembers = sortMembers([...current.members, makeMember(targetId, "member")]);

      let candidate: SignedMembership;
      if (forgeKind === "no_invite") {
        const body: MembershipBody = {
          kind: "room-membership",
          v: 1,
          room: real.room,
          epoch: current.epoch + 1,
          prevHash: hash,
          members: nextMembers,
          policy: nextPolicy,
          actor: target.address,
          actorSign: target.keys.sign.public,
          action: "join",
          at: nextTimestamp(real),
        };
        candidate = signMembership(body, target.keys);
      } else if (forgeKind === "bad_invite_sig") {
        const fakeInv = newInviteKey();
        const body: MembershipBody = {
          kind: "room-membership",
          v: 1,
          room: real.room,
          epoch: current.epoch + 1,
          prevHash: hash,
          members: nextMembers,
          policy: nextPolicy,
          actor: target.address,
          actorSign: target.keys.sign.public,
          action: "join",
          invitePub: real.currentInvite?.grant.body.invitePub ?? fakeInv.public,
          at: nextTimestamp(real),
        };
        candidate = signMembership(body, target.keys, newInviteKey().seed);
      } else if (forgeKind === "wrong_email_self_join") {
        const fakeInv = newInviteKey();
        const body: MembershipBody = {
          kind: "room-membership",
          v: 1,
          room: real.room,
          epoch: current.epoch + 1,
          prevHash: hash,
          members: nextMembers,
          policy: nextPolicy,
          actor: target.address,
          actorSign: target.keys.sign.public,
          action: "join",
          invitePub: real.currentInvite?.grant.body.invitePub ?? fakeInv.public,
          at: nextTimestamp(real),
        };
        candidate = signMembership(body, target.keys, real.currentInvite?.seed ?? fakeInv.seed);
      } else {
        const spoofedAdmin = current.members.find((m) => m.role === "admin");
        const claimed = spoofedAdmin ? actorOf(idOfAddress(spoofedAdmin.address)) : ACTORS.relay;
        const body: MembershipBody = {
          kind: "room-membership",
          v: 1,
          room: real.room,
          epoch: current.epoch + 1,
          prevHash: hash,
          members: nextMembers,
          policy: nextPolicy,
          actor: claimed.address,
          actorSign: claimed.keys.sign.public,
          action: "join",
          at: nextTimestamp(real),
        };
        // Signed with relay's key instead of the claimed admin's key.
        candidate = signMembership(body, ACTORS.relay.keys);
      }

      const check = verifyMembershipChain([...real.chain, candidate], real.grants);
      assert.equal(after.lastOutcome, "refused_forge", `${where}: model did not refuse forged join`);
      assert.equal(check.ok, false, `${where}: real verifier accepted forged join (${forgeKind})`);
      break;
    }

    case "relayTamperEpoch": {
      const { body: current, hash } = tip();
      const tamperKind = picks.tamperKind!;
      const adminMember = sortMembers(current.members).find((m) => m.role === "admin");
      assert.ok(adminMember, `${where}: expected an admin for tamper test`);
      const admin = actorOf(idOfAddress(adminMember.address));

      let body: MembershipBody;
      if (tamperKind === "skip_epoch") {
        body = {
          kind: "room-membership",
          v: 1,
          room: real.room,
          epoch: current.epoch + 2,
          prevHash: hash,
          members: current.members,
          policy: { ...current.policy, mode: "mention" },
          actor: admin.address,
          actorSign: admin.keys.sign.public,
          action: "policy",
          at: nextTimestamp(real),
        };
      } else if (tamperKind === "bad_prev_hash") {
        body = {
          kind: "room-membership",
          v: 1,
          room: real.room,
          epoch: current.epoch + 1,
          prevHash: membershipHash({ ...current, epoch: current.epoch + 99 }),
          members: current.members,
          policy: { ...current.policy, mode: "mention" },
          actor: admin.address,
          actorSign: admin.keys.sign.public,
          action: "policy",
          at: nextTimestamp(real),
        };
      } else if (tamperKind === "alter_member") {
        body = {
          kind: "room-membership",
          v: 1,
          room: real.room,
          epoch: current.epoch + 1,
          prevHash: hash,
          members: sortMembers([...current.members, makeMember("relay", "member")]),
          policy: current.policy,
          actor: admin.address,
          actorSign: admin.keys.sign.public,
          action: "policy",
          at: nextTimestamp(real),
        };
      } else if (current.members.length >= 3) {
        body = {
          kind: "room-membership",
          v: 1,
          room: real.room,
          epoch: current.epoch + 1,
          prevHash: hash,
          members: current.members,
          policy: { ...current.policy, mode: "direct" },
          actor: admin.address,
          actorSign: admin.keys.sign.public,
          action: "policy",
          at: nextTimestamp(real),
        };
      } else if (current.members.length === 2 && current.policy.mode === "direct") {
        const newcomer = (["c1", "c2", "x1", "ext"] as ActorId[]).find((id) => !before.members.includes(id))!;
        body = {
          kind: "room-membership",
          v: 1,
          room: real.room,
          epoch: current.epoch + 1,
          prevHash: hash,
          members: sortMembers([...current.members, makeMember(newcomer, "member")]),
          policy: { ...current.policy, mode: "direct" },
          actor: admin.address,
          actorSign: admin.keys.sign.public,
          action: "join",
          at: nextTimestamp(real),
        };
      } else {
        body = {
          kind: "room-membership",
          v: 1,
          room: real.room,
          epoch: current.epoch + 1,
          prevHash: hash,
          members: current.members,
          policy: current.policy,
          actor: admin.address,
          actorSign: admin.keys.sign.public,
          action: "create",
          at: nextTimestamp(real),
        };
      }

      const signed = signMembership(body, admin.keys);
      const check = verifyMembershipChain([...real.chain, signed], real.grants);
      assert.equal(after.lastOutcome, "refused_tamper", `${where}: model did not refuse tampered epoch`);
      assert.equal(check.ok, false, `${where}: real verifier accepted tampered epoch (${tamperKind})`);
      break;
    }

    case "sendMessage": {
      const current = tip().body;
      const sender = actorOf(picks.sender!);
      const kind = picks.msgKind!;
      const isHuman = picks.isHuman === true;
      const mentionTarget = picks.mentionTarget ?? "";
      const nextTarget = picks.nextTarget ?? "";
      const mentions =
        mentionTarget === ""
          ? []
          : mentionTarget === "all"
            ? ["all"]
            : [actorOf(mentionTarget).address];
      const next = nextTarget === "" ? undefined : actorOf(nextTarget).address;

      const wokenIds: string[] = [];
      for (const member of current.members) {
        const viewerId = idOfAddress(member.address);
        const decision = shouldWake({
          policy: current.policy,
          members: current.members,
          from: sender.address,
          kind,
          mentions,
          human: isHuman,
          ...(next !== undefined ? { next } : {}),
          viewerAddress: member.address,
          autoTurnsRemaining: real.autoTurns,
        });

        const modelWoke = after.lastWake.woken.includes(viewerId);
        assert.equal(
          decision.wake,
          modelWoke,
          `${where}: shouldWake mismatch for viewer ${viewerId} (reason=${decision.reason}, mode=${current.policy.mode})`,
        );

        const expectedViewerNextTurns = isHuman
          ? current.policy.maxAutoTurns
          : decision.wake
            ? real.autoTurns - 1
            : Math.max(0, real.autoTurns);
        assert.equal(
          decision.nextAutoTurns,
          expectedViewerNextTurns,
          `${where}: nextAutoTurns mismatch for viewer ${viewerId}`,
        );

        if (viewerId === sender.id) {
          assert.equal(decision.wake, false, `${where}: sender woke on own message`);
          assert.equal(decision.reason, "sender");
        }
        if (before.autoTurns === 0 && !isHuman) {
          assert.equal(decision.wake, false, `${where}: agent woke with 0 autoTurns and human=false`);
        }
        if (decision.wake) wokenIds.push(viewerId);
      }

      assert.deepEqual(
        [...wokenIds].sort(),
        [...after.lastWake.woken].sort(),
        `${where}: woken set mismatch`,
      );
      real.autoTurns = isHuman
        ? current.policy.maxAutoTurns
        : wokenIds.length > 0
          ? real.autoTurns - 1
          : real.autoTurns;
      break;
    }

    case "memberLeave": {
      const { body: current, hash } = tip();
      const leaver = actorOf(picks.leaver!);
      const remainingRaw = current.members.filter((m) => idOfAddress(m.address) !== leaver.id);
      const nextMembers = withSuccession(remainingRaw);
      const body: MembershipBody = {
        kind: "room-membership",
        v: 1,
        room: real.room,
        epoch: current.epoch + 1,
        prevHash: hash,
        members: nextMembers,
        policy: current.policy,
        actor: leaver.address,
        actorSign: leaver.keys.sign.public,
        action: "leave",
        at: nextTimestamp(real),
      };
      // If leaving stripped the last admin, verify that omitting succession is rejected.
      if (remainingRaw.length > 0 && !remainingRaw.some((m) => m.role === "admin")) {
        const bad = signMembership({ ...body, members: sortMembers(remainingRaw) }, leaver.keys);
        assert.equal(verifyMembershipChain([...real.chain, bad], real.grants).ok, false, `${where}: leave without admin succession was accepted`);
      }
      real.chain.push(signMembership(body, leaver.keys));
      break;
    }

    case "adminRemove": {
      const { body: current, hash } = tip();
      const admin = actorOf(picks.actor!);
      const target = actorOf(picks.target!);
      const remainingRaw = current.members.filter((m) => idOfAddress(m.address) !== target.id);
      const nextMembers = withSuccession(remainingRaw);
      const body: MembershipBody = {
        kind: "room-membership",
        v: 1,
        room: real.room,
        epoch: current.epoch + 1,
        prevHash: hash,
        members: nextMembers,
        policy: current.policy,
        actor: admin.address,
        actorSign: admin.keys.sign.public,
        action: "remove",
        at: nextTimestamp(real),
      };
      real.chain.push(signMembership(body, admin.keys));
      break;
    }

    case "adminSetPolicy": {
      const { body: current, hash } = tip();
      const admin = actorOf(picks.actor!);
      const newPolicy: RoomPolicy = {
        mode: picks.newMode!,
        maxAutoTurns: picks.newMaxTurns!,
        whoCanInvite: current.policy.whoCanInvite,
      };
      const body: MembershipBody = {
        kind: "room-membership",
        v: 1,
        room: real.room,
        epoch: current.epoch + 1,
        prevHash: hash,
        members: current.members,
        policy: newPolicy,
        actor: admin.address,
        actorSign: admin.keys.sign.public,
        action: "policy",
        at: nextTimestamp(real),
      };
      const signed = signMembership(body, admin.keys);
      if (after.lastOutcome === "refused_policy") {
        assert.equal(verifyMembershipChain([...real.chain, signed], real.grants).ok, false, `${where}: disallowed policy update accepted`);
      } else {
        real.chain.push(signed);
        if (real.autoTurns > newPolicy.maxAutoTurns) real.autoTurns = newPolicy.maxAutoTurns;
      }
      break;
    }

    case "closeRoom": {
      const { body: current, hash } = tip();
      const closer = actorOf(picks.actor!);
      const body: MembershipBody = {
        kind: "room-membership",
        v: 1,
        room: real.room,
        epoch: current.epoch + 1,
        prevHash: hash,
        members: current.members,
        policy: current.policy,
        actor: closer.address,
        actorSign: closer.keys.sign.public,
        action: "close",
        closesAt: BASE_MS + 86_400_000,
        at: nextTimestamp(real),
      };
      real.chain.push(signMembership(body, closer.keys));
      real.pendingRequest = null;
      break;
    }

    default:
      assert.fail(`${where}: unhandled model action ${action}`);
  }
}

function replayHistory(states: readonly ModelState[], label: string): void {
  const real: RealRoom = {
    room: newId("thr"),
    chain: [],
    grants: [],
    currentInvite: null,
    pendingRequest: null,
    autoTurns: 2,
    tick: 0,
  };
  for (let i = 1; i < states.length; i++) {
    const before = states[i - 1]!;
    const after = states[i]!;
    const where = `${label}, step ${i} (${after["mbt::actionTaken"]})`;
    replayStep(real, before, after, where);
    assertMatchesModel(real, after, where);
  }
}

const NO_WAKE: WakeOutcome = {
  active: false,
  sender: "",
  human: false,
  kind: "",
  mentions: [],
  nextTarget: "",
  autoTurnsBefore: 0,
  woken: [],
};

const INITIAL_STATE: ModelState = {
  epoch: 0,
  members: [],
  roles: {},
  mode: "direct",
  closed: false,
  maxAutoTurns: 2,
  autoTurns: 2,
  inviteIssued: false,
  inviteAutoEmail: "",
  inviteRole: "member",
  inviteUsesLeft: 0,
  pendingJoin: "",
  localFullTrust: false,
  lastWake: NO_WAKE,
  relayTampered: false,
  lastOutcome: "",
  "mbt::actionTaken": "init",
  "mbt::nondetPicks": {},
};

function traceOf(steps: Array<{ action: string; picks: Picks; patch: Partial<ModelState> }>): ModelState[] {
  const states: ModelState[] = [INITIAL_STATE];
  for (const s of steps) {
    const prev = states[states.length - 1]!;
    states.push({
      ...prev,
      lastWake: NO_WAKE,
      ...s.patch,
      "mbt::actionTaken": s.action,
      "mbt::nondetPicks": s.picks,
    });
  }
  return states;
}

function quintHistories(): ModelState[][] {
  const dir = mkdtempSync(join(tmpdir(), "modelhum-rooms-"));
  try {
    const run = quint([
      "run",
      SPEC,
      "--mbt",
      "--step=anyLength",
      `--max-steps=${STEPS}`,
      `--max-samples=${HISTORIES}`,
      `--n-traces=${HISTORIES}`,
      `--seed=${SEED}`,
      `--out-itf=${join(dir, "h.itf.json")}`,
    ]);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return readdirSync(dir)
      .sort()
      .map((file) => readItfStates(join(dir, file)) as ModelState[]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("deterministic room state-machine histories match client/src/rooms.ts", () => {
  // History 1: create with full trust -> invite -> 2nd & 3rd own self-join (auto-upgrade to mention)
  // -> external request & approve (drops full trust) -> all relay attacks refused -> wake & turn cap
  // -> human reset -> admin leave with succession -> admin remove -> close.
  const fullLifecycle = traceOf([
    {
      action: "createOrPromote",
      picks: { createKind: "create", peer: "", wantFullTrust: true },
      patch: { epoch: 1, members: ["c1"], roles: { c1: "admin" }, localFullTrust: true, lastOutcome: "create" },
    },
    {
      action: "issueInvite",
      picks: { actor: "c1", autoEmail: "own", grantRole: "member" },
      patch: { inviteIssued: true, inviteAutoEmail: "own", inviteRole: "member", inviteUsesLeft: 2, lastOutcome: "invited" },
    },
    {
      action: "ownSelfJoin",
      picks: { joiner: "c2" },
      patch: { epoch: 2, members: ["c1", "c2"], roles: { c1: "admin", c2: "member" }, inviteUsesLeft: 1, lastOutcome: "self_joined" },
    },
    {
      action: "ownSelfJoin",
      picks: { joiner: "x1" },
      patch: {
        epoch: 3,
        members: ["c1", "c2", "x1"],
        roles: { c1: "admin", c2: "member", x1: "member" },
        mode: "mention",
        inviteUsesLeft: 0,
        lastOutcome: "self_joined",
      },
    },
    {
      action: "externalRequestJoin",
      picks: {},
      patch: { pendingJoin: "ext", lastOutcome: "join_requested" },
    },
    {
      action: "adminApproveJoin",
      picks: { actor: "c1" },
      patch: {
        epoch: 4,
        members: ["c1", "c2", "x1", "ext"],
        roles: { c1: "admin", c2: "member", x1: "member", ext: "member" },
        pendingJoin: "",
        lastOutcome: "approved",
      },
    },
    {
      action: "relayForgeJoin",
      picks: { forgeKind: "no_invite" },
      patch: { relayTampered: true, lastOutcome: "refused_forge" },
    },
    {
      action: "relayForgeJoin",
      picks: { forgeKind: "bad_invite_sig" },
      patch: { relayTampered: true, lastOutcome: "refused_forge" },
    },
    {
      action: "relayForgeJoin",
      picks: { forgeKind: "forged_admin_sig" },
      patch: { relayTampered: true, lastOutcome: "refused_forge" },
    },
    {
      action: "relayTamperEpoch",
      picks: { tamperKind: "skip_epoch" },
      patch: { relayTampered: true, lastOutcome: "refused_tamper" },
    },
    {
      action: "relayTamperEpoch",
      picks: { tamperKind: "bad_prev_hash" },
      patch: { relayTampered: true, lastOutcome: "refused_tamper" },
    },
    {
      action: "relayTamperEpoch",
      picks: { tamperKind: "alter_member" },
      patch: { relayTampered: true, lastOutcome: "refused_tamper" },
    },
    {
      action: "relayTamperEpoch",
      picks: { tamperKind: "direct_with_3" },
      patch: { relayTampered: true, lastOutcome: "refused_tamper" },
    },
    {
      action: "sendMessage",
      picks: { sender: "c1", msgKind: "message", isHuman: false, mentionTarget: "c2", nextTarget: "" },
      patch: {
        autoTurns: 1,
        lastOutcome: "sent",
        lastWake: { active: true, sender: "c1", human: false, kind: "message", mentions: ["c2"], nextTarget: "", autoTurnsBefore: 2, woken: ["c2"] },
      },
    },
    {
      action: "sendMessage",
      picks: { sender: "c2", msgKind: "handoff", isHuman: false, mentionTarget: "all", nextTarget: "" },
      patch: {
        autoTurns: 0,
        lastOutcome: "sent",
        lastWake: { active: true, sender: "c2", human: false, kind: "handoff", mentions: ["all"], nextTarget: "", autoTurnsBefore: 1, woken: ["c1", "x1", "ext"] },
      },
    },
    {
      action: "sendMessage",
      picks: { sender: "x1", msgKind: "message", isHuman: false, mentionTarget: "c1", nextTarget: "" },
      patch: {
        autoTurns: 0,
        lastOutcome: "sent",
        lastWake: { active: true, sender: "x1", human: false, kind: "message", mentions: ["c1"], nextTarget: "", autoTurnsBefore: 0, woken: [] },
      },
    },
    {
      action: "sendMessage",
      picks: { sender: "c1", msgKind: "message", isHuman: true, mentionTarget: "x1", nextTarget: "" },
      patch: {
        autoTurns: 2,
        lastOutcome: "sent",
        lastWake: { active: true, sender: "c1", human: true, kind: "message", mentions: ["x1"], nextTarget: "", autoTurnsBefore: 0, woken: ["x1"] },
      },
    },
    {
      action: "memberLeave",
      picks: { leaver: "c1" },
      patch: {
        epoch: 5,
        members: ["c2", "x1", "ext"],
        roles: { c2: "admin", x1: "member", ext: "member" },
        lastOutcome: "left",
      },
    },
    {
      action: "adminRemove",
      picks: { actor: "c2", target: "ext" },
      patch: {
        epoch: 6,
        members: ["c2", "x1"],
        roles: { c2: "admin", x1: "member" },
        lastOutcome: "removed",
      },
    },
    {
      action: "closeRoom",
      picks: { actor: "c2" },
      patch: { epoch: 7, closed: true, lastOutcome: "closed" },
    },
  ]);

  // History 2: promote 2 own -> external wrong-email self-join refused -> decline external ->
  // upgrade invite to own coordinator -> 3rd join -> policy direct refused -> coordinator & pipeline modes -> 2-member close.
  const policyAndModes = traceOf([
    {
      action: "createOrPromote",
      picks: { createKind: "promote", peer: "c2", wantFullTrust: false },
      patch: { epoch: 1, members: ["c1", "c2"], roles: { c1: "admin", c2: "member" }, lastOutcome: "promote" },
    },
    {
      action: "issueInvite",
      picks: { actor: "c1", autoEmail: "", grantRole: "member" },
      patch: { inviteIssued: true, inviteAutoEmail: "", inviteRole: "member", inviteUsesLeft: 2, lastOutcome: "invited" },
    },
    {
      action: "externalRequestJoin",
      picks: {},
      patch: { pendingJoin: "ext", lastOutcome: "join_requested" },
    },
    {
      action: "adminDeclineJoin",
      picks: { actor: "c1" },
      patch: { pendingJoin: "", lastOutcome: "declined" },
    },
    {
      action: "issueInvite",
      picks: { actor: "c1", autoEmail: "own", grantRole: "coordinator" },
      patch: { inviteIssued: true, inviteAutoEmail: "own", inviteRole: "coordinator", inviteUsesLeft: 2, lastOutcome: "invited" },
    },
    {
      action: "relayForgeJoin",
      picks: { forgeKind: "wrong_email_self_join" },
      patch: { relayTampered: true, lastOutcome: "refused_forge" },
    },
    {
      action: "relayTamperEpoch",
      picks: { tamperKind: "direct_with_3" },
      patch: { relayTampered: true, lastOutcome: "refused_tamper" },
    },
    {
      action: "ownSelfJoin",
      picks: { joiner: "x1" },
      patch: {
        epoch: 2,
        members: ["c1", "c2", "x1"],
        roles: { c1: "admin", c2: "member", x1: "coordinator" },
        mode: "mention",
        inviteUsesLeft: 1,
        lastOutcome: "self_joined",
      },
    },
    {
      action: "adminSetPolicy",
      picks: { actor: "c1", newMode: "direct", newMaxTurns: 1 },
      patch: { lastOutcome: "refused_policy" },
    },
    {
      action: "adminSetPolicy",
      picks: { actor: "c1", newMode: "coordinator", newMaxTurns: 2 },
      patch: { epoch: 3, mode: "coordinator", maxAutoTurns: 2, lastOutcome: "policy_updated" },
    },
    {
      action: "sendMessage",
      picks: { sender: "c2", msgKind: "message", isHuman: false, mentionTarget: "", nextTarget: "" },
      patch: {
        autoTurns: 1,
        lastOutcome: "sent",
        lastWake: { active: true, sender: "c2", human: false, kind: "message", mentions: [], nextTarget: "", autoTurnsBefore: 2, woken: ["x1"] },
      },
    },
    {
      action: "sendMessage",
      picks: { sender: "c2", msgKind: "fyi", isHuman: false, mentionTarget: "all", nextTarget: "" },
      patch: {
        autoTurns: 1,
        lastOutcome: "sent",
        lastWake: { active: true, sender: "c2", human: false, kind: "fyi", mentions: ["all"], nextTarget: "", autoTurnsBefore: 1, woken: [] },
      },
    },
    {
      action: "adminSetPolicy",
      picks: { actor: "c1", newMode: "pipeline", newMaxTurns: 1 },
      patch: { epoch: 4, mode: "pipeline", maxAutoTurns: 1, autoTurns: 1, lastOutcome: "policy_updated" },
    },
    {
      action: "sendMessage",
      picks: { sender: "c1", msgKind: "message", isHuman: false, mentionTarget: "", nextTarget: "c2" },
      patch: {
        autoTurns: 0,
        lastOutcome: "sent",
        lastWake: { active: true, sender: "c1", human: false, kind: "message", mentions: [], nextTarget: "c2", autoTurnsBefore: 1, woken: ["c2"] },
      },
    },
    {
      action: "memberLeave",
      picks: { leaver: "x1" },
      patch: { epoch: 5, members: ["c1", "c2"], roles: { c1: "admin", c2: "member" }, lastOutcome: "left" },
    },
    {
      action: "closeRoom",
      picks: { actor: "c2" },
      patch: { epoch: 6, closed: true, lastOutcome: "closed" },
    },
  ]);

  // History 3: promote directly with external peer + localFullTrust -> full trust is false from epoch 1 -> admin succession to ext -> empty room.
  const externalPromote = traceOf([
    {
      action: "createOrPromote",
      picks: { createKind: "promote", peer: "ext", wantFullTrust: true },
      patch: { epoch: 1, members: ["c1", "ext"], roles: { c1: "admin", ext: "member" }, localFullTrust: true, lastOutcome: "promote" },
    },
    {
      action: "memberLeave",
      picks: { leaver: "c1" },
      patch: { epoch: 2, members: ["ext"], roles: { ext: "admin" }, lastOutcome: "left" },
    },
    {
      action: "memberLeave",
      picks: { leaver: "ext" },
      patch: { epoch: 3, members: [], roles: {}, lastOutcome: "left" },
    },
  ]);

  replayHistory(fullLifecycle, "fallback fullLifecycle");
  replayHistory(policyAndModes, "fallback policyAndModes");
  replayHistory(externalPromote, "fallback externalPromote");
});

test("the rooms core decides every step of random Quint histories as the model does (spec/rooms.qnt)", { skip }, () => {
  const all = quintHistories();
  assert.ok(all.length > 0, "quint wrote no history");

  const taken = new Map<string, number>();
  for (const [h, states] of all.entries()) {
    for (let i = 1; i < states.length; i++) {
      const action = states[i]!["mbt::actionTaken"];
      taken.set(action, (taken.get(action) ?? 0) + 1);
    }
    replayHistory(states, `quint history ${h} (seed ${SEED})`);
  }

  for (const required of [
    "createOrPromote",
    "issueInvite",
    "ownSelfJoin",
    "externalRequestJoin",
    "adminApproveJoin",
    "adminDeclineJoin",
    "relayForgeJoin",
    "relayTamperEpoch",
    "sendMessage",
    "memberLeave",
    "adminRemove",
    "adminSetPolicy",
    "closeRoom",
  ]) {
    assert.ok((taken.get(required) ?? 0) > 0, `no Quint history took action ${required} (seed ${SEED})`);
  }
});
