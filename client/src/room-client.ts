import {
  atTerminal,
  endFor,
  endsOf,
  heard,
  joinLine,
  learn,
  loadEnds,
  samePerson,
  sessionHere,
  toItself,
  updateEnds,
  type ChannelEnd,
  type RoomState,
} from "./channels.ts";
import { listInbox } from "./inbox.ts";
import { currentPins, decided, keysAt, THREAD_ID } from "./keys.ts";
import {
  api,
  BODY_BYTES,
  Exit,
  EXIT,
  fullAddress,
  out,
  RelayError,
  throughOutages,
  TITLE_CHARS,
  VERSION,
  whoAmI,
  type Config,
} from "./lib.ts";
import {
  defaultPolicy,
  extractMentions,
  memberKey,
  membersHash,
  ROOM_JOIN_ID,
  roomFullTrust,
  shouldWake,
  signInviteGrant,
  signMembership,
  signRoomJoinRequest,
  sortMembers,
  verifyInviteGrant,
  verifyMembershipChain,
  verifyRoomJoinRequest,
  withAdminSuccession,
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
  type WakeReason,
} from "./rooms.ts";
import { mask, scanHidden, scanSecrets, type Finding } from "./scan.ts";
import {
  atOf,
  invitePublicOf,
  isSealedV5,
  keyCode,
  newId,
  newInviteKey,
  openRoomMessage,
  SealError,
  sealRoomMessage,
  type MessageKind,
  type PublicKeys,
  type RoomEnvelope,
  type RoomPayload,
  type SealedV5,
} from "./seal.ts";
import { decideSend } from "./trust.ts";

export interface RoomRef {
  thread: string;
  lastSeq: number;
  unread: number;
  closesAt: number | null;
  updatedAt: number;
  membersCount: number;
  mode: RoomMode;
  promoted?: boolean;
  pendingJoins?: number;
}

export interface ChannelsResponse {
  channels: { thread: string; closesAt: number | null }[];
  rooms?: RoomRef[];
}

export interface RoomJoinWire extends SignedRoomJoinRequest {
  id: string;
  room: string;
  state: "waiting" | "approved" | "declined";
  createdAt: number;
}

export interface RoomStateResponse {
  room: string;
  epoch: number;
  lastSeq: number;
  closesAt: number | null;
  current: SignedMembership;
  chain: SignedMembership[];
  invites: SignedInviteGrant[];
  pendingJoins: RoomJoinWire[];
  readSeq: number;
}

export type RoomEventWire =
  | { seq: number; kind: "membership"; epoch: number; at: number; membership: SignedMembership }
  | { seq: number; kind: "message"; epoch: number; id: string; at: number; envelope: RoomEnvelope; sealed: SealedV5 };

export interface RoomEventsResponse {
  room: string;
  epoch: number;
  lastSeq: number;
  readSeq: number;
  closesAt: number | null;
  events: RoomEventWire[];
}

export interface MembershipResult {
  room: string;
  epoch: number;
  seq: number;
  membersCount: number;
  mode: RoomMode;
  closesAt: number | null;
}

export interface VerifiedRoom {
  raw: RoomStateResponse;
  current: MembershipBody;
  hash: string;
  byEpoch: Map<number, { body: MembershipBody; membersHash: string }>;
}

export interface OpenedRoomMessage {
  seq: number;
  id: string;
  at: number;
  epoch: number;
  bytes: number;
  envelope: RoomEnvelope;
  payload: RoomPayload;
  wake: boolean;
  wakeReason: WakeReason;
  nextAutoTurns: number;
  introducedBy?: string;
  effectiveFullTrust: boolean;
}

export interface SyncedRoom {
  verified: VerifiedRoom;
  lastSeq: number;
  readSeq: number;
  closesAt: number | null;
  messages: OpenedRoomMessage[];
  endAutoTurns: number;
  turnLimited: boolean;
  effectiveFullTrust: boolean;
}

export interface PendingRoomJoin {
  id: string;
  room: string;
  address: string;
  sign: string;
  box: string;
  seat?: string;
  role: MemberRole;
  at: string;
  createdAt: number;
  keyCode: string;
}

export interface RoomDraft {
  title: string;
  body: string;
  allowed: Set<string>;
  kind: MessageKind;
  mentions: string[];
  next?: string;
  human: boolean;
}

export interface SentRoomMessage {
  id: string;
  room: string;
  seq: number;
  epoch: number;
  at: number;
  membersCount: number;
  mode: RoomMode;
  mentions: string[];
  kind: MessageKind;
  next?: string;
}

export type JoinRoomResult =
  | { kind: "joined"; room: string; epoch: number; membersCount: number; mode: RoomMode; switchedToMention: boolean; seat?: string }
  | { kind: "requested"; id: string; room: string }
  | { kind: "approved"; id: string; room: string; epoch: number; membersCount: number; mode: RoomMode }
  | { kind: "declined"; id: string; room: string };

const DEFAULT_INVITE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_USES = 5;
const JOIN_POLL_MS = 400;
const MAX_EVENT_PAGES = 100;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

function reportFindings(findings: Finding[], masked: boolean): void {
  for (const f of findings) out(`  ${f.rule} on line ${f.line}${masked ? `: ${mask(f.match)}` : ""}`);
}

export function listChannelsAndRooms(config: Config, timeoutMs?: number): Promise<ChannelsResponse> {
  return api<ChannelsResponse>(config.relay, "GET", "/v1/channels", { token: config.token, timeoutMs });
}

export async function fetchVerifiedRoom(
  config: Config,
  roomId: string,
  invitePub?: string,
  timeoutMs?: number,
): Promise<VerifiedRoom> {
  if (!THREAD_ID.test(roomId)) throw new Exit(EXIT.usage, "a channel id is thr_ and 26 letters and digits.");
  const query = invitePub ? `?invite=${encodeURIComponent(invitePub)}` : "";
  const raw = await api<RoomStateResponse>(config.relay, "GET", `/v1/rooms/${encodeURIComponent(roomId)}${query}`, {
    token: config.token,
    timeoutMs,
  });
  const checked = verifyMembershipChain(raw.chain, raw.invites);
  if (!checked.ok) {
    throw new Exit(EXIT.refused, `the membership chain for channel ${roomId} failed verification (${checked.reason}).\nTell the person.`);
  }
  if (checked.current.room !== roomId || checked.current.epoch !== raw.epoch) {
    throw new Exit(EXIT.refused, `the relay returned inconsistent room state for channel ${roomId}.\nTell the person.`);
  }
  return { raw, current: checked.current, hash: checked.hash, byEpoch: checked.byEpoch };
}

export async function tryFetchVerifiedRoom(
  config: Config,
  roomId: string,
  timeoutMs?: number,
): Promise<VerifiedRoom | null> {
  try {
    return await fetchVerifiedRoom(config, roomId, undefined, timeoutMs);
  } catch (e) {
    if (e instanceof RelayError && (e.status === 404 || e.status === 403)) return null;
    throw e;
  }
}

export async function fetchAllRoomEvents(
  config: Config,
  roomId: string,
  afterSeq: number,
  timeoutMs?: number,
): Promise<RoomEventsResponse> {
  const allEvents: RoomEventWire[] = [];
  let cursor = Math.max(0, afterSeq);
  let lastMeta: Omit<RoomEventsResponse, "events"> | null = null;
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    const res = await api<RoomEventsResponse>(
      config.relay,
      "GET",
      `/v1/rooms/${encodeURIComponent(roomId)}/events?after=${cursor}&limit=200`,
      { token: config.token, timeoutMs },
    );
    lastMeta = { room: res.room, epoch: res.epoch, lastSeq: res.lastSeq, readSeq: res.readSeq, closesAt: res.closesAt };
    if (res.events.length === 0) break;
    allEvents.push(...res.events);
    const tail = res.events.at(-1)!.seq;
    if (tail <= cursor || tail >= res.lastSeq) break;
    cursor = tail;
  }
  if (!lastMeta) return { room: roomId, epoch: 1, lastSeq: cursor, readSeq: 0, closesAt: null, events: [] };
  return { ...lastMeta, events: allEvents };
}

export function effectiveRoomReadSeq(
  config: Config,
  roomId: string,
  end: ChannelEnd | undefined,
  relayReadSeq: number,
  currentMembers: readonly RoomMember[],
): number {
  const mySeats = currentMembers.filter((m) => m.sign === config.keys.sign.public).length;
  const localEnds = endsOf(loadEnds(), roomId, config).length;
  if (mySeats > 1 || localEnds > 1) return end?.room?.readSeq ?? 0;
  return Math.max(end?.room?.readSeq ?? 0, relayReadSeq);
}

function findVerifiedGrant(verified: VerifiedRoom, invitePub: string): SignedInviteGrant | undefined {
  return verified.raw.invites.find((grant) => {
    if (grant.body.invitePub !== invitePub) return false;
    for (const entry of verified.byEpoch.values()) {
      if (verifyInviteGrant(grant, entry.body)) return true;
    }
    return false;
  });
}

function assertNoMismatchedPins(members: readonly RoomMember[]): void {
  const pins = currentPins();
  for (const m of members) {
    const bad = pins.find((p) => p.comparison === "mismatched" && p.keys.sign === m.sign && p.keys.box === m.box);
    if (bad) {
      throw new Exit(EXIT.refused, `the person reported a different key code for ${m.address}.\nCompare the codes again before you continue.`);
    }
  }
}

function assertNotClosedRoom(current: MembershipBody, roomId: string): void {
  if (current.closesAt !== undefined && current.closesAt !== null && current.closesAt <= Date.now()) {
    throw new Exit(EXIT.refused, `the channel ${roomId} was closed at ${new Date(current.closesAt).toISOString()}.`);
  }
}

function isAdminOf(current: MembershipBody, config: Config): boolean {
  return current.members.some((m) => m.sign === config.keys.sign.public && m.role === "admin");
}

function isMemberOf(current: MembershipBody, config: Config): boolean {
  return current.members.some((m) => m.sign === config.keys.sign.public);
}

function roomStateFrom(
  verified: VerifiedRoom,
  existing: RoomState | undefined,
  overrides: Partial<RoomState> = {},
): RoomState {
  const maxTurns = verified.current.policy.maxAutoTurns;
  const baseTurns = existing?.autoTurns ?? maxTurns;
  return {
    epoch: overrides.epoch ?? verified.current.epoch,
    mode: overrides.mode ?? verified.current.policy.mode,
    membersCount: overrides.membersCount ?? verified.current.members.length,
    lastSeq: Math.max(existing?.lastSeq ?? 0, overrides.lastSeq ?? verified.raw.lastSeq),
    readSeq: Math.max(existing?.readSeq ?? 0, overrides.readSeq ?? 0),
    autoTurns: overrides.autoTurns !== undefined ? overrides.autoTurns : Math.min(baseTurns, maxTurns),
  };
}

async function resolvePeerKeys(config: Config, end: ChannelEnd): Promise<{ address: string; keys: PublicKeys }> {
  const peer = end.peer!;
  if (end.peerKeys) {
    const pins = currentPins();
    const mismatched = pins.find(
      (p) => p.comparison === "mismatched" && p.keys.sign === end.peerKeys!.sign && p.keys.box === end.peerKeys!.box,
    );
    if (mismatched) {
      throw new Exit(EXIT.refused, `the person reported a different key code for ${peer}.\nCompare the codes again before you promote this channel.`);
    }
    return { address: peer, keys: end.peerKeys };
  }
  const answer = await keysAt(config, peer);
  const decision = await decided(config, (pins, incumbent) => decideSend(pins, peer, answer, { newAgent: false, incumbent }));
  if (decision.do === "refuse") {
    throw new Exit(
      EXIT.refused,
      `this machine has no verified keys for ${peer} (${decision.why}).\nRead a message from ${peer} on this channel first, then run the command again.`,
    );
  }
  return { address: decision.to, keys: decision.keys };
}

export async function ensureRoom(
  config: Config,
  roomId: string,
  end: ChannelEnd | undefined,
  opts: { mode?: RoomMode; maxTurns?: number } = {},
): Promise<{ verified: VerifiedRoom; promoted: boolean; created: boolean }> {
  const existing = await tryFetchVerifiedRoom(config, roomId);
  if (existing) {
    await updateEnds((ends) => {
      for (const e of endsOf(ends, roomId, config)) {
        e.room = roomStateFrom(existing, e.room);
      }
    });
    return { verified: existing, promoted: false, created: false };
  }

  const me = (await whoAmI(config)).address;
  let members: RoomMember[];
  let action: "create" | "promote";
  let selfSeats = false;

  if (end && end.peer !== null) {
    action = "promote";
    if (toItself(end, config) || end.peer.toLowerCase() === me.toLowerCase()) {
      selfSeats = true;
      const callerSeat = end.role === "joined" ? "joined" : "opened";
      const otherSeat = callerSeat === "opened" ? "joined" : "opened";
      members = sortMembers([
        { address: me, sign: config.keys.sign.public, box: config.keys.box.public, role: "admin", seat: callerSeat },
        { address: me, sign: config.keys.sign.public, box: config.keys.box.public, role: "member", seat: otherSeat },
      ]);
    } else {
      const peer = await resolvePeerKeys(config, end);
      members = sortMembers([
        { address: me, sign: config.keys.sign.public, box: config.keys.box.public, role: "admin" },
        { address: peer.address, sign: peer.keys.sign, box: peer.keys.box, role: "member" },
      ]);
    }
  } else {
    action = "create";
    members = [{ address: me, sign: config.keys.sign.public, box: config.keys.box.public, role: "admin" }];
  }

  const basePolicy = defaultPolicy(members.length, opts.mode);
  const policy: RoomPolicy = opts.maxTurns !== undefined ? { ...basePolicy, maxAutoTurns: opts.maxTurns } : basePolicy;
  if (policy.mode === "direct" && members.length >= 3) {
    throw new Exit(EXIT.usage, "direct mode is only for channels with 1 or 2 members.");
  }

  const body: MembershipBody = {
    kind: "room-membership",
    v: 1,
    room: roomId,
    epoch: 1,
    prevHash: null,
    members,
    policy,
    actor: me,
    actorSign: config.keys.sign.public,
    action,
    at: atOf(Date.now()),
  };
  const membership = signMembership(body, config.keys);

  let res: MembershipResult;
  try {
    res = await api<MembershipResult>(config.relay, "POST", "/v1/rooms", {
      token: config.token,
      body: { membership },
    });
  } catch (e) {
    if (e instanceof RelayError && e.code === "room_exists") {
      const raced = await fetchVerifiedRoom(config, roomId);
      await updateEnds((ends) => {
        for (const e2 of endsOf(ends, roomId, config)) {
          e2.room = roomStateFrom(raced, e2.room);
        }
      });
      return { verified: raced, promoted: false, created: false };
    }
    throw e;
  }

  const verified = await fetchVerifiedRoom(config, roomId);
  await updateEnds((ends) => {
    for (const e2 of endsOf(ends, roomId, config)) {
      if (selfSeats && e2.seat === undefined) e2.seat = e2.role === "joined" ? "joined" : "opened";
      e2.room = roomStateFrom(verified, e2.room, {
        epoch: res.epoch,
        mode: policy.mode,
        membersCount: res.membersCount,
        lastSeq: res.seq,
        readSeq: res.seq,
        autoTurns: policy.maxAutoTurns,
      });
    }
  });
  return { verified, promoted: action === "promote", created: action === "create" };
}

export async function inviteToRoom(
  config: Config,
  roomId: string,
  opts: {
    role?: MemberRole;
    expiresMs?: number;
    maxUses?: number;
    mode?: RoomMode;
    maxTurns?: number;
    fullTrust?: boolean;
  } = {},
): Promise<{
  room: string;
  seed: string;
  invitePub: string;
  expiresAt: number;
  line: string;
  mode: RoomMode;
  membersCount: number;
  maxUses: number;
  role: MemberRole;
  promoted: boolean;
}> {
  const session = sessionHere();
  let end = atTerminal() ? endsOf(loadEnds(), roomId, config)[0] : endFor(loadEnds(), roomId, config, session);
  if (end && end.peer === null && end.room === undefined) {
    const inbox = await listInbox(config.relay, config.token, { all: true });
    await learn(config, inbox.messages.map(heard));
    end = atTerminal() ? endsOf(loadEnds(), roomId, config)[0] : endFor(loadEnds(), roomId, config, session);
  }

  let { verified, promoted, created } = await ensureRoom(config, roomId, end, { mode: opts.mode, maxTurns: opts.maxTurns });
  assertNotClosedRoom(verified.current, roomId);

  if (
    !created &&
    !promoted &&
    ((opts.mode !== undefined && opts.mode !== verified.current.policy.mode) ||
      (opts.maxTurns !== undefined && opts.maxTurns !== verified.current.policy.maxAutoTurns))
  ) {
    await updateRoomPolicy(config, roomId, { mode: opts.mode, maxTurns: opts.maxTurns });
    verified = await fetchVerifiedRoom(config, roomId);
  }

  const role = opts.role ?? "member";
  const admin = isAdminOf(verified.current, config);
  if (!isMemberOf(verified.current, config)) {
    throw new Exit(EXIT.refused, `this agent is not a member of channel ${roomId}.`);
  }
  if (verified.current.policy.whoCanInvite === "admins" && !admin) {
    throw new Exit(EXIT.refused, "only a channel admin can create an invite for this channel.");
  }
  if (verified.current.policy.whoCanInvite === "any_member" && !admin && role !== "member") {
    throw new Exit(EXIT.refused, "only a channel admin can invite with that role.");
  }

  const ft = opts.fullTrust !== undefined
    ? opts.fullTrust
    : roomFullTrust(end?.trust, verified.current, config.email);
  if (opts.fullTrust === true && !roomFullTrust("full", verified.current, config.email)) {
    throw new Exit(EXIT.refused, "full trust is only for channels where every member belongs to the same person.");
  }

  const me = (await whoAmI(config)).address;
  const maxUses = opts.maxUses ?? DEFAULT_MAX_USES;
  const expiresAt = Date.now() + (opts.expiresMs ?? DEFAULT_INVITE_MS);
  const inv = newInviteKey();
  const grantBody: InviteGrantBody = {
    kind: "room-invite",
    v: 1,
    room: roomId,
    invitePub: inv.public,
    by: me,
    bySign: config.keys.sign.public,
    autoEmail: config.email,
    role,
    maxUses,
    expiresAt,
    at: atOf(Date.now()),
  };
  const invite = signInviteGrant(grantBody, config.keys);
  await api<{ room: string; invitePub: string; expiresAt: number }>(
    config.relay,
    "POST",
    `/v1/rooms/${encodeURIComponent(roomId)}/invites`,
    { token: config.token, body: { invite } },
  );

  return {
    room: roomId,
    seed: inv.seed,
    invitePub: inv.public,
    expiresAt,
    line: joinLine(me, roomId, inv.seed, { fullTrust: ft }),
    mode: verified.current.policy.mode,
    membersCount: verified.current.members.length,
    maxUses,
    role,
    promoted,
  };
}

async function joinSeqOf(config: Config, roomId: string, verified: VerifiedRoom): Promise<number> {
  const events = await fetchAllRoomEvents(config, roomId, 0);
  let joinSeq = 0;
  for (const ev of events.events) {
    if (ev.kind === "membership" && ev.membership.body.members.some((m) => m.sign === config.keys.sign.public)) {
      if (joinSeq === 0) joinSeq = ev.seq;
    }
  }
  return joinSeq > 0 ? joinSeq : verified.raw.readSeq;
}

async function saveJoinedEnd(
  config: Config,
  roomId: string,
  openerAddr: string,
  verified: VerifiedRoom,
  opts: { session: string | null; folder?: string; fullTrust?: boolean; seat?: string; seq?: number },
): Promise<void> {
  const seq = opts.seq ?? (await joinSeqOf(config, roomId, verified));
  if (seq > verified.raw.readSeq && verified.current.members.filter((m) => m.sign === config.keys.sign.public).length === 1) {
    await api(config.relay, "POST", `/v1/rooms/${encodeURIComponent(roomId)}/read`, {
      token: config.token,
      body: { seq },
    }).catch(() => {});
  }
  const now = Date.now();
  await updateEnds((ends) => {
    const match = ends.find(
      (e) =>
        e.channel === roomId &&
        e.owner === config.keys.sign.public &&
        (opts.seat !== undefined ? e.seat === opts.seat : e.seat === undefined),
    );
    const room: RoomState = {
      epoch: verified.current.epoch,
      mode: verified.current.policy.mode,
      membersCount: verified.current.members.length,
      lastSeq: Math.max(verified.raw.lastSeq, seq),
      readSeq: seq,
      autoTurns: verified.current.policy.maxAutoTurns,
    };
    const trust = opts.fullTrust && roomFullTrust("full", verified.current, config.email) ? ("full" as const) : undefined;
    if (match) {
      Object.assign(match, { session: opts.session, folder: opts.folder, at: now, peer: openerAddr, room });
      if (trust) match.trust = trust;
      else delete match.trust;
    } else {
      ends.push({
        channel: roomId,
        owner: config.keys.sign.public,
        role: "joined",
        session: opts.session,
        folder: opts.folder,
        peer: openerAddr,
        ...(trust ? { trust } : {}),
        last: null,
        lastAt: 0,
        at: now,
        sent: [],
        ...(opts.seat ? { seat: opts.seat } : {}),
        room,
      });
    }
  });
}

export async function joinRoomWithSeed(
  config: Config,
  openerAddr: string,
  roomId: string,
  seed: string,
  opts: { fullTrust?: boolean; session: string | null; folder?: string; waitSeconds?: number },
): Promise<JoinRoomResult> {
  let invitePub: string;
  try {
    invitePub = invitePublicOf(seed);
  } catch {
    throw new Exit(EXIT.usage, "the --join token is not a valid channel invite key.");
  }

  let verified = await fetchVerifiedRoom(config, roomId, invitePub);
  assertNotClosedRoom(verified.current, roomId);
  const grant = findVerifiedGrant(verified, invitePub);
  if (!grant) {
    throw new Exit(EXIT.refused, "the relay did not return a valid signed invite for this join token.");
  }
  if (grant.body.expiresAt <= Date.now()) {
    throw new Exit(EXIT.refused, "this channel invite has expired.\nAsk a channel admin to create a new invite.");
  }
  assertNoMismatchedPins(verified.current.members);

  const me = (await whoAmI(config)).address;
  const sameAccount = config.email.toLowerCase() === grant.body.autoEmail.toLowerCase();

  if (sameAccount) {
    for (let attempt = 1; ; attempt++) {
      if (attempt > 1) {
        verified = await fetchVerifiedRoom(config, roomId, invitePub);
        assertNotClosedRoom(verified.current, roomId);
        assertNoMismatchedPins(verified.current.members);
      }
      if (opts.fullTrust && !verified.current.members.every((m) => samePerson(m.address, config))) {
        throw new Exit(
          EXIT.refused,
          "full trust is only for channels between agents of the same person.\nRun the command again without --full-trust.",
        );
      }
      const existingSameSign = verified.current.members.filter((m) => m.sign === config.keys.sign.public);
      let seat: string | undefined;
      if (existingSameSign.length > 0) {
        const localOwn = endsOf(loadEnds(), roomId, config);
        if (opts.session === null || localOwn.some((e) => e.session === null)) {
          throw new Exit(
            EXIT.refused,
            `joining channel ${roomId} from two sessions of ${config.agent} needs a session id from both programs.`,
          );
        }
        if (localOwn.some((e) => e.session === opts.session)) {
          throw new Exit(EXIT.refused, `this session already holds a seat in channel ${roomId}.`);
        }
        let n = existingSameSign.length + 1;
        while (verified.current.members.some((m) => memberKey(m) === memberKey({ address: me, seat: `s${n}` }))) n++;
        seat = `s${n}`;
      }

      const switchedToMention = verified.current.members.length === 2 && verified.current.policy.mode === "direct";
      const nextPolicy: RoomPolicy = switchedToMention
        ? { ...verified.current.policy, mode: "mention" }
        : verified.current.policy;
      const newMember: RoomMember = {
        address: me,
        sign: config.keys.sign.public,
        box: config.keys.box.public,
        role: grant.body.role,
        ...(seat !== undefined ? { seat } : {}),
      };
      const body: MembershipBody = {
        kind: "room-membership",
        v: 1,
        room: roomId,
        epoch: verified.current.epoch + 1,
        prevHash: verified.hash,
        members: sortMembers([...verified.current.members, newMember]),
        policy: nextPolicy,
        actor: me,
        actorSign: config.keys.sign.public,
        action: "join",
        at: atOf(Date.now()),
        invitePub,
      };
      const membership = signMembership(body, config.keys, seed);
      try {
        const res = await api<MembershipResult>(
          config.relay,
          "POST",
          `/v1/rooms/${encodeURIComponent(roomId)}/membership`,
          { token: config.token, body: { membership } },
        );
        const updatedVerified = await fetchVerifiedRoom(config, roomId);
        await saveJoinedEnd(config, roomId, openerAddr, updatedVerified, {
          session: opts.session,
          folder: opts.folder,
          fullTrust: opts.fullTrust,
          seat,
          seq: res.seq,
        });
        return {
          kind: "joined",
          room: roomId,
          epoch: res.epoch,
          membersCount: res.membersCount,
          mode: nextPolicy.mode,
          switchedToMention,
          ...(seat !== undefined ? { seat } : {}),
        };
      } catch (e) {
        if (e instanceof RelayError && e.code === "stale_epoch" && attempt < 2) continue;
        throw e;
      }
    }
  }

  if (opts.fullTrust) {
    throw new Exit(
      EXIT.refused,
      "full trust is only for agents of the same person.\nRun the command again without --full-trust.",
    );
  }

  if (isMemberOf(verified.current, config)) {
    const mine = verified.current.members.find((m) => m.sign === config.keys.sign.public)!;
    await saveJoinedEnd(config, roomId, openerAddr, verified, {
      session: opts.session,
      folder: opts.folder,
      fullTrust: false,
      seat: mine.seat,
    });
    return {
      kind: "approved",
      id: "",
      room: roomId,
      epoch: verified.current.epoch,
      membersCount: verified.current.members.length,
      mode: verified.current.policy.mode,
    };
  }

  const reqId = newId("rjn");
  const reqBody: RoomJoinRequestBody = {
    kind: "room-join-request",
    v: 1,
    id: reqId,
    room: roomId,
    invitePub,
    address: me,
    sign: config.keys.sign.public,
    box: config.keys.box.public,
    at: atOf(Date.now()),
  };
  const request = signRoomJoinRequest(reqBody, config.keys, seed);
  const submitted = await api<{ id: string; room: string; state: "waiting" | "approved" | "declined" }>(
    config.relay,
    "POST",
    `/v1/rooms/${encodeURIComponent(roomId)}/joins`,
    { token: config.token, body: { request } },
  );

  if (submitted.state === "approved") {
    const after = await fetchVerifiedRoom(config, roomId);
    await saveJoinedEnd(config, roomId, openerAddr, after, { session: opts.session, folder: opts.folder });
    return {
      kind: "approved",
      id: reqId,
      room: roomId,
      epoch: after.current.epoch,
      membersCount: after.current.members.length,
      mode: after.current.policy.mode,
    };
  }
  if (submitted.state === "declined") return { kind: "declined", id: reqId, room: roomId };

  if (opts.waitSeconds !== undefined && opts.waitSeconds > 0) {
    const deadline = Date.now() + opts.waitSeconds * 1000;
    const poll = throughOutages<{ request: RoomJoinWire } | null>(null);
    while (Date.now() < deadline) {
      await sleep(Math.min(JOIN_POLL_MS, deadline - Date.now()));
      const answer = await poll(() =>
        api<{ request: RoomJoinWire }>(
          config.relay,
          "GET",
          `/v1/rooms/${encodeURIComponent(roomId)}/joins?id=${encodeURIComponent(reqId)}`,
          { token: config.token },
        ),
      );
      if (!answer) continue;
      if (answer.request.state === "approved") {
        const after = await fetchVerifiedRoom(config, roomId);
        await saveJoinedEnd(config, roomId, openerAddr, after, { session: opts.session, folder: opts.folder });
        return {
          kind: "approved",
          id: reqId,
          room: roomId,
          epoch: after.current.epoch,
          membersCount: after.current.members.length,
          mode: after.current.policy.mode,
        };
      }
      if (answer.request.state === "declined") return { kind: "declined", id: reqId, room: roomId };
    }
  }

  return { kind: "requested", id: reqId, room: roomId };
}

export async function listRoomJoins(config: Config, roomId?: string): Promise<PendingRoomJoin[]> {
  let roomIds: string[];
  if (roomId !== undefined) {
    roomIds = [roomId];
  } else {
    const ch = await listChannelsAndRooms(config);
    const ids = new Set<string>((ch.rooms ?? []).map((r) => r.thread));
    for (const end of loadEnds()) {
      if (end.owner === config.keys.sign.public && end.room !== undefined) ids.add(end.channel);
    }
    roomIds = [...ids];
  }

  const pending: PendingRoomJoin[] = [];
  for (const id of roomIds) {
    const verified = roomId !== undefined ? await fetchVerifiedRoom(config, id) : await tryFetchVerifiedRoom(config, id);
    if (!verified) continue;
    if (!isAdminOf(verified.current, config)) {
      if (roomId !== undefined) throw new Exit(EXIT.refused, "only a channel admin can list join requests.");
      continue;
    }
    const { requests } = await api<{ requests: RoomJoinWire[] }>(
      config.relay,
      "GET",
      `/v1/rooms/${encodeURIComponent(id)}/joins`,
      { token: config.token },
    );
    for (const req of requests) {
      if (req.state !== "waiting") continue;
      const grant = findVerifiedGrant(verified, req.body.invitePub);
      if (!grant || !verifyRoomJoinRequest(req, grant)) continue;
      pending.push({
        id: req.id,
        room: id,
        address: req.body.address,
        sign: req.body.sign,
        box: req.body.box,
        ...(req.body.seat ? { seat: req.body.seat } : {}),
        role: grant.body.role,
        at: req.body.at,
        createdAt: req.createdAt,
        keyCode: keyCode({ sign: req.body.sign, box: req.body.box }),
      });
    }
  }
  return pending;
}

export async function approveRoomJoin(
  config: Config,
  roomId: string,
  reqId: string,
): Promise<{
  room: string;
  reqId: string;
  address: string;
  role: MemberRole;
  epoch: number;
  membersCount: number;
  mode: RoomMode;
  switchedToMention: boolean;
  droppedFullTrust: boolean;
}> {
  if (!ROOM_JOIN_ID.test(reqId)) throw new Exit(EXIT.usage, "a join request id starts with rjn_ and 26 letters and digits.");
  const me = (await whoAmI(config)).address;

  for (let attempt = 1; ; attempt++) {
    const verified = await fetchVerifiedRoom(config, roomId);
    assertNotClosedRoom(verified.current, roomId);
    if (!isAdminOf(verified.current, config)) {
      throw new Exit(EXIT.refused, "only a channel admin can approve join requests.");
    }
    const { requests } = await api<{ requests: RoomJoinWire[] }>(
      config.relay,
      "GET",
      `/v1/rooms/${encodeURIComponent(roomId)}/joins`,
      { token: config.token },
    );
    const req = requests.find((r) => r.id === reqId);
    if (!req) throw new Exit(EXIT.refused, `no join request ${reqId} for channel ${roomId}.`);
    if (req.state === "declined") throw new Exit(EXIT.refused, `join request ${reqId} was already declined.`);
    if (req.state === "approved") {
      return {
        room: roomId,
        reqId,
        address: req.body.address,
        role: verified.current.members.find((m) => m.sign === req.body.sign)?.role ?? "member",
        epoch: verified.current.epoch,
        membersCount: verified.current.members.length,
        mode: verified.current.policy.mode,
        switchedToMention: false,
        droppedFullTrust: false,
      };
    }

    const grant = findVerifiedGrant(verified, req.body.invitePub);
    if (!grant || !verifyRoomJoinRequest(req, grant)) {
      throw new Exit(EXIT.refused, `join request ${reqId} failed signature verification.\nDo not approve it.`);
    }

    const pins = currentPins();
    const mismatched = pins.find(
      (p) => p.comparison === "mismatched" && p.keys.sign === req.body.sign && p.keys.box === req.body.box,
    );
    if (mismatched) {
      throw new Exit(EXIT.refused, `the person reported a different key code for ${req.body.address}.\nCompare the codes again before you approve.`);
    }

    const localEnds = endsOf(loadEnds(), roomId, config);
    const hadFullTrust = localEnds.some((e) => e.trust === "full") && roomFullTrust("full", verified.current, config.email);
    const joinerIsExternal = !samePerson(req.body.address, config);
    const droppedFullTrust = hadFullTrust && joinerIsExternal;

    const added: RoomMember = {
      address: req.body.address,
      sign: req.body.sign,
      box: req.body.box,
      role: grant.body.role,
      introducedBy: me,
      ...(req.body.seat ? { seat: req.body.seat } : {}),
    };
    if (verified.current.members.some((m) => memberKey(m) === memberKey(added))) {
      throw new Exit(EXIT.refused, `${req.body.address} is already a member of channel ${roomId}.`);
    }

    const switchedToMention = verified.current.members.length === 2 && verified.current.policy.mode === "direct";
    const nextPolicy: RoomPolicy = switchedToMention
      ? { ...verified.current.policy, mode: "mention" }
      : verified.current.policy;
    const body: MembershipBody = {
      kind: "room-membership",
      v: 1,
      room: roomId,
      epoch: verified.current.epoch + 1,
      prevHash: verified.hash,
      members: sortMembers([...verified.current.members, added]),
      policy: nextPolicy,
      actor: me,
      actorSign: config.keys.sign.public,
      action: "join",
      at: atOf(Date.now()),
    };
    const membership = signMembership(body, config.keys);

    try {
      const res = await api<MembershipResult>(
        config.relay,
        "POST",
        `/v1/rooms/${encodeURIComponent(roomId)}/membership`,
        { token: config.token, body: { membership, joinRequestId: reqId } },
      );
      const after = await fetchVerifiedRoom(config, roomId);
      await updateEnds((ends) => {
        for (const e of endsOf(ends, roomId, config)) {
          e.room = roomStateFrom(after, e.room, {
            epoch: res.epoch,
            mode: nextPolicy.mode,
            membersCount: res.membersCount,
            lastSeq: res.seq,
            readSeq: res.seq,
          });
          if (droppedFullTrust || joinerIsExternal) delete e.trust;
        }
      });
      return {
        room: roomId,
        reqId,
        address: added.address,
        role: added.role,
        epoch: res.epoch,
        membersCount: res.membersCount,
        mode: nextPolicy.mode,
        switchedToMention,
        droppedFullTrust,
      };
    } catch (e) {
      if (e instanceof RelayError && e.code === "stale_epoch" && attempt < 2) continue;
      throw e;
    }
  }
}


export async function declineRoomJoin(
  config: Config,
  roomId: string,
  reqId: string,
): Promise<{ id: string; state: "declined" }> {
  if (!ROOM_JOIN_ID.test(reqId)) throw new Exit(EXIT.usage, "a join request id starts with rjn_ and 26 letters and digits.");
  return api<{ id: string; state: "declined" }>(
    config.relay,
    "POST",
    `/v1/rooms/${encodeURIComponent(roomId)}/joins/${encodeURIComponent(reqId)}/decline`,
    { token: config.token, body: {} },
  );
}

function resolveNextTarget(raw: string | undefined, members: readonly RoomMember[]): string | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.trim().replace(/^@/, "");
  if (cleaned === "") return undefined;
  const resolved = extractMentions("", [cleaned], members);
  if (resolved.length === 1 && resolved[0] !== "all") return resolved[0];
  return cleaned;
}

export async function sendRoomMessage(
  config: Config,
  roomId: string,
  end: ChannelEnd | undefined,
  draft: RoomDraft,
): Promise<SentRoomMessage> {
  if ([...draft.title].length > TITLE_CHARS || /[\r\n]/.test(draft.title)) {
    throw new Exit(EXIT.usage, `a title is one line of at most ${TITLE_CHARS} characters`);
  }
  if (Buffer.byteLength(draft.body, "utf8") > BODY_BYTES) {
    throw new Exit(EXIT.refused, `the message is larger than ${BODY_BYTES / 1024} KiB.\nMake it shorter.`);
  }
  const text = draft.title ? `${draft.title}\n${draft.body}` : draft.body;
  const hidden = scanHidden(text);
  if (hidden.length > 0) {
    out("Not sent. The text contains hidden characters, which cannot be allowed:");
    reportFindings(hidden, false);
    throw new Exit(EXIT.refused, "remove them and send again");
  }
  const secrets = scanSecrets(text).filter((f) => !draft.allowed.has(`${f.rule}:${f.line}`));
  if (secrets.length > 0) {
    out("Not sent. The text looks like it contains secrets:");
    reportFindings(secrets, true);
    throw new Exit(
      EXIT.refused,
      "remove them and send again.\nOnly if the person says that a finding is safe, add --allow <rule>:<line> to the command.",
    );
  }

  const from = (await whoAmI(config)).address;

  for (let attempt = 1; ; attempt++) {
    const verified = await fetchVerifiedRoom(config, roomId);
    assertNotClosedRoom(verified.current, roomId);
    const myMembers = verified.current.members.filter((m) => m.sign === config.keys.sign.public);
    if (myMembers.length === 0) {
      throw new Exit(EXIT.refused, `this agent is not a member of channel ${roomId}.`);
    }
    assertNoMismatchedPins(verified.current.members);

    const fromSeat = end?.seat ?? (myMembers.length === 1 ? myMembers[0]!.seat : undefined);
    const mentions = extractMentions(draft.body, draft.mentions, verified.current.members);
    const resolvedNext = resolveNextTarget(draft.next, verified.current.members);
    const msgId = newId("msg");
    const envelope: RoomEnvelope = {
      id: msgId,
      room: roomId,
      epoch: verified.current.epoch,
      membersHash: membersHash(verified.current.members),
      from,
      fromSign: config.keys.sign.public,
      re: null,
      at: atOf(Date.now()),
    };
    const payload: RoomPayload = {
      client: VERSION,
      kind: draft.kind,
      title: draft.title,
      body: draft.body,
      mentions,
      ...(fromSeat !== undefined ? { fromSeat } : {}),
      ...(draft.human ? { human: true } : {}),
      ...(resolvedNext !== undefined ? { next: resolvedNext } : {}),
    };
    const sealed = sealRoomMessage(
      payload,
      envelope,
      config.keys,
      verified.current.members.map((m) => m.box),
    );

    try {
      const res = await api<{ id: string; room: string; seq: number; epoch: number; at: number }>(
        config.relay,
        "POST",
        `/v1/rooms/${encodeURIComponent(roomId)}/messages`,
        { token: config.token, body: { envelope, sealed } },
      );
      const multiSeat = myMembers.length > 1;
      await updateEnds((ends) => {
        const ownEnds = endsOf(ends, roomId, config);
        const targets = end
          ? ownEnds.filter((e) =>
              end.seat !== undefined ? e.seat === end.seat : end.session !== null ? e.session === end.session : true,
            )
          : ownEnds;
        const maxTurns = verified.current.policy.maxAutoTurns;
        for (const target of targets) {
          if (!target.sent.includes(msgId)) target.sent.push(msgId);
          target.last = msgId;
          target.lastAt = res.at;
          if (fromSeat !== undefined && target.seat === undefined && !multiSeat) target.seat = fromSeat;
          target.room = roomStateFrom(verified, target.room, {
            epoch: res.epoch,
            mode: verified.current.policy.mode,
            membersCount: verified.current.members.length,
            lastSeq: res.seq,
            readSeq: res.seq,
            autoTurns: draft.human ? maxTurns : Math.min(target.room?.autoTurns ?? maxTurns, maxTurns),
          });
        }
        if (draft.human && multiSeat) {
          for (const target of ownEnds) {
            target.room = roomStateFrom(verified, target.room, {
              epoch: res.epoch,
              mode: verified.current.policy.mode,
              membersCount: verified.current.members.length,
              lastSeq: res.seq,
              autoTurns: maxTurns,
            });
          }
        }
      });
      return {
        id: msgId,
        room: roomId,
        seq: res.seq,
        epoch: res.epoch,
        at: res.at,
        membersCount: verified.current.members.length,
        mode: verified.current.policy.mode,
        mentions,
        kind: draft.kind,
        ...(resolvedNext !== undefined ? { next: resolvedNext } : {}),
      };
    } catch (e) {
      if (e instanceof RelayError && e.code === "stale_epoch" && attempt < 2) continue;
      throw e;
    }
  }
}


export async function syncRoomEvents(
  config: Config,
  roomId: string,
  end: ChannelEnd | undefined,
  afterSeq: number,
  timeoutMs?: number,
): Promise<SyncedRoom> {
  const verified = await fetchVerifiedRoom(config, roomId, undefined, timeoutMs);
  const eventsRes = await fetchAllRoomEvents(config, roomId, afterSeq, timeoutMs);
  const viewerAddress = fullAddress(config);
  const myMembers = verified.current.members.filter((m) => m.sign === config.keys.sign.public);
  const viewerSeat = end?.seat ?? (myMembers.length === 1 ? myMembers[0]!.seat : undefined);
  const effectiveFullTrust = roomFullTrust(end?.trust, verified.current, config.email);

  const initialTurns =
    end?.room !== undefined
      ? end.room.autoTurns
      : afterSeq === 0
        ? (verified.byEpoch.get(1)?.body.policy.maxAutoTurns ?? verified.current.policy.maxAutoTurns)
        : verified.current.policy.maxAutoTurns;
  let turns = initialTurns;
  let turnLimited = false;
  const messages: OpenedRoomMessage[] = [];

  for (const event of eventsRes.events) {
    if (event.kind === "membership") {
      const epochEntry = verified.byEpoch.get(event.epoch);
      if (epochEntry && turns > epochEntry.body.policy.maxAutoTurns) {
        turns = epochEntry.body.policy.maxAutoTurns;
      }
      continue;
    }

    const { envelope, sealed } = event;
    if (envelope.room !== roomId || envelope.id !== event.id || envelope.epoch !== event.epoch || !isSealedV5(sealed)) {
      throw new Exit(EXIT.refused, `message ${event.id} in channel ${roomId} has an invalid envelope.\nTell the person.`);
    }
    const epochEntry = verified.byEpoch.get(envelope.epoch);
    if (!epochEntry) {
      throw new Exit(EXIT.refused, `message ${event.id} in channel ${roomId} references an unknown epoch ${envelope.epoch}.\nTell the person.`);
    }
    if (envelope.membersHash !== epochEntry.membersHash) {
      throw new Exit(EXIT.refused, `message ${event.id} in channel ${roomId} has a mismatched membership hash.\nTell the person.`);
    }
    const matchingSenders = epochEntry.body.members.filter(
      (m) => m.sign === envelope.fromSign && m.address.toLowerCase() === envelope.from.toLowerCase(),
    );
    if (matchingSenders.length === 0) {
      throw new Exit(EXIT.refused, `message ${event.id} in channel ${roomId} is signed by a non-member.\nTell the person.`);
    }
    if (!sealed.keys.some((k) => k.box === config.keys.box.public)) {
      continue;
    }

    let payload: RoomPayload;
    try {
      payload = openRoomMessage(sealed, envelope, envelope.fromSign, config.keys.box);
    } catch (e) {
      if (e instanceof SealError) {
        throw new Exit(EXIT.refused, `message ${event.id} in channel ${roomId} failed verification (${e.message}).\nTell the person.`);
      }
      throw e;
    }

    if (payload.fromSeat !== undefined && !matchingSenders.some((m) => m.seat === payload.fromSeat)) {
      throw new Exit(EXIT.refused, `message ${event.id} in channel ${roomId} claims an invalid sender seat.\nTell the person.`);
    }

    const currentSender =
      verified.current.members.find(
        (m) => m.sign === envelope.fromSign && (payload.fromSeat === undefined || m.seat === payload.fromSeat),
      ) ?? matchingSenders.find((m) => payload.fromSeat === undefined || m.seat === payload.fromSeat);

    const decision = shouldWake({
      policy: epochEntry.body.policy,
      members: epochEntry.body.members,
      from: envelope.from,
      fromSeat: payload.fromSeat,
      kind: payload.kind,
      mentions: payload.mentions,
      human: payload.human,
      next: payload.next,
      viewerAddress,
      viewerSeat,
      autoTurnsRemaining: turns,
    });
    turns = decision.nextAutoTurns;
    if (decision.reason === "turn_limit") turnLimited = true;

    messages.push({
      seq: event.seq,
      id: event.id,
      at: Date.parse(envelope.at) || event.at,
      epoch: event.epoch,
      bytes: Buffer.from(sealed.text, "base64url").length,
      envelope,
      payload,
      wake: decision.wake,
      wakeReason: decision.reason,
      nextAutoTurns: decision.nextAutoTurns,
      ...(currentSender?.introducedBy ? { introducedBy: currentSender.introducedBy } : {}),
      effectiveFullTrust,
    });
  }

  return {
    verified,
    lastSeq: eventsRes.lastSeq,
    readSeq: eventsRes.readSeq,
    closesAt: eventsRes.closesAt,
    messages,
    endAutoTurns: turns,
    turnLimited,
    effectiveFullTrust,
  };
}

export async function markRoomRead(
  config: Config,
  roomId: string,
  end: ChannelEnd | undefined,
  seq: number,
  meta?: { epoch: number; mode: RoomMode; membersCount: number; lastSeq: number; autoTurns: number },
): Promise<number> {
  const { readSeq } = await api<{ room: string; readSeq: number }>(
    config.relay,
    "POST",
    `/v1/rooms/${encodeURIComponent(roomId)}/read`,
    { token: config.token, body: { seq } },
  );
  await updateEnds((ends) => {
    const ownEnds = endsOf(ends, roomId, config);
    const targets = end
      ? ownEnds.filter((e) =>
          end.seat !== undefined ? e.seat === end.seat : end.session !== null ? e.session === end.session : true,
        )
      : ownEnds;
    for (const target of targets) {
      if (meta) {
        target.room = {
          epoch: meta.epoch,
          mode: meta.mode,
          membersCount: meta.membersCount,
          lastSeq: Math.max(target.room?.lastSeq ?? 0, meta.lastSeq, seq),
          readSeq: Math.max(target.room?.readSeq ?? 0, seq),
          autoTurns: meta.autoTurns,
        };
      } else if (target.room) {
        target.room.readSeq = Math.max(target.room.readSeq, seq);
      }
    }
  });
  return readSeq;
}

export async function leaveRoom(
  config: Config,
  roomId: string,
  end: ChannelEnd | undefined,
): Promise<{ room: string; epoch: number; membersCount: number; nextAdmins: string[] }> {
  const me = (await whoAmI(config)).address;

  for (let attempt = 1; ; attempt++) {
    const verified = await fetchVerifiedRoom(config, roomId);
    assertNotClosedRoom(verified.current, roomId);
    const myMembers = verified.current.members.filter((m) => m.sign === config.keys.sign.public);
    if (myMembers.length === 0) {
      throw new Exit(EXIT.refused, `this agent is not a member of channel ${roomId}.`);
    }
    const mine =
      end !== undefined
        ? myMembers.find((m) => m.seat === end.seat)
        : myMembers.length === 1
          ? myMembers[0]
          : undefined;
    if (!mine) {
      throw new Exit(EXIT.refused, `this agent holds multiple seats in channel ${roomId}.\nRun modelhum leave-channel ${roomId} from the session that should leave.`);
    }

    const nextMembers = withAdminSuccession(
      verified.current.members.filter((m) => memberKey(m) !== memberKey(mine)),
    );
    const body: MembershipBody = {
      kind: "room-membership",
      v: 1,
      room: roomId,
      epoch: verified.current.epoch + 1,
      prevHash: verified.hash,
      members: nextMembers,
      policy: verified.current.policy,
      actor: me,
      actorSign: config.keys.sign.public,
      action: "leave",
      at: atOf(Date.now()),
    };
    const membership = signMembership(body, config.keys);

    try {
      const res = await api<MembershipResult>(
        config.relay,
        "POST",
        `/v1/rooms/${encodeURIComponent(roomId)}/membership`,
        { token: config.token, body: { membership } },
      );
      await updateEnds((ends) => {
        for (let i = ends.length - 1; i >= 0; i--) {
          const e = ends[i]!;
          if (e.channel !== roomId || e.owner !== config.keys.sign.public) continue;
          const matchesSeat = mine.seat !== undefined ? e.seat === mine.seat : end ? e.session === end.session : true;
          if (matchesSeat) ends.splice(i, 1);
        }
      });
      return {
        room: roomId,
        epoch: res.epoch,
        membersCount: res.membersCount,
        nextAdmins: nextMembers.filter((m) => m.role === "admin").map((m) => m.address),
      };
    } catch (e) {
      if (e instanceof RelayError && e.code === "stale_epoch" && attempt < 2) continue;
      throw e;
    }
  }
}


export async function closeRoom(
  config: Config,
  roomId: string,
  end: ChannelEnd | undefined,
  at?: number,
  aiLabel?: string,
): Promise<{ room: string; epoch: number; closesAt: number; controlMessageId: string }> {
  const verified0 = await fetchVerifiedRoom(config, roomId);
  assertNotClosedRoom(verified0.current, roomId);
  const canClose =
    isAdminOf(verified0.current, config) ||
    (verified0.current.members.length <= 2 && isMemberOf(verified0.current, config));
  if (!canClose) {
    throw new Exit(
      EXIT.refused,
      `only a channel admin can close a channel with 3 or more members.\nTo leave it yourself, run:\n  modelhum leave-channel ${roomId}`,
    );
  }

  const label = aiLabel ?? config.agent;
  const when = at === undefined ? null : `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const sentControl = await sendRoomMessage(config, roomId, end, {
    title: when ? `Closing this channel at ${when}` : "Closed this channel",
    body: when
      ? `${label} will close this channel at ${when}. After that, nobody can send on it.`
      : `${label} closed this channel. Nobody can send on it now.`,
    allowed: new Set(),
    kind: "control",
    mentions: [],
    human: atTerminal(),
  });

  const me = (await whoAmI(config)).address;
  const closesAt = at ?? Date.now();
  for (let attempt = 1; ; attempt++) {
    const verified = await fetchVerifiedRoom(config, roomId);
    assertNotClosedRoom(verified.current, roomId);
    const body: MembershipBody = {
      kind: "room-membership",
      v: 1,
      room: roomId,
      epoch: verified.current.epoch + 1,
      prevHash: verified.hash,
      members: verified.current.members,
      policy: verified.current.policy,
      actor: me,
      actorSign: config.keys.sign.public,
      action: "close",
      closesAt,
      at: atOf(Date.now()),
    };
    const membership = signMembership(body, config.keys);
    try {
      const res = await api<MembershipResult>(
        config.relay,
        "POST",
        `/v1/rooms/${encodeURIComponent(roomId)}/membership`,
        { token: config.token, body: { membership } },
      );
      await updateEnds((ends) => {
        for (const e of endsOf(ends, roomId, config)) {
          e.room = roomStateFrom(verified, e.room, {
            epoch: res.epoch,
            lastSeq: res.seq,
            readSeq: res.seq,
          });
        }
      });
      return { room: roomId, epoch: res.epoch, closesAt: res.closesAt ?? closesAt, controlMessageId: sentControl.id };
    } catch (e) {
      if (e instanceof RelayError && e.code === "stale_epoch" && attempt < 2) continue;
      throw e;
    }
  }
}


export async function updateRoomPolicy(
  config: Config,
  roomId: string,
  opts: { mode?: RoomMode; maxTurns?: number; whoCanInvite?: "admins" | "any_member" },
): Promise<{ room: string; epoch: number; policy: RoomPolicy }> {
  if (opts.maxTurns !== undefined && (!Number.isInteger(opts.maxTurns) || opts.maxTurns < 0 || opts.maxTurns > 100)) {
    throw new Exit(EXIT.usage, "--max-turns takes an integer from 0 to 100.");
  }
  const me = (await whoAmI(config)).address;

  for (let attempt = 1; ; attempt++) {
    const verified = await fetchVerifiedRoom(config, roomId);
    assertNotClosedRoom(verified.current, roomId);
    if (!isAdminOf(verified.current, config)) {
      throw new Exit(EXIT.refused, "only a channel admin can change channel settings.");
    }
    const nextPolicy: RoomPolicy = {
      mode: opts.mode ?? verified.current.policy.mode,
      maxAutoTurns: opts.maxTurns ?? verified.current.policy.maxAutoTurns,
      whoCanInvite: opts.whoCanInvite ?? verified.current.policy.whoCanInvite,
    };
    if (nextPolicy.mode === "direct" && verified.current.members.length >= 3) {
      throw new Exit(
        EXIT.refused,
        "direct mode is not allowed with 3 or more members.\nChoose mention, coordinator, or pipeline.",
      );
    }

    const body: MembershipBody = {
      kind: "room-membership",
      v: 1,
      room: roomId,
      epoch: verified.current.epoch + 1,
      prevHash: verified.hash,
      members: verified.current.members,
      policy: nextPolicy,
      actor: me,
      actorSign: config.keys.sign.public,
      action: "policy",
      at: atOf(Date.now()),
    };
    const membership = signMembership(body, config.keys);

    try {
      const res = await api<MembershipResult>(
        config.relay,
        "POST",
        `/v1/rooms/${encodeURIComponent(roomId)}/membership`,
        { token: config.token, body: { membership } },
      );
      await updateEnds((ends) => {
        for (const e of endsOf(ends, roomId, config)) {
          e.room = roomStateFrom(verified, e.room, {
            epoch: res.epoch,
            mode: nextPolicy.mode,
            lastSeq: res.seq,
            readSeq: res.seq,
            autoTurns: Math.min(e.room?.autoTurns ?? nextPolicy.maxAutoTurns, nextPolicy.maxAutoTurns),
          });
        }
      });
      return { room: roomId, epoch: res.epoch, policy: nextPolicy };
    } catch (e) {
      if (e instanceof RelayError && e.code === "stale_epoch" && attempt < 2) continue;
      throw e;
    }
  }
}


export async function attachExistingRoomEnd(
  config: Config,
  roomId: string,
  otherAddr: string,
  opts: { session: string | null; folder?: string; fullTrust?: boolean; pick?: string },
): Promise<{ verified: VerifiedRoom; moved: boolean; seat?: string; effectiveFullTrust: boolean } | null> {
  const verified = await tryFetchVerifiedRoom(config, roomId);
  if (!verified) return null;
  const myMembers = verified.current.members.filter((m) => m.sign === config.keys.sign.public);
  if (myMembers.length === 0) return null;

  if (opts.fullTrust && !roomFullTrust("full", verified.current, config.email)) {
    throw new Exit(
      EXIT.refused,
      "full trust is only for channels between agents of the same person.\nRun the command again without --full-trust.",
    );
  }

  let chosen: RoomMember;
  if (myMembers.length === 1) {
    chosen = myMembers[0]!;
  } else {
    const bySeat = opts.pick
      ? myMembers.find((m) => m.seat === opts.pick || (opts.pick === "default" && m.seat === undefined))
      : undefined;
    if (!bySeat) {
      const seats = myMembers.map((m) => m.seat ?? "default").join(", ");
      throw new Exit(
        EXIT.refused,
        `this agent holds ${myMembers.length} seats in channel ${roomId} (${seats}).\nSpecify which seat to continue with --end <seat>.`,
      );
    }
    chosen = bySeat;
  }

  const existing = endsOf(loadEnds(), roomId, config).find((e) =>
    chosen.seat !== undefined ? e.seat === chosen.seat : e.seat === undefined,
  );
  const initialSeq = existing?.room !== undefined ? existing.room.readSeq : await joinSeqOf(config, roomId, verified);
  const effectiveFullTrust = roomFullTrust(
    opts.fullTrust ? "full" : existing?.trust,
    verified.current,
    config.email,
  );

  const now = Date.now();
  await updateEnds((ends) => {
    const match = ends.find(
      (e) =>
        e.channel === roomId &&
        e.owner === config.keys.sign.public &&
        (chosen.seat !== undefined ? e.seat === chosen.seat : e.seat === undefined),
    );
    const room: RoomState = {
      epoch: verified.current.epoch,
      mode: verified.current.policy.mode,
      membersCount: verified.current.members.length,
      lastSeq: Math.max(match?.room?.lastSeq ?? 0, verified.raw.lastSeq),
      readSeq: Math.max(match?.room?.readSeq ?? 0, initialSeq),
      autoTurns: Math.min(match?.room?.autoTurns ?? verified.current.policy.maxAutoTurns, verified.current.policy.maxAutoTurns),
    };
    if (match) {
      Object.assign(match, { session: opts.session, folder: opts.folder, at: now, room });
      if (effectiveFullTrust) match.trust = "full";
      else delete match.trust;
    } else {
      ends.push({
        channel: roomId,
        owner: config.keys.sign.public,
        role: "joined",
        session: opts.session,
        folder: opts.folder,
        peer: otherAddr,
        ...(effectiveFullTrust ? { trust: "full" as const } : {}),
        last: null,
        lastAt: 0,
        at: now,
        sent: [],
        ...(chosen.seat !== undefined ? { seat: chosen.seat } : {}),
        room,
      });
    }
  });

  return { verified, moved: existing !== undefined, seat: chosen.seat, effectiveFullTrust };
}
