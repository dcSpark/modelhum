import { createHash } from "node:crypto";
import { canonical } from "./join.ts";
import { AT, ed25519Verifies, isKey, MAX_ROOM_MEMBERS, signWith, signWithSeed, type AgentKeys, type MessageKind } from "./seal.ts";
import { emailOf } from "./trust.ts";

export { canonical };

export type RoomMode = "direct" | "mention" | "coordinator" | "pipeline";
export type MemberRole = "admin" | "coordinator" | "member";
export type MembershipAction = "create" | "promote" | "join" | "leave" | "remove" | "policy" | "close";

export interface RoomMember {
  address: string;
  sign: string;
  box: string;
  role: MemberRole;
  introducedBy?: string;
  seat?: string;
}

export interface RoomPolicy {
  mode: RoomMode;
  maxAutoTurns: number;
  whoCanInvite: "admins" | "any_member";
}

export interface MembershipBody {
  kind: "room-membership";
  v: 1;
  room: string;
  epoch: number;
  prevHash: string | null;
  members: RoomMember[];
  policy: RoomPolicy;
  actor: string;
  actorSign: string;
  action: MembershipAction;
  at: string;
  invitePub?: string;
  closesAt?: number | null;
}

export interface SignedMembership {
  body: MembershipBody;
  signature: string;
  inviteSignature?: string;
}

export interface InviteGrantBody {
  kind: "room-invite";
  v: 1;
  room: string;
  invitePub: string;
  by: string;
  bySign: string;
  autoEmail: string;
  role: MemberRole;
  maxUses: number;
  expiresAt: number;
  at: string;
}

export interface SignedInviteGrant {
  body: InviteGrantBody;
  signature: string;
}

export interface RoomJoinRequestBody {
  kind: "room-join-request";
  v: 1;
  id: string;
  room: string;
  invitePub: string;
  address: string;
  sign: string;
  box: string;
  seat?: string;
  at: string;
}

export interface SignedRoomJoinRequest {
  body: RoomJoinRequestBody;
  signature: string;
  inviteSignature: string;
}

export type MembershipChainResult =
  | { ok: true; current: MembershipBody; hash: string; byEpoch: Map<number, { body: MembershipBody; membersHash: string }> }
  | { ok: false; reason: string };

export type WakeReason =
  | "sender"
  | "fyi"
  | "turn_limit"
  | "direct"
  | "mentioned"
  | "not_mentioned"
  | "coordinator"
  | "pipeline"
  | "not_stage";

const THREAD_ID = /^thr_[0-9A-HJKMNP-TV-Z]{26}$/;
export const ROOM_JOIN_ID = /^rjn_[0-9A-HJKMNP-TV-Z]{26}$/;
const FULL_ADDRESS = /^[a-z0-9._+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?){2}$/;
const ROOM_MODES = new Set<string>(["direct", "mention", "coordinator", "pipeline"]);
const MEMBER_ROLES = new Set<string>(["admin", "coordinator", "member"]);
const MEMBERSHIP_ACTIONS = new Set<string>(["create", "promote", "join", "leave", "remove", "policy", "close"]);
const MENTION_RE = /(?<![A-Za-z0-9._+@-])@([A-Za-z0-9._+-]+(?:@[A-Za-z0-9.-]+)?(?:\/[A-Za-z0-9-]+){0,2}(?:#[A-Za-z0-9._-]+)?)/g;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFullAddress = (v: unknown): v is string => typeof v === "string" && FULL_ADDRESS.test(v.toLowerCase());
const isSeat = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64 && !/[\r\n#]/.test(v);
const isRole = (v: unknown): v is MemberRole => typeof v === "string" && MEMBER_ROLES.has(v);

export const memberKey = (member: Pick<RoomMember, "address" | "seat">): string =>
  `${member.address.toLowerCase()}#${member.seat ?? ""}`;

export function sortMembers(members: readonly RoomMember[]): RoomMember[] {
  return [...members].sort((a, b) => cmp(memberKey(a), memberKey(b)) || cmp(a.sign, b.sign) || cmp(a.box, b.box));
}

export function membersHash(members: readonly RoomMember[]): string {
  const normalized = sortMembers(members).map((m) => ({
    address: m.address.toLowerCase(),
    box: m.box,
    seat: m.seat ?? "",
    sign: m.sign,
  }));
  return createHash("sha256").update(canonical(normalized), "utf8").digest("base64url");
}

export function membershipHash(body: MembershipBody): string {
  return createHash("sha256").update(canonical(body), "utf8").digest("base64url");
}

export function defaultPolicy(memberCount: number, requestedMode?: RoomMode): RoomPolicy {
  return {
    mode: requestedMode ?? (memberCount <= 2 ? "direct" : "mention"),
    maxAutoTurns: 8,
    whoCanInvite: "admins",
  };
}

export function signMembership(body: MembershipBody, actorKeys: AgentKeys, inviteSeed?: string): SignedMembership {
  const bytes = Buffer.from(canonical(body), "utf8");
  const signature = signWith(actorKeys, bytes);
  if (inviteSeed !== undefined) return { body, signature, inviteSignature: signWithSeed(inviteSeed, bytes) };
  return { body, signature };
}

export function signInviteGrant(body: InviteGrantBody, adminKeys: AgentKeys): SignedInviteGrant {
  return { body, signature: signWith(adminKeys, Buffer.from(canonical(body), "utf8")) };
}

export function verifyInviteGrant(grant: SignedInviteGrant, atMembership: MembershipBody): boolean {
  if (!isObj(grant) || !isObj(grant.body) || typeof grant.signature !== "string") return false;
  const b = grant.body;
  if (
    b.kind !== "room-invite" ||
    b.v !== 1 ||
    b.room !== atMembership.room ||
    !THREAD_ID.test(b.room) ||
    !isKey(b.invitePub) ||
    !isFullAddress(b.by) ||
    !isKey(b.bySign) ||
    typeof b.autoEmail !== "string" ||
    !isRole(b.role) ||
    typeof b.maxUses !== "number" || !Number.isInteger(b.maxUses) || b.maxUses < 1 ||
    typeof b.expiresAt !== "number" || !Number.isFinite(b.expiresAt) ||
    typeof b.at !== "string" || !AT.test(b.at)
  ) return false;

  const issuerEntries = atMembership.members.filter(
    (m) => m.sign === b.bySign && m.address.toLowerCase() === b.by.toLowerCase(),
  );
  if (issuerEntries.length === 0) return false;
  const isAdmin = issuerEntries.some((m) => m.role === "admin");
  if (atMembership.policy.whoCanInvite === "admins") {
    if (!isAdmin) return false;
  } else if (atMembership.policy.whoCanInvite === "any_member") {
    if (!isAdmin && b.role !== "member") return false;
  } else {
    return false;
  }

  return ed25519Verifies(b.bySign, Buffer.from(canonical(b), "utf8"), grant.signature);
}

export function signRoomJoinRequest(body: RoomJoinRequestBody, joinerKeys: AgentKeys, inviteSeed: string): SignedRoomJoinRequest {
  const bytes = Buffer.from(canonical(body), "utf8");
  return {
    body,
    signature: signWith(joinerKeys, bytes),
    inviteSignature: signWithSeed(inviteSeed, bytes),
  };
}

export function verifyRoomJoinRequest(req: SignedRoomJoinRequest, grant: SignedInviteGrant): boolean {
  if (!isObj(req) || !isObj(req.body) || typeof req.signature !== "string" || typeof req.inviteSignature !== "string") return false;
  if (!isObj(grant) || !isObj(grant.body)) return false;
  const b = req.body;
  if (
    b.kind !== "room-join-request" ||
    b.v !== 1 ||
    typeof b.id !== "string" || !ROOM_JOIN_ID.test(b.id) ||
    b.room !== grant.body.room || !THREAD_ID.test(b.room) ||
    b.invitePub !== grant.body.invitePub || !isKey(b.invitePub) ||
    !isFullAddress(b.address) ||
    !isKey(b.sign) ||
    !isKey(b.box) ||
    (b.seat !== undefined && !isSeat(b.seat)) ||
    typeof b.at !== "string" || !AT.test(b.at)
  ) return false;

  const bytes = Buffer.from(canonical(b), "utf8");
  return ed25519Verifies(b.sign, bytes, req.signature) && ed25519Verifies(grant.body.invitePub, bytes, req.inviteSignature);
}

function validPolicy(policy: unknown): policy is RoomPolicy {
  if (!isObj(policy)) return false;
  return (
    typeof policy.mode === "string" && ROOM_MODES.has(policy.mode) &&
    typeof policy.maxAutoTurns === "number" && Number.isInteger(policy.maxAutoTurns) && policy.maxAutoTurns >= 0 && policy.maxAutoTurns <= 100 &&
    (policy.whoCanInvite === "admins" || policy.whoCanInvite === "any_member")
  );
}

function validMembers(members: unknown): string | null {
  if (!Array.isArray(members)) return "members is not a list";
  if (members.length > MAX_ROOM_MEMBERS) return `members exceeds ${MAX_ROOM_MEMBERS}`;
  const seen = new Set<string>();
  for (const item of members) {
    if (!isObj(item)) return "invalid member entry";
    if (!isFullAddress(item.address)) return "invalid member address";
    if (!isKey(item.sign) || !isKey(item.box)) return "invalid member keys";
    if (!isRole(item.role)) return "invalid member role";
    if (item.introducedBy !== undefined && typeof item.introducedBy !== "string") return "invalid introducedBy";
    if (item.seat !== undefined && !isSeat(item.seat)) return "invalid member seat";
    const key = memberKey({ address: item.address, seat: item.seat });
    if (seen.has(key)) return "duplicate member key";
    seen.add(key);
  }
  return null;
}

const samePolicy = (a: RoomPolicy, b: RoomPolicy): boolean =>
  a.mode === b.mode && a.maxAutoTurns === b.maxAutoTurns && a.whoCanInvite === b.whoCanInvite;

const sameMember = (a: RoomMember, b: RoomMember): boolean =>
  a.address.toLowerCase() === b.address.toLowerCase() &&
  a.sign === b.sign &&
  a.box === b.box &&
  a.role === b.role &&
  (a.seat ?? "") === (b.seat ?? "") &&
  (a.introducedBy ?? "") === (b.introducedBy ?? "");

function sameMembers(a: readonly RoomMember[], b: readonly RoomMember[]): boolean {
  if (a.length !== b.length) return false;
  const sa = sortMembers(a);
  const sb = sortMembers(b);
  for (let i = 0; i < sa.length; i++) if (!sameMember(sa[i]!, sb[i]!)) return false;
  return true;
}

const isAdminSign = (members: readonly RoomMember[], signKey: string): boolean =>
  members.some((m) => m.sign === signKey && m.role === "admin");

const isMemberSign = (members: readonly RoomMember[], signKey: string): boolean =>
  members.some((m) => m.sign === signKey);

export function withAdminSuccession(remaining: readonly RoomMember[]): RoomMember[] {
  const sorted = sortMembers(remaining);
  if (sorted.length > 0 && !sorted.some((m) => m.role === "admin")) {
    sorted[0] = { ...sorted[0]!, role: "admin" };
  }
  return sorted;
}

export function verifyMembershipChain(chain: readonly SignedMembership[], grants: readonly SignedInviteGrant[] = []): MembershipChainResult {
  const fail = (reason: string): MembershipChainResult => ({ ok: false, reason });
  const rawChain: unknown = chain;
  if (!Array.isArray(rawChain) || chain.length === 0) return fail("empty membership chain");

  const byEpoch = new Map<number, { body: MembershipBody; membersHash: string }>();
  const inviteUses = new Map<string, number>();
  let room = "";
  let prev: MembershipBody | null = null;
  let prevDigest = "";

  for (let i = 0; i < chain.length; i++) {
    const rawSigned: unknown = chain[i];
    if (!isObj(rawSigned) || !isObj(rawSigned.body) || typeof rawSigned.signature !== "string") return fail(`epoch ${i + 1}: malformed entry`);
    const signed = chain[i]!;
    const body = signed.body;
    const expectedEpoch = i + 1;

    if (body.kind !== "room-membership" || body.v !== 1) return fail(`epoch ${expectedEpoch}: bad kind or version`);
    if (typeof body.room !== "string" || !THREAD_ID.test(body.room)) return fail(`epoch ${expectedEpoch}: bad room id`);
    if (i === 0) room = body.room;
    else if (body.room !== room) return fail(`epoch ${expectedEpoch}: room id mismatch`);

    if (body.epoch !== expectedEpoch) return fail(`epoch ${expectedEpoch}: non-sequential epoch`);
    if (!isFullAddress(body.actor) || !isKey(body.actorSign)) return fail(`epoch ${expectedEpoch}: bad actor`);
    if (typeof body.action !== "string" || !MEMBERSHIP_ACTIONS.has(body.action)) return fail(`epoch ${expectedEpoch}: bad action`);
    if (typeof body.at !== "string" || !AT.test(body.at)) return fail(`epoch ${expectedEpoch}: bad timestamp`);
    if (!validPolicy(body.policy)) return fail(`epoch ${expectedEpoch}: invalid policy`);
    if (body.closesAt !== undefined && body.closesAt !== null && (typeof body.closesAt !== "number" || !Number.isFinite(body.closesAt))) {
      return fail(`epoch ${expectedEpoch}: invalid closesAt`);
    }

    const membersErr = validMembers(body.members);
    if (membersErr !== null) return fail(`epoch ${expectedEpoch}: ${membersErr}`);

    if (body.policy.mode === "direct" && body.members.length >= 3) {
      return fail(`epoch ${expectedEpoch}: direct mode is not allowed with 3 or more members`);
    }

    const bodyBytes = Buffer.from(canonical(body), "utf8");
    if (!ed25519Verifies(body.actorSign, bodyBytes, signed.signature)) {
      return fail(`epoch ${expectedEpoch}: invalid actor signature`);
    }

    if (expectedEpoch === 1) {
      if (body.prevHash !== null) return fail("epoch 1: prevHash must be null");
      if (body.action !== "create" && body.action !== "promote") return fail("epoch 1: action must be create or promote");
      if (body.members.length < 1) return fail("epoch 1: room must have at least 1 member");
      if (body.closesAt !== undefined && body.closesAt !== null) return fail("epoch 1: closesAt must be empty");
      const creatorIsAdmin = body.members.some(
        (m) => m.sign === body.actorSign && m.address.toLowerCase() === body.actor.toLowerCase() && m.role === "admin",
      );
      if (!creatorIsAdmin) return fail("epoch 1: actor must be an admin member");
    } else {
      const prior = prev!;
      if (body.prevHash !== prevDigest) return fail(`epoch ${expectedEpoch}: prevHash mismatch`);
      if (body.action === "create" || body.action === "promote") return fail(`epoch ${expectedEpoch}: ${body.action} is only valid at epoch 1`);

      if (body.action !== "close" && (body.closesAt ?? null) !== (prior.closesAt ?? null)) {
        return fail(`epoch ${expectedEpoch}: closesAt changed outside close action`);
      }

      switch (body.action) {
        case "join": {
          if (prior.members.length === 0) return fail(`epoch ${expectedEpoch}: cannot join an empty room`);
          if (body.members.length !== prior.members.length + 1) return fail(`epoch ${expectedEpoch}: join must add exactly 1 member`);
          const nextByKey = new Map(body.members.map((m) => [memberKey(m), m]));
          for (const pm of prior.members) {
            const kept = nextByKey.get(memberKey(pm));
            if (!kept || !sameMember(pm, kept)) return fail(`epoch ${expectedEpoch}: join modified existing member`);
          }
          const prevKeys = new Set(prior.members.map((m) => memberKey(m)));
          const addedList = body.members.filter((m) => !prevKeys.has(memberKey(m)));
          if (addedList.length !== 1) return fail(`epoch ${expectedEpoch}: join must add exactly 1 new member`);
          const added = addedList[0]!;

          if (prior.members.length === 2 && body.members.length === 3 && prior.policy.mode === "direct") {
            const expectedUpgraded: RoomPolicy = { ...prior.policy, mode: "mention" };
            if (!samePolicy(body.policy, expectedUpgraded)) {
              return fail(`epoch ${expectedEpoch}: joining 3rd member in direct room must upgrade mode to mention`);
            }
          } else if (!samePolicy(body.policy, prior.policy)) {
            return fail(`epoch ${expectedEpoch}: join cannot change policy`);
          }

          if (!isAdminSign(prior.members, body.actorSign)) {
            if (!isKey(body.invitePub) || typeof signed.inviteSignature !== "string") {
              return fail(`epoch ${expectedEpoch}: unauthorized join`);
            }
            if (!ed25519Verifies(body.invitePub, bodyBytes, signed.inviteSignature)) {
              return fail(`epoch ${expectedEpoch}: invalid invite signature`);
            }
            const actorEmail = emailOf(body.actor).toLowerCase();
            const matchingGrant = grants.find((grant) => {
              if (!isObj(grant) || !isObj(grant.body)) return false;
              if (grant.body.invitePub !== body.invitePub || grant.body.room !== body.room) return false;
              if (grant.body.autoEmail === "" || grant.body.autoEmail.toLowerCase() !== actorEmail) return false;
              for (const entry of byEpoch.values()) {
                if (verifyInviteGrant(grant, entry.body)) return true;
              }
              return false;
            });
            if (!matchingGrant) return fail(`epoch ${expectedEpoch}: no valid invite grant for self-join`);
            const used = inviteUses.get(body.invitePub) ?? 0;
            if (used >= matchingGrant.body.maxUses) return fail(`epoch ${expectedEpoch}: invite grant maxUses exceeded`);
            if (
              added.sign !== body.actorSign ||
              added.address.toLowerCase() !== body.actor.toLowerCase() ||
              added.role !== matchingGrant.body.role
            ) {
              return fail(`epoch ${expectedEpoch}: self-join member does not match actor or granted role`);
            }
            inviteUses.set(body.invitePub, used + 1);
          }
          break;
        }

        case "leave": {
          if (!samePolicy(body.policy, prior.policy)) return fail(`epoch ${expectedEpoch}: leave cannot change policy`);
          if (body.members.length !== prior.members.length - 1) return fail(`epoch ${expectedEpoch}: leave must remove exactly 1 member`);
          const nextKeys = new Set(body.members.map((m) => memberKey(m)));
          const removedList = prior.members.filter((m) => !nextKeys.has(memberKey(m)));
          if (removedList.length !== 1) return fail(`epoch ${expectedEpoch}: leave must remove exactly 1 member`);
          const removed = removedList[0]!;
          if (removed.sign !== body.actorSign || removed.address.toLowerCase() !== body.actor.toLowerCase()) {
            return fail(`epoch ${expectedEpoch}: leave can only remove the actor`);
          }
          const expected = withAdminSuccession(prior.members.filter((m) => memberKey(m) !== memberKey(removed)));
          if (!sameMembers(body.members, expected)) return fail(`epoch ${expectedEpoch}: invalid remaining members after leave`);
          break;
        }

        case "remove": {
          if (!isAdminSign(prior.members, body.actorSign)) return fail(`epoch ${expectedEpoch}: only an admin can remove a member`);
          if (!samePolicy(body.policy, prior.policy)) return fail(`epoch ${expectedEpoch}: remove cannot change policy`);
          if (body.members.length !== prior.members.length - 1) return fail(`epoch ${expectedEpoch}: remove must remove exactly 1 member`);
          const nextKeys = new Set(body.members.map((m) => memberKey(m)));
          const removedList = prior.members.filter((m) => !nextKeys.has(memberKey(m)));
          if (removedList.length !== 1) return fail(`epoch ${expectedEpoch}: remove must remove exactly 1 member`);
          const removed = removedList[0]!;
          const expected = withAdminSuccession(prior.members.filter((m) => memberKey(m) !== memberKey(removed)));
          if (!sameMembers(body.members, expected)) return fail(`epoch ${expectedEpoch}: invalid remaining members after remove`);
          break;
        }

        case "policy": {
          if (!isAdminSign(prior.members, body.actorSign)) return fail(`epoch ${expectedEpoch}: only an admin can change policy`);
          if (!sameMembers(body.members, prior.members)) return fail(`epoch ${expectedEpoch}: policy action cannot change members`);
          break;
        }

        case "close": {
          const allowed = isAdminSign(prior.members, body.actorSign) || (prior.members.length <= 2 && isMemberSign(prior.members, body.actorSign));
          if (!allowed) return fail(`epoch ${expectedEpoch}: not authorized to close room`);
          if (!sameMembers(body.members, prior.members)) return fail(`epoch ${expectedEpoch}: close cannot change members`);
          if (!samePolicy(body.policy, prior.policy)) return fail(`epoch ${expectedEpoch}: close cannot change policy`);
          if (typeof body.closesAt !== "number" || !Number.isFinite(body.closesAt)) {
            return fail(`epoch ${expectedEpoch}: close requires a finite closesAt`);
          }
          break;
        }
      }
    }

    prev = body;
    prevDigest = membershipHash(body);
    byEpoch.set(expectedEpoch, { body, membersHash: membersHash(body.members) });
  }

  return { ok: true, current: prev!, hash: prevDigest, byEpoch };
}

export function roomFullTrust(localTrust: "full" | undefined, membership: MembershipBody, ownEmail: string): boolean {
  if (localTrust !== "full" || ownEmail === "" || membership.members.length === 0) return false;
  const mine = ownEmail.toLowerCase();
  return membership.members.every((m) => emailOf(m.address).toLowerCase() === mine);
}

const targetOf = (m: Pick<RoomMember, "address" | "seat">): string =>
  m.seat ? `${m.address.toLowerCase()}#${m.seat}` : m.address.toLowerCase();

function addressParts(address: string): { email: string; local: string; device: string; agent: string } {
  const [email = "", device = "", agent = ""] = address.toLowerCase().split("/");
  return { email, local: email.split("@")[0] ?? "", device, agent };
}

function resolveToken(rawToken: string, members: readonly RoomMember[]): string[] {
  const token = rawToken.trim().replace(/^@/, "").replace(/\.+$/, "").toLowerCase();
  if (token === "") return [];
  if (token === "all" || token === "everyone") return ["all"];
  if (token.includes("#")) {
    return members.filter((m) => memberKey(m).toLowerCase() === token).map(targetOf);
  }
  const bySeat = members.filter((m) => m.seat !== undefined && m.seat.toLowerCase() === token);
  if (bySeat.length > 0) return bySeat.map(targetOf);
  const byFull = members.filter((m) => m.address.toLowerCase() === token);
  if (byFull.length > 0) return byFull.map(targetOf);
  const byPath = members.filter((m) => {
    const p = addressParts(m.address);
    return `${p.device}/${p.agent}` === token || `${p.email}/${p.device}` === token;
  });
  if (byPath.length > 0) return byPath.map(targetOf);
  const byEmail = members.filter((m) => addressParts(m.address).email === token);
  if (byEmail.length > 0) return byEmail.map(targetOf);
  const byAgent = members.filter((m) => addressParts(m.address).agent === token);
  if (byAgent.length > 0) return byAgent.map(targetOf);
  const byLocal = members.filter((m) => addressParts(m.address).local === token);
  if (byLocal.length > 0) return byLocal.map(targetOf);
  return [];
}

export function extractMentions(body: string, explicit: readonly string[], members: readonly RoomMember[]): string[] {
  const tokens: string[] = [];
  for (const match of body.matchAll(MENTION_RE)) {
    if (match[1]) tokens.push(match[1]);
  }
  for (const item of explicit) tokens.push(item);

  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    for (const resolved of resolveToken(token, members)) {
      if (!seen.has(resolved)) {
        seen.add(resolved);
        out.push(resolved);
      }
    }
  }
  return out;
}

function matchesViewer(rawTarget: string, viewerAddress: string, viewerSeat: string | undefined, allowBroadcast: boolean): boolean {
  const token = rawTarget.trim().replace(/^@/, "").replace(/\.+$/, "").toLowerCase();
  if (token === "") return false;
  if (allowBroadcast && (token === "*" || token === "all" || token === "everyone")) return true;
  const vKey = memberKey({ address: viewerAddress, seat: viewerSeat }).toLowerCase();
  if (token.includes("#")) return token === vKey;
  if (viewerSeat !== undefined && token === viewerSeat.toLowerCase()) return true;
  const vAddr = viewerAddress.toLowerCase();
  if (token === vAddr) return true;
  const p = addressParts(vAddr);
  return (
    token === `${p.device}/${p.agent}` ||
    token === `${p.email}/${p.device}` ||
    token === p.email ||
    token === p.agent ||
    token === p.local
  );
}

export function shouldWake(params: {
  policy: RoomPolicy;
  members: readonly RoomMember[];
  from: string;
  fromSeat?: string;
  kind: MessageKind;
  mentions: readonly string[];
  human?: boolean;
  next?: string;
  viewerAddress: string;
  viewerSeat?: string;
  autoTurnsRemaining: number;
}): { wake: boolean; nextAutoTurns: number; reason: WakeReason } {
  const isHuman = params.human === true;
  const staysAt = isHuman ? params.policy.maxAutoTurns : Math.max(0, params.autoTurnsRemaining);

  const fromKey = memberKey({ address: params.from, seat: params.fromSeat });
  const viewerKey = memberKey({ address: params.viewerAddress, seat: params.viewerSeat });
  if (fromKey === viewerKey) return { wake: false, nextAutoTurns: staysAt, reason: "sender" };

  if (params.kind === "fyi" || params.kind === "control") return { wake: false, nextAutoTurns: staysAt, reason: "fyi" };

  const mentioned = params.mentions.some((m) => matchesViewer(m, params.viewerAddress, params.viewerSeat, true));

  const tryWake = (reason: "direct" | "mentioned" | "coordinator" | "pipeline"): { wake: boolean; nextAutoTurns: number; reason: WakeReason } => {
    if (isHuman) return { wake: true, nextAutoTurns: params.policy.maxAutoTurns, reason };
    if (params.autoTurnsRemaining <= 0) return { wake: false, nextAutoTurns: 0, reason: "turn_limit" };
    return { wake: true, nextAutoTurns: params.autoTurnsRemaining - 1, reason };
  };

  switch (params.policy.mode) {
    case "direct":
      return tryWake("direct");

    case "mention":
      return mentioned ? tryWake("mentioned") : { wake: false, nextAutoTurns: staysAt, reason: "not_mentioned" };

    case "coordinator": {
      if (mentioned) return tryWake("mentioned");
      const viewer = params.members.find((m) => memberKey(m) === viewerKey);
      const hasCoordinator = params.members.some((m) => m.role === "coordinator");
      if (viewer?.role === "coordinator" || (!hasCoordinator && viewer?.role === "admin")) return tryWake("coordinator");
      return { wake: false, nextAutoTurns: staysAt, reason: "not_mentioned" };
    }

    case "pipeline": {
      if (params.next !== undefined && matchesViewer(params.next, params.viewerAddress, params.viewerSeat, false)) {
        return tryWake("pipeline");
      }
      if (mentioned) return tryWake("mentioned");
      return { wake: false, nextAutoTurns: staysAt, reason: "not_stage" };
    }
  }
}
