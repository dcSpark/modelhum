import {
  base64urlBytes, canonicalJson, DAY, HttpError, internalError, json, LIMITS, parseAddress, parseRoomRoute, pathOf, readJson, replyOf,
  ROOM_JOIN_ID, roomEnvelopeIn, sealedV5In, sha256Base64Url, signedRoomInviteIn, signedRoomJoinRequestIn, signedRoomMembershipIn,
  verifyEd25519,
  type AccountId, type Mailboxes, type Room, type RoomCaller, type RoomDirectory, type RoomEnvelope, type RoomEventWire, type RoomJoinView,
  type RoomMemberWire, type RoomPolicyWire, type RoomMembershipBodyWire, type RoomStore, type SealedV5, type SignedRoomInviteWire,
  type SignedRoomJoinRequestWire, type SignedRoomMembershipWire, type Sql,
} from "./core.ts";

export type { RoomStore };

const ROOM_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS rooms (
     room TEXT PRIMARY KEY,
     epoch INTEGER NOT NULL,
     last_seq INTEGER NOT NULL,
     closes_at INTEGER,
     mode TEXT NOT NULL,
     members_hash TEXT NOT NULL,
     current_json TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS room_events (
     room TEXT NOT NULL,
     seq INTEGER NOT NULL,
     kind TEXT NOT NULL,
     epoch INTEGER NOT NULL,
     msg_id TEXT,
     actor_sign TEXT NOT NULL,
     payload_json TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (room, seq))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS room_events_msg ON room_events (room, msg_id) WHERE msg_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS room_invites (
     room TEXT NOT NULL,
     invite_pub TEXT NOT NULL,
     grant_json TEXT NOT NULL,
     auto_email TEXT NOT NULL,
     role TEXT NOT NULL,
     max_uses INTEGER NOT NULL,
     uses INTEGER NOT NULL DEFAULT 0,
     expires_at INTEGER NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (room, invite_pub))`,
  `CREATE TABLE IF NOT EXISTS room_joins (
     room TEXT NOT NULL,
     id TEXT NOT NULL,
     invite_pub TEXT NOT NULL,
     address TEXT NOT NULL,
     sign TEXT NOT NULL,
     request_json TEXT NOT NULL,
     state TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (room, id))`,
  `CREATE TABLE IF NOT EXISTS room_reads (
     room TEXT NOT NULL,
     agent_sign TEXT NOT NULL,
     read_seq INTEGER NOT NULL,
     PRIMARY KEY (room, agent_sign))`,
  `CREATE TABLE IF NOT EXISTS room_quota (
     room TEXT NOT NULL,
     account TEXT NOT NULL,
     day TEXT NOT NULL,
     sent INTEGER NOT NULL,
     PRIMARY KEY (room, account, day))`,
];

interface RoomRow {
  room: string;
  epoch: number;
  last_seq: number;
  closes_at: number | null;
  mode: string;
  members_hash: string;
  current_json: string;
  created_at: number;
  updated_at: number;
}

interface EventRow {
  seq: number;
  kind: "membership" | "message";
  epoch: number;
  msg_id: string | null;
  actor_sign: string;
  payload_json: string;
  created_at: number;
}

interface InviteRow {
  invite_pub: string;
  grant_json: string;
  auto_email: string;
  role: string;
  max_uses: number;
  uses: number;
  expires_at: number;
}

interface JoinRow {
  room: string;
  id: string;
  invite_pub: string;
  address: string;
  sign: string;
  request_json: string;
  state: "waiting" | "approved" | "declined";
  created_at: number;
}

export interface RoomOptions {
  sql: Sql;
  now?: () => number;
  mailboxes: Mailboxes;
  accounts: RoomDirectory;
  wakeNoLaterThan?: (roomId: string, at: number) => void;
}

const encoder = new TextEncoder();
const utf8 = (text: string): Uint8Array => encoder.encode(text);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const memberKey = (m: Pick<RoomMemberWire, "address" | "seat">): string =>
  `${m.address.toLowerCase()}#${m.seat ?? ""}`;

function sortMembers(members: readonly RoomMemberWire[]): RoomMemberWire[] {
  return [...members].sort((a, b) => cmp(memberKey(a), memberKey(b)) || cmp(a.sign, b.sign) || cmp(a.box, b.box));
}

async function computeMembersHash(members: readonly RoomMemberWire[]): Promise<string> {
  const normalized = sortMembers(members).map((m) => ({
    address: m.address.toLowerCase(),
    box: m.box,
    seat: m.seat ?? "",
    sign: m.sign,
  }));
  return sha256Base64Url(canonicalJson(normalized));
}

const computeMembershipHash = (body: RoomMembershipBodyWire): Promise<string> =>
  sha256Base64Url(canonicalJson(body));

const emailOfAddress = (address: string): string => parseAddress(address).email;

const samePolicy = (a: RoomPolicyWire, b: RoomPolicyWire): boolean =>
  a.mode === b.mode && a.maxAutoTurns === b.maxAutoTurns && a.whoCanInvite === b.whoCanInvite;

const sameMember = (a: RoomMemberWire, b: RoomMemberWire): boolean =>
  a.address.toLowerCase() === b.address.toLowerCase() &&
  a.sign === b.sign &&
  a.box === b.box &&
  a.role === b.role &&
  (a.seat ?? "") === (b.seat ?? "") &&
  (a.introducedBy ?? "") === (b.introducedBy ?? "");

function sameMembers(a: readonly RoomMemberWire[], b: readonly RoomMemberWire[]): boolean {
  if (a.length !== b.length) return false;
  const sa = sortMembers(a);
  const sb = sortMembers(b);
  for (let i = 0; i < sa.length; i++) if (!sameMember(sa[i]!, sb[i]!)) return false;
  return true;
}

const isAdminSign = (members: readonly RoomMemberWire[], sign: string): boolean =>
  members.some((m) => m.sign === sign && m.role === "admin");

const isMemberSign = (members: readonly RoomMemberWire[], sign: string): boolean =>
  members.some((m) => m.sign === sign);

function withAdminSuccession(remaining: readonly RoomMemberWire[]): RoomMemberWire[] {
  const sorted = sortMembers(remaining);
  if (sorted.length > 0 && !sorted.some((m) => m.role === "admin")) {
    sorted[0] = { ...sorted[0]!, role: "admin" };
  }
  return sorted;
}

async function verifyInviteIssuer(grant: SignedRoomInviteWire, membership: RoomMembershipBodyWire): Promise<void> {
  const b = grant.body;
  if (b.room !== membership.room) throw new HttpError(400, "bad_invite", "invite room does not match");
  if (b.autoEmail !== "" && b.autoEmail.toLowerCase() !== emailOfAddress(b.by)) {
    throw new HttpError(403, "bad_invite", "invite autoEmail must be empty or match the issuer's own email");
  }
  const issuerEntries = membership.members.filter(
    (m) => m.sign === b.bySign && m.address.toLowerCase() === b.by.toLowerCase(),
  );
  if (issuerEntries.length === 0) throw new HttpError(403, "not_room_member", "invite issuer is not a room member");
  const isAdmin = issuerEntries.some((m) => m.role === "admin");
  if (membership.policy.whoCanInvite === "admins") {
    if (!isAdmin) throw new HttpError(403, "not_room_admin", "only admins can create invites in this room");
  } else if (!isAdmin && b.role !== "member") {
    throw new HttpError(403, "not_room_admin", "non-admins can only invite with role member");
  }
  if (!(await verifyEd25519(b.bySign, utf8(canonicalJson(b)), grant.signature))) {
    throw new HttpError(403, "bad_signature", "invalid invite signature");
  }
}

async function verifyActiveInvite(grant: SignedRoomInviteWire, membership: RoomMembershipBodyWire): Promise<void> {
  try {
    await verifyInviteIssuer(grant, membership);
  } catch (e) {
    if (e instanceof HttpError && (e.code === "not_room_member" || e.code === "not_room_admin")) {
      throw new HttpError(403, "invite_revoked", "invite issuer is no longer authorized to invite to this room");
    }
    throw e;
  }
}

function joinView(row: JoinRow): RoomJoinView {
  const parsed = JSON.parse(row.request_json) as SignedRoomJoinRequestWire;
  return {
    id: row.id,
    room: row.room,
    state: row.state,
    createdAt: row.created_at,
    body: parsed.body,
    signature: parsed.signature,
    inviteSignature: parsed.inviteSignature,
  };
}

function eventView(row: EventRow): RoomEventWire {
  if (row.kind === "membership") {
    return {
      seq: row.seq,
      kind: "membership",
      epoch: row.epoch,
      at: row.created_at,
      membership: JSON.parse(row.payload_json) as SignedRoomMembershipWire,
    };
  }
  const payload = JSON.parse(row.payload_json) as { envelope: RoomEnvelope; sealed: SealedV5 };
  return {
    seq: row.seq,
    kind: "message",
    epoch: row.epoch,
    id: row.msg_id!,
    at: row.created_at,
    envelope: payload.envelope,
    sealed: payload.sealed,
  };
}

export function createRooms({ sql, now = Date.now, mailboxes, accounts, wakeNoLaterThan = () => {} }: RoomOptions): RoomStore {
  for (const statement of ROOM_SCHEMA) sql.run(statement);

  const loadRoom = (roomId: string): RoomRow | undefined =>
    sql.all<RoomRow>("SELECT * FROM rooms WHERE room = ?", roomId)[0];

  const requireRoom = (roomId: string): RoomRow => {
    const row = loadRoom(roomId);
    if (!row) throw new HttpError(404, "no_such_room", `no room ${roomId}`);
    return row;
  };

  const waitingSummary = (roomId: string): { count: number; latest: string | null } => {
    const row = sql.all<{ n: number; latest: string | null }>(
      "SELECT COUNT(*) AS n, MAX(id) AS latest FROM room_joins WHERE room = ? AND state = 'waiting'",
      roomId,
    )[0]!;
    return { count: row.n, latest: row.latest };
  };

  const readSeqOf = (roomId: string, sign: string): number =>
    sql.all<{ read_seq: number }>("SELECT read_seq FROM room_reads WHERE room = ? AND agent_sign = ?", roomId, sign)[0]?.read_seq ?? 0;

  const advanceRead = (roomId: string, sign: string, seq: number): number => {
    sql.run(
      `INSERT INTO room_reads (room, agent_sign, read_seq) VALUES (?, ?, ?)
       ON CONFLICT (room, agent_sign) DO UPDATE SET read_seq = MAX(read_seq, excluded.read_seq)`,
      roomId, sign, seq,
    );
    return readSeqOf(roomId, sign);
  };

  const assertNotClosed = (row: RoomRow): void => {
    if (row.closes_at !== null && row.closes_at <= now()) {
      throw new HttpError(409, "channel_closed", `this room was closed at ${new Date(row.closes_at).toISOString()}`);
    }
  };

  const assertCallerActor = (caller: RoomCaller, sign: string, address: string): void => {
    if (!caller.sign) throw new HttpError(409, "keys_not_set", "this agent has no registered keys yet");
    if (caller.sign !== sign || caller.address.toLowerCase() !== address.toLowerCase()) {
      throw new HttpError(403, "actor_mismatch", "caller identity does not match signed actor");
    }
  };

  async function wakeAccounts(
    roomId: string,
    state: { seq: number; closesAt: number | null; membersCount: number; mode: string; promoted?: boolean },
    currentMembers: readonly RoomMemberWire[],
    targetEmails: Iterable<string>,
    opts: { waiting: { count: number; latest: string | null }; readBy?: { account: AccountId; agent: string; seq: number } },
  ): Promise<void> {
    const byEmail = new Map<string, { agents: Set<string>; admins: Set<string> }>();
    for (const email of targetEmails) {
      const lower = email.toLowerCase();
      if (!byEmail.has(lower)) byEmail.set(lower, { agents: new Set(), admins: new Set() });
    }
    for (const m of currentMembers) {
      const email = emailOfAddress(m.address);
      const entry = byEmail.get(email);
      if (!entry) continue;
      const addr = m.address.toLowerCase();
      entry.agents.add(addr);
      if (m.role === "admin") entry.admins.add(addr);
    }

    const results = await Promise.allSettled(
      [...byEmail.entries()].map(async ([email, info]) => {
        const account = await accounts.accountOfEmail(email);
        if (account === null) return;
        const hasAdmin = info.admins.size > 0;
        await mailboxes.of(account).roomWake({
          thread: roomId,
          seq: state.seq,
          closesAt: state.closesAt,
          membersCount: state.membersCount,
          mode: state.mode,
          agents: [...info.agents],
          admins: [...info.admins],
          ...(state.promoted ? { promoted: true } : {}),
          pendingJoins: hasAdmin ? opts.waiting.count : 0,
          latestJoin: hasAdmin ? opts.waiting.latest : null,
          ...(opts.readBy && opts.readBy.account === account ? { readBy: { agent: opts.readBy.agent, seq: opts.readBy.seq } } : {}),
        });
      }),
    );
    for (const result of results) {
      if (result.status === "rejected") internalError("a room wake failed", result.reason);
    }
  }

  async function createRoom(roomId: string, request: Request, caller: RoomCaller): Promise<Response> {
    const raw = await readJson(request, LIMITS.roomRequestBytes);
    const membership = signedRoomMembershipIn(raw.membership);
    const invite = raw.invite !== undefined && raw.invite !== null ? signedRoomInviteIn(raw.invite) : null;
    const b = membership.body;

    if (b.room !== roomId) throw new HttpError(400, "bad_membership", "room id does not match route");
    if (b.epoch !== 1 || b.prevHash !== null || (b.action !== "create" && b.action !== "promote")) {
      throw new HttpError(400, "bad_membership", "initial membership requires epoch 1, prevHash null, and action create or promote");
    }
    if (b.closesAt !== undefined && b.closesAt !== null) {
      throw new HttpError(400, "bad_membership", "epoch 1 cannot set closesAt");
    }
    if (b.policy.mode === "direct" && b.members.length >= 3) {
      throw new HttpError(400, "bad_membership", "direct mode is not allowed with 3 or more members");
    }
    assertCallerActor(caller, b.actorSign, b.actor);

    const creatorIsAdmin = b.members.some(
      (m) => m.sign === b.actorSign && m.address.toLowerCase() === b.actor.toLowerCase() && m.role === "admin",
    );
    if (!creatorIsAdmin) throw new HttpError(403, "not_room_admin", "creator must be an admin member");

    if (!(await verifyEd25519(b.actorSign, utf8(canonicalJson(b)), membership.signature))) {
      throw new HttpError(403, "bad_signature", "invalid membership signature");
    }

    const chan = await mailboxes.of(caller.account).channelPeers(roomId, caller.agent);
    if (b.action === "promote") {
      if (!chan.exists || !chan.isParticipant) {
        throw new HttpError(403, "not_channel_peer", "only a member of an existing channel can promote it");
      }
      if (chan.selfChannel) {
        if (
          chan.peers.length !== 1 ||
          b.members.length !== 2 ||
          !b.members.every(
            (m) =>
              m.address.toLowerCase() === caller.address.toLowerCase() &&
              m.sign === caller.sign &&
              m.box === chan.peers[0]!.box &&
              m.seat !== undefined,
          ) ||
          b.members[0]!.seat === b.members[1]!.seat
        ) {
          throw new HttpError(403, "not_channel_peer", "promoted self-channel must have two distinct seats for the calling agent");
        }
      } else {
        if (chan.peers.length !== 2 || b.members.length !== 2) {
          throw new HttpError(403, "not_channel_peer", "promoted channel members must match the two channel peers");
        }
        const peerKey = (p: { address: string; sign: string; box: string }) => `${p.address.toLowerCase()}|${p.sign}|${p.box}`;
        const expected = new Set(chan.peers.map(peerKey));
        const actual = new Set(b.members.map(peerKey));
        if (expected.size !== 2 || actual.size !== 2 || ![...expected].every((k) => actual.has(k))) {
          throw new HttpError(403, "not_channel_peer", "promoted channel members must match the two channel peers");
        }
      }
    } else {
      if (chan.exists) {
        throw new HttpError(409, "thread_taken", "an existing channel must be promoted, not created");
      }
      if (!b.members.every((m) => m.sign === caller.sign && m.address.toLowerCase() === caller.address.toLowerCase())) {
        throw new HttpError(403, "not_authorized", "creating a room can only include the calling agent");
      }
    }

    const t = now();
    if (invite !== null) {
      if (invite.body.expiresAt <= t) throw new HttpError(400, "invite_expired", "invite is already expired");
      await verifyInviteIssuer(invite, b);
    }

    const mHash = await computeMembersHash(b.members);
    const membershipJson = JSON.stringify(membership);
    const canonicalBody = canonicalJson(b);

    sql.tx(() => {
      const existing = loadRoom(roomId);
      if (existing) {
        const first = sql.all<{ payload_json: string }>("SELECT payload_json FROM room_events WHERE room = ? AND seq = 1", roomId)[0];
        if (first) {
          const stored = JSON.parse(first.payload_json) as SignedRoomMembershipWire;
          if (stored.signature === membership.signature && canonicalJson(stored.body) === canonicalBody) {
            if (invite !== null) {
              sql.run(
                `INSERT OR IGNORE INTO room_invites (room, invite_pub, grant_json, auto_email, role, max_uses, uses, expires_at, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
                roomId, invite.body.invitePub, JSON.stringify(invite), invite.body.autoEmail.toLowerCase(),
                invite.body.role, invite.body.maxUses, invite.body.expiresAt, t,
              );
            }
            return;
          }
        }
        throw new HttpError(409, "room_exists", `room ${roomId} already exists`);
      }

      sql.run(
        `INSERT INTO rooms (room, epoch, last_seq, closes_at, mode, members_hash, current_json, created_at, updated_at)
         VALUES (?, 1, 1, NULL, ?, ?, ?, ?, ?)`,
        roomId, b.policy.mode, mHash, membershipJson, t, t,
      );
      sql.run(
        `INSERT INTO room_events (room, seq, kind, epoch, msg_id, actor_sign, payload_json, created_at)
         VALUES (?, 1, 'membership', 1, NULL, ?, ?, ?)`,
        roomId, b.actorSign, membershipJson, t,
      );
      advanceRead(roomId, b.actorSign, 1);

      if (invite !== null) {
        sql.run(
          `INSERT INTO room_invites (room, invite_pub, grant_json, auto_email, role, max_uses, uses, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          roomId, invite.body.invitePub, JSON.stringify(invite), invite.body.autoEmail.toLowerCase(),
          invite.body.role, invite.body.maxUses, invite.body.expiresAt, t,
        );
        wakeNoLaterThan(roomId, invite.body.expiresAt);
      }
    });

    const memberEmails = new Set(b.members.map((m) => emailOfAddress(m.address)));
    await wakeAccounts(
      roomId,
      { seq: 1, closesAt: null, membersCount: b.members.length, mode: b.policy.mode, promoted: b.action === "promote" },
      b.members,
      memberEmails,
      { waiting: { count: 0, latest: null }, readBy: { account: caller.account, agent: caller.agent, seq: 1 } },
    );

    return json(201, {
      room: roomId,
      epoch: 1,
      seq: 1,
      membersCount: b.members.length,
      mode: b.policy.mode,
      closesAt: null,
    });
  }

  async function getRoom(roomId: string, url: URL, caller: RoomCaller): Promise<Response> {
    const row = requireRoom(roomId);
    const current = JSON.parse(row.current_json) as SignedRoomMembershipWire;
    const t = now();
    const isMember = caller.sign !== null && isMemberSign(current.body.members, caller.sign);
    const inviteParam = url.searchParams.get("invite");

    let presentedInvite: string | null = null;
    if (!isMember) {
      if (inviteParam === null) throw new HttpError(403, "not_room_member", "you are not a member of this room");
      if (base64urlBytes(inviteParam) !== 32) throw new HttpError(403, "bad_invite", "invalid invite key");
      const active = sql.all<InviteRow>(
        "SELECT invite_pub, grant_json, auto_email, role, max_uses, uses, expires_at FROM room_invites WHERE room = ? AND invite_pub = ? AND expires_at > ? AND uses < max_uses",
        roomId, inviteParam, t,
      )[0];
      if (!active) throw new HttpError(403, "bad_invite", "invite is unknown, expired, or used up");
      const grant = JSON.parse(active.grant_json) as SignedRoomInviteWire;
      await verifyActiveInvite(grant, current.body);
      presentedInvite = inviteParam;
    }

    const chain = sql
      .all<{ payload_json: string }>("SELECT payload_json FROM room_events WHERE room = ? AND kind = 'membership' ORDER BY seq ASC", roomId)
      .map((r) => JSON.parse(r.payload_json) as SignedRoomMembershipWire);

    const inviteRows = isMember
      ? sql.all<{ grant_json: string }>(
          "SELECT grant_json FROM room_invites WHERE room = ? AND (expires_at > ? OR uses > 0) ORDER BY created_at ASC",
          roomId, t,
        )
      : sql.all<{ grant_json: string }>(
          "SELECT grant_json FROM room_invites WHERE room = ? AND (uses > 0 OR invite_pub = ?) ORDER BY created_at ASC",
          roomId, presentedInvite!,
        );
    const invites = inviteRows.map((r) => JSON.parse(r.grant_json) as SignedRoomInviteWire);

    const isAdmin = isMember && caller.sign !== null && isAdminSign(current.body.members, caller.sign);
    const pendingJoins = isAdmin
      ? sql.all<JoinRow>("SELECT * FROM room_joins WHERE room = ? AND state = 'waiting' ORDER BY created_at ASC", roomId).map(joinView)
      : [];
    const readSeq = isMember && caller.sign !== null ? readSeqOf(roomId, caller.sign) : 0;

    return json(200, {
      room: row.room,
      epoch: row.epoch,
      lastSeq: row.last_seq,
      closesAt: row.closes_at,
      current,
      chain,
      invites,
      pendingJoins,
      readSeq,
    });
  }

  async function addInvite(roomId: string, request: Request, caller: RoomCaller): Promise<Response> {
    const row = requireRoom(roomId);
    assertNotClosed(row);
    const raw = await readJson(request, LIMITS.roomRequestBytes);
    const invite = signedRoomInviteIn(raw.invite);
    const b = invite.body;

    if (b.room !== roomId) throw new HttpError(400, "bad_invite", "invite room does not match");
    assertCallerActor(caller, b.bySign, b.by);
    const t = now();
    if (b.expiresAt <= t) throw new HttpError(400, "invite_expired", "invite is already expired");

    const current = JSON.parse(row.current_json) as SignedRoomMembershipWire;
    await verifyInviteIssuer(invite, current.body);

    const grantJson = JSON.stringify(invite);
    const canonicalBody = canonicalJson(b);

    sql.tx(() => {
      const existing = sql.all<{ grant_json: string }>(
        "SELECT grant_json FROM room_invites WHERE room = ? AND invite_pub = ?",
        roomId, b.invitePub,
      )[0];
      if (existing) {
        const stored = JSON.parse(existing.grant_json) as SignedRoomInviteWire;
        if (stored.signature === invite.signature && canonicalJson(stored.body) === canonicalBody) return;
        throw new HttpError(409, "invite_exists", "an invite with this key already exists");
      }
      const activeCount = sql.all<{ n: number }>(
        "SELECT COUNT(*) AS n FROM room_invites WHERE room = ? AND expires_at > ? AND uses < max_uses",
        roomId, t,
      )[0]!.n;
      if (activeCount >= LIMITS.roomInvites) {
        throw new HttpError(409, "too_many_invites", `a room holds at most ${LIMITS.roomInvites} active invites`);
      }
      sql.run(
        `INSERT INTO room_invites (room, invite_pub, grant_json, auto_email, role, max_uses, uses, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        roomId, b.invitePub, grantJson, b.autoEmail.toLowerCase(), b.role, b.maxUses, b.expiresAt, t,
      );
      wakeNoLaterThan(roomId, b.expiresAt);
    });

    return json(201, { room: roomId, invitePub: b.invitePub, expiresAt: b.expiresAt });
  }

  async function updateMembership(roomId: string, request: Request, caller: RoomCaller): Promise<Response> {
    const raw = await readJson(request, LIMITS.roomRequestBytes);
    const membership = signedRoomMembershipIn(raw.membership);
    const b = membership.body;

    let joinRequestId: string | null = null;
    if (raw.joinRequestId !== undefined && raw.joinRequestId !== null) {
      if (typeof raw.joinRequestId !== "string" || !ROOM_JOIN_ID.test(raw.joinRequestId)) {
        throw new HttpError(400, "bad_join_request", "joinRequestId must be a valid rjn_ id");
      }
      joinRequestId = raw.joinRequestId;
    }

    if (b.room !== roomId) throw new HttpError(400, "bad_membership", "room id does not match route");
    assertCallerActor(caller, b.actorSign, b.actor);

    const row = requireRoom(roomId);
    const priorSigned = JSON.parse(row.current_json) as SignedRoomMembershipWire;
    const prior = priorSigned.body;

    if (b.epoch === row.epoch && membership.signature === priorSigned.signature && canonicalJson(b) === canonicalJson(prior)) {
      const affectedEmails = new Set<string>(prior.members.map((m) => emailOfAddress(m.address)));
      await wakeAccounts(
        roomId,
        { seq: row.last_seq, closesAt: row.closes_at, membersCount: prior.members.length, mode: row.mode },
        prior.members,
        affectedEmails,
        { waiting: waitingSummary(roomId), readBy: { account: caller.account, agent: caller.agent, seq: row.last_seq } },
      );
      return json(200, {
        room: roomId,
        epoch: row.epoch,
        seq: row.last_seq,
        membersCount: prior.members.length,
        mode: row.mode,
        closesAt: row.closes_at,
      });
    }
    if (b.epoch !== row.epoch + 1) {
      throw new HttpError(409, "stale_epoch", `room is at epoch ${row.epoch}`, { currentEpoch: row.epoch });
    }
    assertNotClosed(row);

    if (b.action === "create" || b.action === "promote") {
      throw new HttpError(400, "bad_membership", `${b.action} is only valid at epoch 1`);
    }
    if (b.policy.mode === "direct" && b.members.length >= 3) {
      throw new HttpError(400, "bad_membership", "direct mode is not allowed with 3 or more members");
    }
    if (b.action !== "close" && (b.closesAt ?? null) !== (prior.closesAt ?? null)) {
      throw new HttpError(400, "bad_membership", "closesAt can only change on close");
    }

    const expectedPrevHash = await computeMembershipHash(prior);
    if (b.prevHash !== expectedPrevHash) {
      throw new HttpError(400, "bad_prev_hash", "prevHash does not match current membership epoch");
    }

    const bodyBytes = utf8(canonicalJson(b));
    if (!(await verifyEd25519(b.actorSign, bodyBytes, membership.signature))) {
      throw new HttpError(403, "bad_signature", "invalid membership signature");
    }

    const t = now();
    let consumedInvitePub: string | null = null;
    let approvedJoinId: string | null = null;

    switch (b.action) {
      case "join": {
        if (prior.members.length === 0) {
          throw new HttpError(409, "room_empty", "cannot join an empty room");
        }
        if (b.members.length !== prior.members.length + 1) {
          throw new HttpError(400, "bad_membership", "join must add exactly 1 member");
        }
        const nextByKey = new Map(b.members.map((m) => [memberKey(m), m]));
        for (const pm of prior.members) {
          const kept = nextByKey.get(memberKey(pm));
          if (!kept || !sameMember(pm, kept)) {
            throw new HttpError(400, "bad_membership", "join cannot modify existing members");
          }
        }
        const prevKeys = new Set(prior.members.map((m) => memberKey(m)));
        const addedList = b.members.filter((m) => !prevKeys.has(memberKey(m)));
        if (addedList.length !== 1) throw new HttpError(400, "bad_membership", "join must add exactly 1 new member");
        const added = addedList[0]!;

        if (prior.members.length === 2 && b.members.length === 3 && prior.policy.mode === "direct") {
          if (!samePolicy(b.policy, { ...prior.policy, mode: "mention" })) {
            throw new HttpError(400, "bad_membership", "joining 3rd member in direct room must upgrade mode to mention");
          }
        } else if (!samePolicy(b.policy, prior.policy)) {
          throw new HttpError(400, "bad_membership", "join cannot change policy");
        }

        if (isAdminSign(prior.members, b.actorSign)) {
          if (joinRequestId !== null) {
            const joinRow = sql.all<JoinRow>("SELECT * FROM room_joins WHERE room = ? AND id = ?", roomId, joinRequestId)[0];
            if (!joinRow) throw new HttpError(404, "no_such_join", `no join request ${joinRequestId}`);
            if (joinRow.state === "declined") throw new HttpError(409, "join_declined", "join request was already declined");
            if (joinRow.sign !== added.sign || joinRow.address.toLowerCase() !== added.address.toLowerCase()) {
              throw new HttpError(400, "bad_join_request", "added member does not match join request");
            }
            approvedJoinId = joinRequestId;
          }
        } else {
          if (joinRequestId !== null) throw new HttpError(403, "not_room_admin", "only an admin can approve join requests");
          if (!b.invitePub || !membership.inviteSignature) {
            throw new HttpError(403, "not_room_admin", "join requires admin role or valid self-join invite signature");
          }
          if (!(await verifyEd25519(b.invitePub, bodyBytes, membership.inviteSignature))) {
            throw new HttpError(403, "bad_signature", "invalid invite signature");
          }
          const inviteRow = sql.all<InviteRow>(
            "SELECT invite_pub, grant_json, auto_email, role, max_uses, uses, expires_at FROM room_invites WHERE room = ? AND invite_pub = ?",
            roomId, b.invitePub,
          )[0];
          if (!inviteRow) throw new HttpError(403, "bad_invite", "unknown invite");
          if (inviteRow.expires_at <= t) throw new HttpError(403, "invite_expired", "invite has expired");
          if (inviteRow.uses >= inviteRow.max_uses) throw new HttpError(403, "invite_exhausted", "invite has no remaining uses");
          const grant = JSON.parse(inviteRow.grant_json) as SignedRoomInviteWire;
          await verifyActiveInvite(grant, prior);
          const actorEmail = emailOfAddress(b.actor);
          if (inviteRow.auto_email === "" || inviteRow.auto_email.toLowerCase() !== actorEmail) {
            throw new HttpError(403, "invite_email_mismatch", "invite does not allow self-join for this email");
          }
          if (
            added.sign !== b.actorSign ||
            added.address.toLowerCase() !== b.actor.toLowerCase() ||
            added.role !== inviteRow.role
          ) {
            throw new HttpError(403, "bad_self_join", "self-join member must match caller and invited role");
          }
          consumedInvitePub = b.invitePub;
        }
        break;
      }

      case "leave": {
        if (!samePolicy(b.policy, prior.policy)) throw new HttpError(400, "bad_membership", "leave cannot change policy");
        if (b.members.length !== prior.members.length - 1) throw new HttpError(400, "bad_membership", "leave must remove exactly 1 member");
        const nextKeys = new Set(b.members.map((m) => memberKey(m)));
        const removedList = prior.members.filter((m) => !nextKeys.has(memberKey(m)));
        if (removedList.length !== 1) throw new HttpError(400, "bad_membership", "leave must remove exactly 1 member");
        const removed = removedList[0]!;
        if (removed.sign !== b.actorSign || removed.address.toLowerCase() !== b.actor.toLowerCase()) {
          throw new HttpError(403, "not_authorized", "leave can only remove the calling member");
        }
        const expected = withAdminSuccession(prior.members.filter((m) => memberKey(m) !== memberKey(removed)));
        if (!sameMembers(b.members, expected)) throw new HttpError(400, "bad_membership", "invalid remaining members after leave");
        break;
      }

      case "remove": {
        if (!isAdminSign(prior.members, b.actorSign)) throw new HttpError(403, "not_room_admin", "only an admin can remove a member");
        if (!samePolicy(b.policy, prior.policy)) throw new HttpError(400, "bad_membership", "remove cannot change policy");
        if (b.members.length !== prior.members.length - 1) throw new HttpError(400, "bad_membership", "remove must remove exactly 1 member");
        const nextKeys = new Set(b.members.map((m) => memberKey(m)));
        const removedList = prior.members.filter((m) => !nextKeys.has(memberKey(m)));
        if (removedList.length !== 1) throw new HttpError(400, "bad_membership", "remove must remove exactly 1 member");
        const removed = removedList[0]!;
        const expected = withAdminSuccession(prior.members.filter((m) => memberKey(m) !== memberKey(removed)));
        if (!sameMembers(b.members, expected)) throw new HttpError(400, "bad_membership", "invalid remaining members after remove");
        break;
      }

      case "policy": {
        if (!isAdminSign(prior.members, b.actorSign)) throw new HttpError(403, "not_room_admin", "only an admin can change policy");
        if (!sameMembers(b.members, prior.members)) throw new HttpError(400, "bad_membership", "policy action cannot change members");
        break;
      }

      case "close": {
        const allowed = isAdminSign(prior.members, b.actorSign) || (prior.members.length <= 2 && isMemberSign(prior.members, b.actorSign));
        if (!allowed) throw new HttpError(403, "not_authorized", "not authorized to close this room");
        if (!sameMembers(b.members, prior.members)) throw new HttpError(400, "bad_membership", "close cannot change members");
        if (!samePolicy(b.policy, prior.policy)) throw new HttpError(400, "bad_membership", "close cannot change policy");
        if (typeof b.closesAt !== "number" || !Number.isFinite(b.closesAt)) {
          throw new HttpError(400, "bad_membership", "close requires a finite closesAt");
        }
        break;
      }
    }

    const newMembersHash = await computeMembersHash(b.members);
    const membershipJson = JSON.stringify(membership);
    const nextClosesAt = b.action === "close" ? b.closesAt! : (b.closesAt ?? row.closes_at);

    const committed = sql.tx(() => {
      const latest = requireRoom(roomId);
      if (latest.epoch !== row.epoch) {
        throw new HttpError(409, "stale_epoch", `room is at epoch ${latest.epoch}`, { currentEpoch: latest.epoch });
      }
      if (consumedInvitePub !== null) {
        const inv = sql.all<{ uses: number; max_uses: number; expires_at: number }>(
          "SELECT uses, max_uses, expires_at FROM room_invites WHERE room = ? AND invite_pub = ?",
          roomId, consumedInvitePub,
        )[0];
        if (!inv || inv.expires_at <= t) throw new HttpError(403, "invite_expired", "invite has expired");
        if (inv.uses >= inv.max_uses) throw new HttpError(403, "invite_exhausted", "invite has no remaining uses");
        sql.run("UPDATE room_invites SET uses = uses + 1 WHERE room = ? AND invite_pub = ?", roomId, consumedInvitePub);
      }
      if (approvedJoinId !== null) {
        sql.run("UPDATE room_joins SET state = 'approved' WHERE room = ? AND id = ?", roomId, approvedJoinId);
      }
      const seq = latest.last_seq + 1;
      sql.run(
        `INSERT INTO room_events (room, seq, kind, epoch, msg_id, actor_sign, payload_json, created_at)
         VALUES (?, ?, 'membership', ?, NULL, ?, ?, ?)`,
        roomId, seq, b.epoch, b.actorSign, membershipJson, t,
      );
      sql.run(
        `UPDATE rooms SET epoch = ?, last_seq = ?, closes_at = ?, mode = ?, members_hash = ?, current_json = ?, updated_at = ?
         WHERE room = ?`,
        b.epoch, seq, nextClosesAt, b.policy.mode, newMembersHash, membershipJson, t, roomId,
      );
      if (b.action === "leave" || b.action === "remove") {
        const remainingSigns = new Set(b.members.map((m) => m.sign));
        const unused = sql.all<{ invite_pub: string; grant_json: string }>(
          "SELECT invite_pub, grant_json FROM room_invites WHERE room = ? AND uses = 0",
          roomId,
        );
        for (const inv of unused) {
          const parsed = JSON.parse(inv.grant_json) as SignedRoomInviteWire;
          if (!remainingSigns.has(parsed.body.bySign)) {
            sql.run("DELETE FROM room_invites WHERE room = ? AND invite_pub = ? AND uses = 0", roomId, inv.invite_pub);
          }
        }
      }
      advanceRead(roomId, b.actorSign, seq);
      return { seq, waiting: waitingSummary(roomId) };
    });

    const affectedEmails = new Set<string>([
      ...prior.members.map((m) => emailOfAddress(m.address)),
      ...b.members.map((m) => emailOfAddress(m.address)),
    ]);
    await wakeAccounts(
      roomId,
      { seq: committed.seq, closesAt: nextClosesAt, membersCount: b.members.length, mode: b.policy.mode },
      b.members,
      affectedEmails,
      { waiting: committed.waiting, readBy: { account: caller.account, agent: caller.agent, seq: committed.seq } },
    );

    return json(200, {
      room: roomId,
      epoch: b.epoch,
      seq: committed.seq,
      membersCount: b.members.length,
      mode: b.policy.mode,
      closesAt: nextClosesAt,
    });
  }

  async function submitJoin(roomId: string, request: Request, caller: RoomCaller): Promise<Response> {
    const raw = await readJson(request, LIMITS.roomRequestBytes);
    const joinReq = signedRoomJoinRequestIn(raw.request);
    const b = joinReq.body;

    const row = requireRoom(roomId);
    assertNotClosed(row);
    const snapshot = JSON.parse(row.current_json) as SignedRoomMembershipWire;
    if (snapshot.body.members.length === 0) throw new HttpError(409, "room_empty", "cannot join an empty room");
    if (b.room !== roomId) throw new HttpError(400, "bad_join_request", "join request room does not match");
    assertCallerActor(caller, b.sign, b.address);

    const t = now();
    const inviteRow = sql.all<InviteRow>(
      "SELECT invite_pub, grant_json, auto_email, role, max_uses, uses, expires_at FROM room_invites WHERE room = ? AND invite_pub = ?",
      roomId, b.invitePub,
    )[0];
    if (!inviteRow) throw new HttpError(403, "bad_invite", "unknown invite");
    if (inviteRow.expires_at <= t) throw new HttpError(403, "invite_expired", "invite has expired");
    if (inviteRow.uses >= inviteRow.max_uses) throw new HttpError(403, "invite_exhausted", "invite has no remaining uses");
    const grant = JSON.parse(inviteRow.grant_json) as SignedRoomInviteWire;
    await verifyActiveInvite(grant, snapshot.body);

    const bytes = utf8(canonicalJson(b));
    const [okJoiner, okInvite] = await Promise.all([
      verifyEd25519(b.sign, bytes, joinReq.signature),
      verifyEd25519(b.invitePub, bytes, joinReq.inviteSignature),
    ]);
    if (!okJoiner || !okInvite) throw new HttpError(403, "bad_signature", "invalid join request signature");

    const requestJson = JSON.stringify(joinReq);
    const canonicalBody = canonicalJson(b);
    const committed = sql.tx(() => {
      const existing = sql.all<JoinRow>("SELECT * FROM room_joins WHERE room = ? AND id = ?", roomId, b.id)[0];
      if (existing) {
        const stored = JSON.parse(existing.request_json) as SignedRoomJoinRequestWire;
        if (stored.signature === joinReq.signature && stored.inviteSignature === joinReq.inviteSignature && canonicalJson(stored.body) === canonicalBody) {
          return { state: existing.state, waiting: waitingSummary(roomId) };
        }
        throw new HttpError(409, "duplicate", `join request ${b.id} already exists`);
      }
      sql.run(
        `INSERT INTO room_joins (room, id, invite_pub, address, sign, request_json, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?)`,
        roomId, b.id, b.invitePub, b.address.toLowerCase(), b.sign, requestJson, t,
      );
      wakeNoLaterThan(roomId, Math.min(inviteRow.expires_at, t + LIMITS.keepDays * DAY));
      return { state: "waiting" as const, waiting: waitingSummary(roomId) };
    });

    const latestRoom = loadRoom(roomId) ?? row;
    const current = JSON.parse(latestRoom.current_json) as SignedRoomMembershipWire;
    const adminEmails = new Set(current.body.members.filter((m) => m.role === "admin").map((m) => emailOfAddress(m.address)));
    await wakeAccounts(
      roomId,
      { seq: latestRoom.last_seq, closesAt: latestRoom.closes_at, membersCount: current.body.members.length, mode: latestRoom.mode },
      current.body.members,
      adminEmails,
      { waiting: committed.waiting },
    );

    return json(201, { id: b.id, room: roomId, state: committed.state });
  }

  function listJoins(roomId: string, url: URL, caller: RoomCaller): Response {
    const row = requireRoom(roomId);
    const current = JSON.parse(row.current_json) as SignedRoomMembershipWire;
    const isAdmin = caller.sign !== null && isAdminSign(current.body.members, caller.sign);
    const reqId = url.searchParams.get("id");

    if (reqId !== null) {
      if (!ROOM_JOIN_ID.test(reqId)) throw new HttpError(404, "no_such_join", `no join request ${reqId}`);
      const joinRow = sql.all<JoinRow>("SELECT * FROM room_joins WHERE room = ? AND id = ?", roomId, reqId)[0];
      if (!joinRow) throw new HttpError(404, "no_such_join", `no join request ${reqId}`);
      if (!isAdmin && (caller.sign === null || joinRow.sign !== caller.sign)) {
        throw new HttpError(403, "not_authorized", "you cannot view this join request");
      }
      return json(200, { request: joinView(joinRow) });
    }

    if (!isAdmin) throw new HttpError(403, "not_room_admin", "only room admins can list join requests");
    const rows = sql.all<JoinRow>("SELECT * FROM room_joins WHERE room = ? ORDER BY created_at ASC", roomId);
    return json(200, { requests: rows.map(joinView) });
  }

  async function declineJoin(roomId: string, reqId: string, caller: RoomCaller): Promise<Response> {
    const row = requireRoom(roomId);
    const current = JSON.parse(row.current_json) as SignedRoomMembershipWire;
    if (caller.sign === null || !isAdminSign(current.body.members, caller.sign)) {
      throw new HttpError(403, "not_room_admin", "only room admins can decline join requests");
    }
    if (!ROOM_JOIN_ID.test(reqId)) throw new HttpError(404, "no_such_join", `no join request ${reqId}`);

    const waiting = sql.tx(() => {
      const joinRow = sql.all<JoinRow>("SELECT * FROM room_joins WHERE room = ? AND id = ?", roomId, reqId)[0];
      if (!joinRow) throw new HttpError(404, "no_such_join", `no join request ${reqId}`);
      if (joinRow.state === "approved") throw new HttpError(409, "already_approved", "join request was already approved");
      sql.run("UPDATE room_joins SET state = 'declined' WHERE room = ? AND id = ?", roomId, reqId);
      return waitingSummary(roomId);
    });

    const adminEmails = new Set(current.body.members.filter((m) => m.role === "admin").map((m) => emailOfAddress(m.address)));
    await wakeAccounts(
      roomId,
      { seq: row.last_seq, closesAt: row.closes_at, membersCount: current.body.members.length, mode: row.mode },
      current.body.members,
      adminEmails,
      { waiting },
    );

    return json(200, { id: reqId, state: "declined" });
  }

  async function sendMessage(roomId: string, request: Request, caller: RoomCaller): Promise<Response> {
    const raw = await readJson(request, LIMITS.roomRequestBytes);
    const envelope = roomEnvelopeIn(raw.envelope);
    const sealed = sealedV5In(raw.sealed);

    if (envelope.room !== roomId) throw new HttpError(400, "bad_envelope", "envelope room does not match route");
    if (!caller.sign) throw new HttpError(409, "keys_not_set", "this agent has no registered keys yet");
    if (caller.sign !== envelope.fromSign) {
      throw new HttpError(403, "actor_mismatch", "envelope fromSign does not match caller");
    }
    if (caller.address.toLowerCase() !== envelope.from.toLowerCase()) {
      throw new HttpError(409, "address_changed", `this agent's full address is ${caller.address}`);
    }

    const t = now();
    const day = new Date(t).toISOString().slice(0, 10);

    const committed = sql.tx(() => {
      const row = requireRoom(roomId);
      assertNotClosed(row);
      const current = JSON.parse(row.current_json) as SignedRoomMembershipWire;
      if (!isMemberSign(current.body.members, caller.sign!)) {
        throw new HttpError(403, "not_room_member", "you are not a member of this room");
      }

      const existing = sql.all<{ seq: number; epoch: number; payload_json: string; created_at: number }>(
        "SELECT seq, epoch, payload_json, created_at FROM room_events WHERE room = ? AND msg_id = ?",
        roomId, envelope.id,
      )[0];
      if (existing) {
        const stored = JSON.parse(existing.payload_json) as { envelope: RoomEnvelope; sealed: SealedV5 };
        if (stored.sealed.signature === sealed.signature && stored.envelope.fromSign === envelope.fromSign) {
          return {
            seq: existing.seq,
            epoch: existing.epoch,
            at: existing.created_at,
            closesAt: row.closes_at,
            mode: row.mode,
            members: current.body.members,
            waiting: waitingSummary(roomId),
          };
        }
        throw new HttpError(409, "duplicate", `a message with id ${envelope.id} already exists`);
      }

      if (envelope.epoch !== row.epoch || envelope.membersHash !== row.members_hash) {
        throw new HttpError(409, "stale_epoch", `room is at epoch ${row.epoch}`, { currentEpoch: row.epoch });
      }

      const keyBoxes = new Set(sealed.keys.map((k) => k.box));
      for (const m of current.body.members) {
        if (!keyBoxes.has(m.box)) {
          throw new HttpError(400, "missing_member_keys", "sealed.keys must include every current member box key");
        }
      }

      const sentToday = sql.all<{ sent: number }>(
        "SELECT sent FROM room_quota WHERE room = ? AND account = ? AND day = ?",
        roomId, caller.account, day,
      )[0]?.sent ?? 0;
      if (sentToday >= LIMITS.messagesPerDay) {
        throw new HttpError(429, "rate_limited", "too many messages in this room today");
      }
      sql.run(
        `INSERT INTO room_quota (room, account, day, sent) VALUES (?, ?, ?, 1)
         ON CONFLICT (room, account, day) DO UPDATE SET sent = sent + 1`,
        roomId, caller.account, day,
      );

      const seq = row.last_seq + 1;
      sql.run(
        `INSERT INTO room_events (room, seq, kind, epoch, msg_id, actor_sign, payload_json, created_at)
         VALUES (?, ?, 'message', ?, ?, ?, ?, ?)`,
        roomId, seq, row.epoch, envelope.id, envelope.fromSign, JSON.stringify({ envelope, sealed }), t,
      );
      sql.run("UPDATE rooms SET last_seq = ?, updated_at = ? WHERE room = ?", seq, t, roomId);
      advanceRead(roomId, caller.sign!, seq);
      wakeNoLaterThan(roomId, t + LIMITS.keepDays * DAY);

      return {
        seq,
        epoch: row.epoch,
        at: t,
        closesAt: row.closes_at,
        mode: row.mode,
        members: current.body.members,
        waiting: waitingSummary(roomId),
      };
    });

    const memberEmails = new Set(committed.members.map((m) => emailOfAddress(m.address)));
    await wakeAccounts(
      roomId,
      { seq: committed.seq, closesAt: committed.closesAt, membersCount: committed.members.length, mode: committed.mode },
      committed.members,
      memberEmails,
      { waiting: committed.waiting, readBy: { account: caller.account, agent: caller.agent, seq: committed.seq } },
    );

    return json(201, {
      id: envelope.id,
      room: roomId,
      seq: committed.seq,
      epoch: committed.epoch,
      at: committed.at,
    });
  }

  function listEvents(roomId: string, url: URL, caller: RoomCaller): Response {
    const row = requireRoom(roomId);
    if (!caller.sign) throw new HttpError(403, "not_room_member", "you are not a member of this room");

    const current = JSON.parse(row.current_json) as SignedRoomMembershipWire;
    let maxSeq: number;
    if (isMemberSign(current.body.members, caller.sign)) {
      maxSeq = row.last_seq;
    } else {
      const history = sql.all<{ seq: number; payload_json: string }>(
        "SELECT seq, payload_json FROM room_events WHERE room = ? AND kind = 'membership' ORDER BY seq ASC",
        roomId,
      );
      let wasMember = false;
      let leaveSeq: number | null = null;
      for (const entry of history) {
        const signed = JSON.parse(entry.payload_json) as SignedRoomMembershipWire;
        const nowMember = isMemberSign(signed.body.members, caller.sign);
        if (wasMember && !nowMember) leaveSeq = entry.seq;
        wasMember = nowMember;
      }
      if (leaveSeq === null) throw new HttpError(403, "not_room_member", "you are not a member of this room");
      maxSeq = leaveSeq;
    }

    const afterRaw = url.searchParams.get("after");
    let after = 0;
    if (afterRaw !== null) {
      if (!/^\d{1,12}$/.test(afterRaw)) throw new HttpError(400, "bad_cursor", "after must be a non-negative integer");
      after = Number(afterRaw);
    }

    const limitRaw = url.searchParams.get("limit");
    let limit: number = LIMITS.listed;
    if (limitRaw !== null) {
      if (!/^\d{1,4}$/.test(limitRaw) || Number(limitRaw) < 1) {
        throw new HttpError(400, "bad_limit", "limit must be a positive integer");
      }
      limit = Math.min(Number(limitRaw), 200);
    }

    const rows = sql.all<EventRow>(
      `SELECT seq, kind, epoch, msg_id, actor_sign, payload_json, created_at
       FROM room_events
       WHERE room = ? AND seq > ? AND seq <= ?
       ORDER BY seq ASC
       LIMIT ?`,
      roomId, after, maxSeq, limit,
    );

    const readSeq = Math.min(readSeqOf(roomId, caller.sign), maxSeq);
    return json(200, {
      room: row.room,
      epoch: row.epoch,
      lastSeq: maxSeq,
      readSeq,
      closesAt: row.closes_at,
      events: rows.map(eventView),
    });
  }

  async function markRead(roomId: string, request: Request, caller: RoomCaller): Promise<Response> {
    const raw = await readJson(request, LIMITS.roomRequestBytes);
    if (typeof raw.seq !== "number" || !Number.isInteger(raw.seq) || raw.seq < 0) {
      throw new HttpError(400, "bad_seq", "seq must be a non-negative integer");
    }
    const row = requireRoom(roomId);
    const current = JSON.parse(row.current_json) as SignedRoomMembershipWire;
    if (!caller.sign || !isMemberSign(current.body.members, caller.sign)) {
      throw new HttpError(403, "not_room_member", "you are not a member of this room");
    }

    const clamped = Math.min(raw.seq, row.last_seq);
    const readSeq = sql.tx(() => advanceRead(roomId, caller.sign!, clamped));
    await mailboxes.of(caller.account).roomRead(roomId, caller.agent, readSeq);
    return json(200, { room: roomId, readSeq });
  }

  async function dispatch(roomId: string, request: Request, caller: RoomCaller): Promise<Response> {
    const url = new URL(request.url);
    const route = parseRoomRoute(request.method, pathOf(url));
    if (!route) throw new HttpError(404, "not_found");
    if (route.kind !== "create" && route.room !== roomId) {
      throw new HttpError(404, "no_such_room");
    }
    switch (route.kind) {
      case "create":
        return createRoom(roomId, request, caller);
      case "get":
        return getRoom(roomId, url, caller);
      case "invites":
        return addInvite(roomId, request, caller);
      case "membership":
        return updateMembership(roomId, request, caller);
      case "join":
        return submitJoin(roomId, request, caller);
      case "joins":
        return listJoins(roomId, url, caller);
      case "decline":
        return declineJoin(roomId, route.reqId, caller);
      case "messages":
        return sendMessage(roomId, request, caller);
      case "events":
        return listEvents(roomId, url, caller);
      case "read":
        return markRead(roomId, request, caller);
    }
  }

  function roomOf(roomId: string): Room {
    return {
      async handle(request, caller) {
        try {
          return await dispatch(roomId, request, caller);
        } catch (e) {
          const reply = replyOf(e);
          return json(reply.status, reply.body);
        }
      },
      async cleanup() {
        const t = now();
        const cutoff = t - LIMITS.keepDays * DAY;
        const today = new Date(t).toISOString().slice(0, 10);
        sql.tx(() => {
          sql.run("DELETE FROM room_events WHERE room = ? AND kind = 'message' AND created_at <= ?", roomId, cutoff);
          sql.run("DELETE FROM room_invites WHERE room = ? AND expires_at <= ? AND uses = 0", roomId, t);
          sql.run(
            `DELETE FROM room_joins WHERE room = ? AND (
               created_at <= ? OR (
                 state = 'waiting' AND NOT EXISTS (
                   SELECT 1 FROM room_invites i
                   WHERE i.room = room_joins.room AND i.invite_pub = room_joins.invite_pub AND i.expires_at > ?
                 )
               )
             )`,
            roomId, cutoff, t,
          );
          sql.run("DELETE FROM room_quota WHERE room = ? AND day < ?", roomId, today);
        });
      },
    };
  }

  return {
    rooms: { of: roomOf },
    roomIds: () => sql.all<{ room: string }>("SELECT room FROM rooms").map((r) => r.room),
    cleanupDue(roomId) {
      const oldestMsg = sql.all<{ at: number | null }>(
        "SELECT MIN(created_at) AS at FROM room_events WHERE room = ? AND kind = 'message'",
        roomId,
      )[0]?.at ?? null;
      const soonestInvite = sql.all<{ at: number | null }>(
        "SELECT MIN(expires_at) AS at FROM room_invites WHERE room = ? AND uses = 0",
        roomId,
      )[0]?.at ?? null;
      const oldestJoin = sql.all<{ at: number | null }>(
        "SELECT MIN(created_at) AS at FROM room_joins WHERE room = ?",
        roomId,
      )[0]?.at ?? null;
      const due = Math.min(
        oldestMsg === null ? Infinity : oldestMsg + LIMITS.keepDays * DAY,
        soonestInvite ?? Infinity,
        oldestJoin === null ? Infinity : oldestJoin + LIMITS.keepDays * DAY,
      );
      return due === Infinity ? null : due;
    },
  };
}
