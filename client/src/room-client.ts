import { readFileSync } from "node:fs";
import { join } from "node:path";
import { admitBatch } from "../../relay/src/wake-bucket.ts";
import { wakeLimit, type WakeLimit } from "./wake-limit.ts";
import {
  atTerminal,
  endFor,
  connectLine,
  endsOf,
  endTrust,
  endTrustAmong,
  heard,
  joinLine,
  learn,
  loadEnds,
  loadOpened,
  requireCovered,
  requireFreeEnd,
  samePerson,
  sessionHere,
  toItself,
  trustChoice,
  updateEnds,
  type ChannelEnd,
  type EndTrust,
  type Question,
  type RoomState,
} from "./channels.ts";
import type { Upload } from "./files.ts";
import { listInbox } from "./inbox.ts";
import { contactTrusts } from "./contact-trust.ts";
import { trustsNow } from "./contact-trust-commands.ts";
import { currentPins, decided, keysAt, THREAD_ID } from "./keys.ts";
import {
  api,
  AGENT_NAME,
  PROGRAMS,
  BODY_BYTES,
  Exit,
  EXIT,
  fullAddress,
  harness,
  home,
  out,
  RelayError,
  throughOutages,
  TITLE_CHARS,
  VERSION,
  whoAmI,
  withLock,
  writeAtomic,
  type Config,
} from "./lib.ts";
import {
  defaultPolicy,
  extractMentions,
  memberKey,
  targetOf,
  membershipHash,
  membersHash,
  ROOM_JOIN_ID,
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
  withAdminSuccession,
  type InviteGrantBody,
  type MemberRole,
  type MembershipBody,
  type PeerIdentity,
  type RoomJoinRequestBody,
  type RoomMember,
  type RoomMode,
  type RoomPolicy,
  type RoomWatermarkData,
  type SignedInviteGrant,
  type SignedMembership,
  type SignedRoomJoinRequest,
  type WakeReason,
} from "./rooms.ts";
import { mask, scanHidden, scanSecrets, type Finding } from "./scan.ts";
import {
  atOf,
  invitePublicOf,
  MAX_ROOM_MEMBERS,
  isDigest,
  keyHash,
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
  type Exchange,
  type SealedV5,
} from "./seal.ts";
import { collectWakes, flushRemoteWakes, hasWake, learnWakes, myWake, toldWake, wakeMembers } from "./wake.ts";
import { sessionName } from "./sessions.ts";
import { decideSend, trustCovers, type AskedTrust, type TrustChoice } from "./trust.ts";
import { folderHere } from "./sessions.ts";
import { COMMAND } from "./flavor.ts";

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
  retryAt?: number;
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
  exchange?: Exchange;
  question?: Question;
  upload?: Upload;
  title: string;
  body: string;
  allowed: Set<string>;
  kind: MessageKind;
  mentions: string[];
  next?: string;
  human: boolean;
}

export interface SentRoomMessage {
  respondent?: { target: string; peerSign: string };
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
  /** The messages for this agent that came before this one and were unread. The send marked them read. */
  missed: OpenedRoomMessage[];
  /** The members whose AI this machine called, and what went wrong. */
  woken: { address: string; failure: string | null; retryAt?: number }[];
}

export type JoinRoomResult =
  | { kind: "joined"; room: string; epoch: number; membersCount: number; mode: RoomMode; switchedToMention: boolean; seat?: string; localName?: string; current: MembershipBody }
  | { kind: "requested"; id: string; room: string }
  | { kind: "approved"; current: MembershipBody; id: string; room: string; epoch: number; membersCount: number; mode: RoomMode }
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

export interface ExpectedPromotionPeer {
  peer: string | null;
  peerKeys?: PublicKeys;
}

const watermarksFile = () => join(home(), "room-watermarks.json");
const watermarksLock = () => join(home(), "room-watermarks.lock");
const watermarkKey = (roomId: string, ownerSign: string) => `${roomId}:${ownerSign}`;

function isWatermark(raw: unknown): raw is RoomWatermarkData {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const w = raw as Partial<RoomWatermarkData>;
  if (
    typeof w.epoch !== "number" || !Number.isInteger(w.epoch) || w.epoch < 0 ||
    !(w.epochHash === null || isDigest(w.epochHash)) ||
    typeof w.lastSeq !== "number" || !Number.isInteger(w.lastSeq) || w.lastSeq < 0 ||
    typeof w.epochAtLastSeq !== "number" || !Number.isInteger(w.epochAtLastSeq) || w.epochAtLastSeq < 0 ||
    typeof w.epochSeqs !== "object" || w.epochSeqs === null || Array.isArray(w.epochSeqs)
  ) return false;
  for (const [k, v] of Object.entries(w.epochSeqs)) {
    if (!/^[1-9]\d*$/.test(k) || typeof v !== "number" || !Number.isInteger(v) || v < 1) return false;
  }
  return true;
}

function loadAllWatermarks(): Record<string, RoomWatermarkData> {
  let text: string;
  try {
    text = readFileSync(watermarksFile(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Exit(EXIT.refused, `${watermarksFile()} cannot be read.\nTell the person.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Exit(EXIT.refused, `${watermarksFile()} cannot be read.\nTell the person.`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Exit(EXIT.refused, `${watermarksFile()} has an invalid format.\nTell the person.`);
  }
  const out: Record<string, RoomWatermarkData> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (!isWatermark(v)) {
      throw new Exit(EXIT.refused, `${watermarksFile()} contains an invalid room watermark.\nTell the person.`);
    }
    out[k] = {
      epoch: v.epoch,
      epochHash: v.epochHash,
      epochSeqs: { ...v.epochSeqs },
      lastSeq: v.lastSeq,
      epochAtLastSeq: v.epochAtLastSeq,
    };
  }
  return out;
}

export function loadRoomWatermark(roomId: string, ownerSign: string): RoomWatermarkData | null {
  return loadAllWatermarks()[watermarkKey(roomId, ownerSign)] ?? null;
}

export async function recordRoomWatermark(
  roomId: string,
  ownerSign: string,
  update: {
    epoch: number;
    epochHash: string;
    epochSeqs?: Record<string, number>;
    lastSeq?: number;
    epochAtLastSeq?: number;
  },
): Promise<RoomWatermarkData> {
  return withLock(watermarksLock(), () => {
    const store = loadAllWatermarks();
    const key = watermarkKey(roomId, ownerSign);
    const prev = store[key] ?? {
      epoch: 0,
      epochHash: null,
      epochSeqs: {},
      lastSeq: 0,
      epochAtLastSeq: 0,
    };
    if (update.epoch < prev.epoch) {
      throw new Exit(
        EXIT.refused,
        `the relay returned a rolled-back membership epoch for channel ${roomId} (${update.epoch} < ${prev.epoch}).\nTell the person.`,
      );
    }
    if (update.epoch === prev.epoch && prev.epochHash !== null && update.epochHash !== prev.epochHash) {
      throw new Exit(
        EXIT.refused,
        `the relay returned a conflicting membership history for channel ${roomId} at epoch ${prev.epoch}.\nTell the person.`,
      );
    }
    const mergedSeqs: Record<string, number> = { ...prev.epochSeqs };
    if (update.epochSeqs) {
      for (const [ep, seq] of Object.entries(update.epochSeqs)) {
        const existing = mergedSeqs[ep];
        if (existing !== undefined && existing !== seq) {
          throw new Exit(
            EXIT.refused,
            `the relay changed the sequence number for channel ${roomId} epoch ${ep} from ${existing} to ${seq}.\nTell the person.`,
          );
        }
        mergedSeqs[ep] = seq;
      }
    }
    let nextLastSeq = prev.lastSeq;
    let nextEpochAtLastSeq = prev.epochAtLastSeq;
    if (update.lastSeq !== undefined && update.lastSeq >= prev.lastSeq) {
      nextLastSeq = update.lastSeq;
      nextEpochAtLastSeq = Math.max(prev.epochAtLastSeq, update.epochAtLastSeq ?? update.epoch);
    }
    const next: RoomWatermarkData = {
      epoch: Math.max(prev.epoch, update.epoch),
      epochHash: update.epoch > prev.epoch || prev.epochHash === null ? update.epochHash : prev.epochHash,
      epochSeqs: mergedSeqs,
      lastSeq: nextLastSeq,
      epochAtLastSeq: nextEpochAtLastSeq,
    };
    store[key] = next;
    writeAtomic(watermarksFile(), `${JSON.stringify(store, null, 2)}\n`);
    return next;
  }, true);
}

function watermarkFromEnds(roomId: string, config: Config): Pick<RoomWatermarkData, "epoch" | "epochHash"> | null {
  let best: { epoch: number; epochHash: string | null } | null = null;
  for (const end of endsOf(loadEnds(), roomId, config)) {
    if (!end.room) continue;
    const candidateHash = end.room.epochHash ?? null;
    if (
      !best ||
      end.room.epoch > best.epoch ||
      (end.room.epoch === best.epoch && best.epochHash === null && candidateHash !== null)
    ) {
      best = { epoch: end.room.epoch, epochHash: candidateHash };
    }
  }
  return best;
}

function verifyLocal1to1Promotion(
  config: Config,
  roomId: string,
  epoch1: MembershipBody,
  expected1to1?: ExpectedPromotionPeer,
): void {
  const local1to1Ends = endsOf(loadEnds(), roomId, config).filter((e) => e.room === undefined);
  const localOpened = loadOpened().find((o) => o.channel === roomId && o.owner === config.keys.sign.public);
  if (local1to1Ends.length === 0 && localOpened === undefined && expected1to1 === undefined) return;

  const meAddr = fullAddress(config);
  const meId: PeerIdentity = { address: meAddr, sign: config.keys.sign.public, box: config.keys.box.public };
  const endWithPeer = local1to1Ends.find((e) => e.peer !== null);
  const peerAddr = endWithPeer?.peer ?? localOpened?.peer ?? expected1to1?.peer ?? null;
  const isSelf =
    local1to1Ends.some((e) => toItself(e, config)) ||
    (peerAddr !== null && peerAddr.toLowerCase() === meAddr.toLowerCase());

  if (peerAddr === null && !isSelf) {
    const ownUnjoinedCreate =
      epoch1.action === "create" &&
      epoch1.actorSign === meId.sign &&
      epoch1.actor.toLowerCase() === meAddr.toLowerCase() &&
      epoch1.members.every(
        (m) => m.sign === meId.sign && m.box === meId.box && m.address.toLowerCase() === meAddr.toLowerCase(),
      );
    if (ownUnjoinedCreate) return;
    const res = verifyPromotionAgainstPeer(epoch1, meId, null);
    if (!res.ok) {
      throw new Exit(
        EXIT.refused,
        `refused hijacked or invalid promotion of channel ${roomId} (${res.reason}).\nTell the person.`,
      );
    }
    return;
  }

  let knownPeer: PeerIdentity;
  if (isSelf) {
    knownPeer = meId;
  } else {
    const explicitKeys = endWithPeer?.peerKeys ?? localOpened?.peerKeys ?? expected1to1?.peerKeys;
    const pins = currentPins();
    if (explicitKeys) {
      const bad = pins.find(
        (p) => p.comparison === "mismatched" && p.keys.sign === explicitKeys.sign && p.keys.box === explicitKeys.box,
      );
      if (bad) {
        throw new Exit(
          EXIT.refused,
          `the person reported a different key code for ${peerAddr!}.\nCompare the codes again before you continue.`,
        );
      }
      knownPeer = { address: peerAddr!, sign: explicitKeys.sign, box: explicitKeys.box };
    } else {
      const pin = pins.find((p) => p.address?.toLowerCase() === peerAddr!.toLowerCase());
      if (!pin) {
        throw new Exit(
          EXIT.refused,
          `refused promotion of 1:1 channel ${roomId} because this machine has no verified keys for ${peerAddr!}.\nRead a verified message from ${peerAddr!} first.`,
        );
      }
      if (pin.comparison === "mismatched") {
        throw new Exit(
          EXIT.refused,
          `the person reported a different key code for ${peerAddr!}.\nCompare the codes again before you continue.`,
        );
      }
      knownPeer = { address: peerAddr!, sign: pin.keys.sign, box: pin.keys.box };
    }
  }

  const check = verifyPromotionAgainstPeer(epoch1, meId, knownPeer);
  if (!check.ok) {
    throw new Exit(
      EXIT.refused,
      `refused hijacked or invalid promotion of 1:1 channel ${roomId} (${check.reason}).\nTell the person.`,
    );
  }
}

function exactInitialEpochFor(wm: RoomWatermarkData | null, afterSeq: number): number | null {
  if (afterSeq === 0) return 0;
  if (!wm || wm.lastSeq < afterSeq || wm.epochAtLastSeq < 1) return null;
  let prevSeq = 0;
  let activeEpoch = 0;
  for (let ep = 1; ep <= wm.epochAtLastSeq; ep++) {
    const seq = wm.epochSeqs[String(ep)];
    if (seq === undefined || seq <= prevSeq || seq > wm.lastSeq) return null;
    prevSeq = seq;
    if (seq <= afterSeq) activeEpoch = ep;
  }
  return activeEpoch;
}

export async function fetchVerifiedRoom(
  config: Config,
  roomId: string,
  invitePub?: string,
  timeoutMs?: number,
  expected1to1?: ExpectedPromotionPeer,
): Promise<VerifiedRoom> {
  if (!THREAD_ID.test(roomId)) throw new Exit(EXIT.usage, "a channel id is thr_ and 26 letters and digits.");
  const query = invitePub ? `?invite=${keyHash(invitePub)}` : "";
  const raw = await api<RoomStateResponse>(config.relay, "GET", `/v1/rooms/${encodeURIComponent(roomId)}${query}`, {
    token: config.token,
    timeoutMs,
  });
  const checked = verifyMembershipChain(raw.chain, raw.invites);
  if (!checked.ok) {
    throw new Exit(EXIT.refused, `the membership chain for channel ${roomId} failed verification (${checked.reason}).\nTell the person.`);
  }
  if (
    checked.current.room !== roomId ||
    checked.current.epoch !== raw.epoch ||
    !raw.current?.body ||
    membershipHash(raw.current.body) !== checked.hash
  ) {
    throw new Exit(EXIT.refused, `the relay returned inconsistent room state for channel ${roomId}.\nTell the person.`);
  }

  const storedWm = loadRoomWatermark(roomId, config.keys.sign.public);
  const endsWm = watermarkFromEnds(roomId, config);
  if (storedWm === null && endsWm === null) {
    verifyLocal1to1Promotion(config, roomId, checked.byEpoch.get(1)!.body, expected1to1);
  }

  for (const wm of [storedWm, endsWm]) {
    const rb = verifyNoRollback(checked, wm);
    if (!rb.ok) {
      throw new Exit(
        EXIT.refused,
        `the relay returned a rolled-back or conflicting membership chain for channel ${roomId} (${rb.reason}).\nTell the person.`,
      );
    }
  }

  await withLock(watermarksLock(), () => {
    const store = loadAllWatermarks();
    const key = watermarkKey(roomId, config.keys.sign.public);
    const prev = store[key] ?? null;
    const rb = verifyNoRollback(checked, prev);
    if (!rb.ok) {
      throw new Exit(
        EXIT.refused,
        `the relay returned a rolled-back or conflicting membership chain for channel ${roomId} (${rb.reason}).\nTell the person.`,
      );
    }
    if (prev === null || checked.current.epoch > prev.epoch || prev.epochHash === null) {
      store[key] = {
        epoch: checked.current.epoch,
        epochHash: checked.hash,
        epochSeqs: prev?.epochSeqs ?? {},
        lastSeq: prev?.lastSeq ?? 0,
        epochAtLastSeq: prev?.epochAtLastSeq ?? 0,
      };
      writeAtomic(watermarksFile(), `${JSON.stringify(store, null, 2)}\n`);
    }
  }, true);

  const needsEndHash = endsOf(loadEnds(), roomId, config).some(
    (e) => e.room !== undefined && (e.room.epoch < checked.current.epoch || e.room.epochHash !== checked.hash),
  );
  if (needsEndHash) {
    await updateEnds((ends) => {
      for (const e of endsOf(ends, roomId, config)) {
        if (e.room !== undefined && checked.current.epoch >= e.room.epoch) {
          e.room = {
            ...e.room,
            epoch: checked.current.epoch,
            epochHash: checked.hash,
            mode: checked.current.policy.mode,
            membersCount: checked.current.members.length,
          };
        }
      }
    });
  }

  return { raw, current: checked.current, hash: checked.hash, byEpoch: checked.byEpoch };
}

export async function tryFetchVerifiedRoom(
  config: Config,
  roomId: string,
  timeoutMs?: number,
  expected1to1?: ExpectedPromotionPeer,
): Promise<VerifiedRoom | null> {
  try {
    return await fetchVerifiedRoom(config, roomId, undefined, timeoutMs, expected1to1);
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

/** The automatic turns that a member has left after these events, and the messages among them that this agent can open. */
export function replayTurns(
  config: Config,
  verified: VerifiedRoom,
  events: readonly RoomEventWire[],
  viewer: { address: string; seat?: string },
  start: number,
): { turns: number; opened: { seq: number; envelope: RoomEnvelope; payload: RoomPayload }[] } {
  const viewerAddress = viewer.address.toLowerCase();
  const another = viewerAddress !== fullAddress(config).toLowerCase();
  let turns = start;
  let present = true;
  let last = events[0]?.seq ?? 0;
  const opened: { seq: number; envelope: RoomEnvelope; payload: RoomPayload }[] = [];
  /** A message that this agent cannot read can have used a turn of another member. */
  const unread = (count: number) => {
    if (another) turns = Math.max(0, turns - count);
  };
  for (const event of events) {
    const epoch = verified.byEpoch.get(event.epoch)?.body;
    if (!epoch) continue;
    const gone = Math.max(0, event.seq - last - 1);
    last = event.seq;
    const wasPresent = present;
    present = epoch.members.some((m) => m.address.toLowerCase() === viewerAddress);
    if (!present) continue;
    if (wasPresent) unread(gone);
    else turns = epoch.policy.maxAutoTurns;
    turns = Math.min(turns, epoch.policy.maxAutoTurns);
    if (event.kind === "membership") continue;
    const { envelope, sealed } = event;
    const sender = epoch.members.find((m) => keyHash(m.sign) === envelope.fromSign);
    if (!sender || envelope.room !== verified.raw.room || envelope.epoch !== event.epoch || !isSealedV5(sealed) || !sealed.keys.some((k) => k.box === keyHash(config.keys.box.public))) {
      if (viewer.seat !== undefined || envelope.from.toLowerCase() !== viewerAddress) unread(1);
      continue;
    }
    try {
      const payload = openRoomMessage(sealed, envelope, sender.sign, config.keys.box);
      opened.push({ seq: event.seq, envelope, payload });
      turns = shouldWake({
        policy: epoch.policy,
        members: epoch.members,
        from: envelope.from,
        fromSeat: payload.fromSeat,
        kind: payload.kind,
        targeted: !!payload.exchange,
        mentions: payload.mentions,
        human: payload.human,
        next: payload.next,
        viewerAddress: viewer.address,
        viewerSeat: viewer.seat,
        autoTurnsRemaining: turns,
      }).nextAutoTurns;
    } catch {
      unread(1);
    }
  }
  return { turns, opened };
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
  return verified.raw.invites.find(
    (grant) => grant.body.invitePub === invitePub && verifyInviteGrant(grant, verified.current),
  );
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
    epochHash: overrides.epochHash ?? verified.hash,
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
  const trusted = await trustsNow(config, answer.address);
  const decision = await decided(config, (pins, incumbent) => decideSend(pins, peer, answer, { newAgent: false, trusted, incumbent }));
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

  await recordRoomWatermark(roomId, config.keys.sign.public, {
    epoch: res.epoch,
    epochHash: membershipHash(body),
    epochSeqs: { [String(res.epoch)]: res.seq },
    lastSeq: res.seq,
    epochAtLastSeq: res.epoch,
  });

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

export async function openRoomHere(
  config: Config,
  channel: string,
  opts: { mode: RoomMode; maxTurns?: number; trust: TrustChoice; localName?: string },
): Promise<VerifiedRoom> {
  const { verified } = await ensureRoom(config, channel, undefined, opts);
  await updateEnds((ends) => {
    ends.push({
      channel,
      owner: config.keys.sign.public,
      session: sessionHere(),
      localName: opts.localName,
      folder: folderHere(),
      peer: null,
      ...endTrust(opts.trust),
      last: null,
      lastAt: 0,
      at: Date.now(),
      sent: [],
      role: "opened",
      room: roomStateFrom(verified, undefined, { readSeq: verified.raw.lastSeq }),
    });
  });
  return verified;
}

export async function inviteToRoom(
  config: Config,
  roomId: string,
  opts: {
    role?: MemberRole;
    expiresMs?: number;
    installHint?: boolean;
    maxUses?: number;
    mode?: RoomMode;
    maxTurns?: number;
    trust?: TrustChoice;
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

  const allOwn = verified.current.members.every((m) => samePerson(m.address, config));
  const choice = end && allOwn ? trustChoice(end) : "account";
  const trust = opts.trust ?? (typeof choice === "object" ? "full" : choice);
  if (opts.trust === "full" && !allOwn) {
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
    line: joinLine(config.relay, me, roomId, inv.seed, { trust, installHint: opts.installHint }),
    mode: verified.current.policy.mode,
    membersCount: verified.current.members.length,
    maxUses,
    role,
    promoted,
  };
}

async function joinSeqOf(config: Config, roomId: string, verified: VerifiedRoom): Promise<number> {
  let current = verified;
  let events = await fetchAllRoomEvents(config, roomId, 0);
  if (events.epoch > current.current.epoch) {
    current = await fetchVerifiedRoom(config, roomId);
    events = await fetchAllRoomEvents(config, roomId, 0);
  }
  const order = validateEventStreamOrder({
    events: events.events,
    byEpoch: current.byEpoch,
    roomId,
    afterSeq: 0,
    initialEpoch: 0,
  });
  if (!order.ok) {
    throw new Exit(EXIT.refused, `channel ${roomId} event stream failed verification (${order.reason}).\nTell the person.`);
  }
  if (order.finalEpoch !== current.current.epoch) {
    throw new Exit(
      EXIT.refused,
      `channel ${roomId} event stream ended at epoch ${order.finalEpoch}, but verified membership is at epoch ${current.current.epoch}.\nTell the person.`,
    );
  }
  await recordRoomWatermark(roomId, config.keys.sign.public, {
    epoch: current.current.epoch,
    epochHash: current.hash,
    epochSeqs: order.epochSeqs,
    lastSeq: order.finalSeq,
    epochAtLastSeq: order.finalEpoch,
  });
  let joinSeq = 0;
  for (const ev of events.events) {
    if (ev.kind === "membership" && ev.membership.body.members.some((m) => m.sign === config.keys.sign.public)) {
      if (joinSeq === 0) joinSeq = ev.seq;
    }
  }
  return joinSeq > 0 ? joinSeq : current.raw.readSeq;
}

export function membersWithLocalNames(room: MembershipBody, ends = loadEnds()) {
  const local = ends.filter((end) => end.channel === room.room && end.localName);
  return room.members.map((member) => ({
    ...member,
    localName: local.find((e) => e.owner === member.sign && e.seat === member.seat)?.localName,
  }));
}

const reservedName = (name: string) => Object.hasOwn(PROGRAMS, name) || /^(all|everyone|opened|joined|default|s[0-9]+)$/.test(name);

export function parseLocalName(raw: string): string;
export function parseLocalName(raw: string | undefined): string | undefined;
export function parseLocalName(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const name = raw.toLowerCase();
  if (!AGENT_NAME.test(name)) {
    throw new Exit(EXIT.usage, "use 1 to 24 letters, digits or hyphens for the local name.\nStart and end with a letter or digit.");
  }
  if (reservedName(name)) {
    throw new Exit(EXIT.usage, `@${name} is reserved.\nChoose another local name.`);
  }
  return name;
}

function nameTaken(name: string, room: MembershipBody, ends: ChannelEnd[], current?: ChannelEnd): boolean {
  return extractMentions("", [name], room.members).length > 0 ||
    ends.some((e) => e !== current && e.channel === room.room && e.localName === name);
}

export function checkLocalName(name: string, room: MembershipBody, ends: ChannelEnd[], current?: ChannelEnd): void {
  if (nameTaken(name, room, ends, current)) {
    throw new Exit(EXIT.refused, `@${name} is already in use or reserved.\nChoose another local name.`);
  }
}

function joiningName(room: MembershipBody, session: string | null, requested?: string): string | undefined {
  const ends = loadEnds();
  if (requested !== undefined) {
    checkLocalName(requested, room, ends);
    return requested;
  }
  const program = harness();
  if (!session || (program !== "claude" && program !== "codex")) return undefined;
  const title = sessionName(session);
  if (!title || scanSecrets(title).length) return undefined;
  const task = title.toLowerCase().match(/[a-z][a-z0-9]*/g)?.join("-");
  if (!task) return undefined;
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const name = task.slice(0, 24 - suffix.length).replace(/-$/, "") + suffix;
    if (!reservedName(name) && !nameTaken(name, room, ends)) return name;
  }
}

async function saveJoinedEnd(
  config: Config,
  roomId: string,
  openerAddr: string,
  verified: VerifiedRoom,
  opts: { session: string | null; folder?: string; trust: TrustChoice; seat?: string; seq?: number; localName?: string },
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
      epochHash: verified.hash,
      mode: verified.current.policy.mode,
      membersCount: verified.current.members.length,
      lastSeq: Math.max(verified.raw.lastSeq, seq),
      readSeq: seq,
      autoTurns: verified.current.policy.maxAutoTurns,
    };
    const trust = endTrustAmong(opts.trust, verified.current.members, config);
    if (match) {
      requireFreeEnd(match, opts.session);
      Object.assign(match, { session: opts.session, folder: opts.folder, at: now, peer: openerAddr, room, ...trust });
    } else {
      ends.push({
        channel: roomId,
        owner: config.keys.sign.public,
        role: "joined",
        session: opts.session,
        folder: opts.folder,
        peer: openerAddr,
        ...trust,
        last: null,
        lastAt: 0,
        at: now,
        sent: [],
        localName: opts.localName,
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
  opts: { trust?: AskedTrust | "account"; session: string | null; folder?: string; waitSeconds?: number; localName?: string; localOpener?: { sign: string; current: () => boolean } },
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
  const requireTrust = () =>
    requireCovered(opts.trust === "account" ? undefined : opts.trust, verified.current.members.map((m) => m.address), config, roomId, (trust) => connectLine(openerAddr, roomId, { join: seed, trust }));

  if (opts.localOpener && (!sameAccount || grant.body.bySign !== opts.localOpener.sign || grant.body.by !== openerAddr || grant.body.maxUses !== 1)) {
    throw new Exit(EXIT.refused, "This invitation is not from the local account.");
  }
  if (sameAccount) {
    for (let attempt = 1; ; attempt++) {
      if (attempt > 1) {
        verified = await fetchVerifiedRoom(config, roomId, invitePub);
        assertNotClosedRoom(verified.current, roomId);
        if (!findVerifiedGrant(verified, invitePub)) {
          throw new Exit(EXIT.refused, "this channel invite is no longer valid.");
        }
        assertNoMismatchedPins(verified.current.members);
      }
      if (opts.localOpener && (verified.current.policy.mode !== "direct" || verified.current.members.length !== 1 ||
          verified.current.members[0]?.sign !== opts.localOpener.sign || verified.current.members[0].address !== openerAddr ||
          grant.body.expiresAt <= Date.now() || !opts.localOpener.current())) {
        throw new Exit(EXIT.refused, "The local session or its invitation changed.");
      }
      requireTrust();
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
      const localName = joiningName(body, opts.session, opts.localName);
      const membership = signMembership(body, config.keys, seed);
      try {
        const res = await api<MembershipResult>(
          config.relay,
          "POST",
          `/v1/rooms/${encodeURIComponent(roomId)}/membership`,
          { token: config.token, body: { membership } },
        );
        await recordRoomWatermark(roomId, config.keys.sign.public, {
          epoch: res.epoch,
          epochHash: membershipHash(body),
          epochSeqs: { [String(res.epoch)]: res.seq },
          lastSeq: res.seq,
          epochAtLastSeq: res.epoch,
        });
        const updatedVerified = await fetchVerifiedRoom(config, roomId);
        await saveJoinedEnd(config, roomId, openerAddr, updatedVerified, {
          session: opts.session,
          folder: opts.folder,
          trust: opts.trust ?? "account",
          seat,
          localName,
          seq: res.seq,
        });
        return {
          kind: "joined",
          current: updatedVerified.current,
          localName,
          room: roomId,
          epoch: res.epoch,
          membersCount: res.membersCount,
          mode: nextPolicy.mode,
          switchedToMention,
          ...(seat !== undefined ? { seat } : {}),
        };
      } catch (e) {
        if (e instanceof RelayError && e.code === "stale_epoch" && attempt < MAX_ROOM_MEMBERS) continue;
        throw e;
      }
    }
  }

  if (opts.localName !== undefined) throw new Exit(EXIT.usage, "--name is only for local sessions on your account.");
  requireTrust();

  if (isMemberOf(verified.current, config)) {
    const mine = verified.current.members.find((m) => m.sign === config.keys.sign.public)!;
    await saveJoinedEnd(config, roomId, openerAddr, verified, {
      session: opts.session,
      folder: opts.folder,
      trust: opts.trust ?? "account",
      seat: mine.seat,
    });
    return {
      kind: "approved",
      current: verified.current,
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
    await saveJoinedEnd(config, roomId, openerAddr, after, { session: opts.session, folder: opts.folder, trust: opts.trust ?? "account" });
    return {
      kind: "approved",
      current: after.current,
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
        await saveJoinedEnd(config, roomId, openerAddr, after, { session: opts.session, folder: opts.folder, trust: opts.trust ?? "account" });
        return {
          kind: "approved",
          current: after.current,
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
    const covers = (e: ChannelEnd) => trustCovers(trustChoice(e), req.body.address, config.email, contactTrusts());
    const droppedFullTrust = localEnds.some((e) => roomTrust(trustChoice(e), verified.current, config.email, pins, contactTrusts()).full && !covers(e));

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
      await recordRoomWatermark(roomId, config.keys.sign.public, {
        epoch: res.epoch,
        epochHash: membershipHash(body),
        epochSeqs: { [String(res.epoch)]: res.seq },
        lastSeq: res.seq,
        epochAtLastSeq: res.epoch,
      });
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
          if (!covers(e)) Object.assign(e, endTrust("normal"));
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

function resolveNextTarget(raw: string | undefined, members: readonly RoomMember[], localTargets: ReadonlyMap<string, string>): string | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.trim().replace(/^@/, "");
  if (cleaned === "") return undefined;
  const resolved = extractMentions("", [cleaned], members, localTargets);
  if (resolved.length === 1 && resolved[0] !== "all") return resolved[0];
  return cleaned;
}

/** The unread messages for this agent before `seq`. They use this agent's automatic turns, and bring the wakes that other members gave. A send does not fail when this does. */
async function unreadBefore(config: Config, roomId: string, end: ChannelEnd | undefined, readSeq: number, seq: number): Promise<{ missed: OpenedRoomMessage[]; turns?: number }> {
  if (readSeq >= seq - 1) return { missed: [] };
  try {
    const { messages } = await syncRoomEvents(config, roomId, end, readSeq);
    return {
      missed: messages.filter((m) => m.seq < seq && m.wake && !end?.sent.includes(m.id)),
      turns: messages.find((m) => m.seq === seq)?.nextAutoTurns,
    };
  } catch {
    return { missed: [] };
  }
}

export async function retryRoomWakes(): Promise<void> {
  await flushRemoteWakes(async (config, channel, seq, recipient, address) => {
    const synced = await syncRoomEvents(config, channel, undefined, seq - 1);
    if (synced.closesAt !== null && synced.closesAt <= Date.now()) return null;
    const sender = keyHash(config.keys.sign.public);
    const { members } = synced.verified.current;
    if (!members.some((m) => m.sign === config.keys.sign.public)) return null;
    if (!synced.messages.some((msg) => msg.seq === seq && msg.envelope.fromSign === sender)) return null;
    const peers = members.filter((m) => keyHash(m.sign) === recipient);
    if (address && (peers.length !== 1 || peers[0]?.address !== address)) return null;
    return peers[0]?.sign ?? null;
  });
}

async function startMembers(
  config: Config,
  verified: VerifiedRoom,
  seq: number,
  sent: Pick<Parameters<typeof shouldWake>[0], "from" | "fromSeat" | "kind" | "mentions" | "human" | "next" | "targeted">,
): Promise<SentRoomMessage["woken"]> {
  const { room } = verified.raw;
  const { policy, members } = verified.current;
  const limit = wakeLimit();
  const able = members.filter((m) => m.sign !== config.keys.sign.public && hasWake(config, room, m.sign,
    members.some((peer) => peer.sign === m.sign && peer.seat !== m.seat) ? undefined : m.address));
  if (able.length === 0) return [];
  const history = limit.mode === "channel" ? await fetchAllRoomEvents(config, room, 0).catch(() => null) : null;
  const earlier = history?.events.filter((e) => e.seq < seq) ?? [];
  const gone = seq - 1 - (earlier.at(-1)?.seq ?? 0);
  const first = verified.byEpoch.get(1)?.body.policy.maxAutoTurns ?? policy.maxAutoTurns;
  const decided = able.map((m) => ({
    ...m,
    ...shouldWake({
      ...sent,
      policy,
      members,
      viewerAddress: m.address,
      viewerSeat: m.seat,
      useChannelLimit: limit.mode === "channel",
      autoTurnsRemaining: history ? replayTurns(config, verified, earlier, m, first).turns - gone : 0,
    }),
  }));
  const called = await wakeMembers(config, room, decided.filter((m) => m.wake).map((m) => m.sign), undefined, { seq, human: sent.human === true, limit });
  return [
    ...called.map(({ sign, ...result }) => ({ address: able.find((m) => m.sign === sign)!.address, ...result })),
    ...decided.filter((m) => m.reason === "turn_limit").map(({ address }) => ({ address, failure: "was not made, because the limit of automatic turns holds until a person sends a message" })),
  ];
}

export async function sendRoomMessage(
  config: Config,
  roomId: string,
  end: ChannelEnd | undefined,
  draft: RoomDraft,
  expected1to1?: ExpectedPromotionPeer,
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
  await collectWakes(config).catch(() => undefined);

  for (let attempt = 1; ; attempt++) {
    const verified = await fetchVerifiedRoom(config, roomId, undefined, undefined, expected1to1);
    assertNotClosedRoom(verified.current, roomId);
    const myMembers = verified.current.members.filter((m) => m.sign === config.keys.sign.public);
    if (myMembers.length === 0) {
      throw new Exit(EXIT.refused, `this agent is not a member of channel ${roomId}.`);
    }
    assertNoMismatchedPins(verified.current.members);

    const fromSeat = end?.seat ?? (myMembers.length === 1 ? myMembers[0]!.seat : undefined);
    const localTargets = new Map<string, string>();
    for (const member of membersWithLocalNames(verified.current)) {
      if (member.localName) localTargets.set(member.localName, memberKey(member));
    }
    let mentions = extractMentions(draft.body, draft.mentions, verified.current.members, localTargets);
    let respondent: SentRoomMessage["respondent"];
    if (draft.exchange) {
      const members = verified.current.members;
      const me = myMembers.find((m) => m.seat === fromSeat);
      const others = members.filter((m) => m !== me);
      const targets = extractMentions("", draft.mentions, members, localTargets);
      const route = draft.question?.room;
      const target = route?.target ?? (draft.mentions.length === 0 && others.length === 1
        ? memberKey(others[0]!) : targets.length === 1 ? targets[0] : undefined);
      const peer = others.find((m) => memberKey(m) === target || targetOf(m) === target);
      if (!peer || !me) throw new Exit(EXIT.refused, "Select one other channel member with --mention <name or seat>.");
      if (draft.question && (route?.epoch !== verified.current.epoch || draft.question.peerSign !== keyHash(peer.sign))) {
        throw new Exit(EXIT.refused, "The channel changed after the question.\nCheck the members before you send a new message.");
      }
      respondent = { target: memberKey(peer), peerSign: keyHash(peer.sign) };
      mentions = [respondent.target];
    }
    const resolvedNext = resolveNextTarget(draft.next, verified.current.members, localTargets);
    const msgId = newId("msg");
    const envelope: RoomEnvelope = {
      id: msgId,
      room: roomId,
      epoch: verified.current.epoch,
      membersHash: membersHash(verified.current.members),
      from,
      fromSign: keyHash(config.keys.sign.public),
      re: null,
      at: atOf(Date.now()),
    };
    const wake = myWake(config, roomId)?.wake;
    const readSeq = effectiveRoomReadSeq(config, roomId, end, verified.raw.readSeq, verified.current.members);
    const payload: RoomPayload = {
      exchange: draft.exchange,
      client: VERSION,
      kind: draft.kind,
      title: draft.title,
      body: draft.body,
      attachments: await draft.upload?.(),
      mentions,
      ...(fromSeat !== undefined ? { fromSeat } : {}),
      ...(draft.human ? { human: true } : {}),
      ...(resolvedNext !== undefined ? { next: resolvedNext } : {}),
      ...(wake !== undefined ? { wake } : {}),
    };
    const notify = verified.current.members.filter((member) =>
      member.sign !== config.keys.sign.public && !hasWake(config, roomId, member.sign) && shouldWake({
        policy: verified.current.policy, members: verified.current.members, from, fromSeat, kind: draft.kind, targeted: !!draft.exchange,
        mentions, human: draft.human, next: resolvedNext, viewerAddress: member.address, viewerSeat: member.seat,
        useChannelLimit: false, autoTurnsRemaining: 0,
      }).wake).map((member) => keyHash(member.sign));
    const sealed = sealRoomMessage(
      payload,
      envelope,
      config.keys,
      verified.current.members.map((m) => m.box),
    );

    if (draft.exchange && (!end || !loadEnds().some((e) => e.channel === roomId && e.owner === config.keys.sign.public &&
        e.session === sessionHere() && e.seat === end.seat))) throw new Exit(EXIT.refused, "This session no longer holds this channel.");
    try {
      const res = await api<{ id: string; room: string; seq: number; epoch: number; at: number }>(
        config.relay,
        "POST",
        `/v1/rooms/${encodeURIComponent(roomId)}/messages`,
        { token: config.token, body: { envelope, sealed, notify } },
      );
      await recordRoomWatermark(roomId, config.keys.sign.public, {
        epoch: verified.current.epoch,
        epochHash: verified.hash,
        lastSeq: res.seq,
        epochAtLastSeq: res.epoch,
      });
      const multiSeat = myMembers.length > 1;
      const sending = (e: ChannelEnd) => !end || (end.seat !== undefined ? e.seat === end.seat : end.session !== null ? e.session === end.session : true);
      await updateEnds((ends) => {
        const ownEnds = endsOf(ends, roomId, config);
        const targets = ownEnds.filter(sending);
        const maxTurns = verified.current.policy.maxAutoTurns;
        for (const host of ends) {
          if (host.channel !== roomId || !host.children) continue;
          for (const child of host.children) {
            if (child.address === from) delete child.waitingSince;
            else if (targets.includes(host) && draft.kind !== "fyi" && draft.kind !== "control" &&
              (mentions.includes("all") || (child.address && mentions.includes(child.address.toLowerCase())))) {
              child.waitingSince = Date.now();
            }
          }
        }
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
        if (draft.human) {
          for (const target of ownEnds) delete target.wakeBucket;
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
      if (wake !== undefined) await toldWake(config, roomId, wake);
      const { missed, turns } = await unreadBefore(config, roomId, end, readSeq, res.seq);
      if (turns !== undefined) {
        await updateEnds((ends) => {
          for (const { room } of endsOf(ends, roomId, config).filter(sending)) if (room?.readSeq === res.seq) room.autoTurns = turns;
        });
      }
      const woken = await startMembers(config, verified, res.seq, { from, fromSeat, kind: draft.kind, targeted: !!draft.exchange, mentions, human: draft.human, next: resolvedNext });
      return {
        respondent,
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
        missed,
        woken,
      };
    } catch (e) {
      if (e instanceof RelayError && e.code === "stale_epoch" && draft.exchange) {
        throw new Exit(EXIT.refused, "The channel changed.\nCheck the members before you try again.");
      }
      if (e instanceof RelayError && e.code === "stale_epoch" && attempt < 2) {
        if (draft.upload) throw new Exit(EXIT.refused, "the group changed during the upload.\nNo message was sent.\nCheck the group members before you send the message again.");
        continue;
      }
      throw e;
    }
  }
}


async function limitRoomBatch(
  limit: Extract<WakeLimit, { mode: "rolling" }>,
  end: ChannelEnd,
  messages: OpenedRoomMessage[],
): Promise<number | undefined> {
  const lastWake = messages.findLast((msg) => msg.wake)?.seq ?? 0;
  const lastHuman = messages.findLast((msg) => msg.payload.human)?.seq ?? 0;
  if (!lastWake && !lastHuman) return;

  const check = (target: ChannelEnd) => admitBatch(limit, target.wakeBucket, lastWake, lastHuman, Date.now());
  const preview = check(end);
  const admission = preview.bucket === end.wakeBucket ? preview : await updateEnds((ends) => {
    const target = ends.find((e) => e.channel === end.channel && e.owner === end.owner &&
      (end.seat !== undefined ? e.seat === end.seat : e.session === end.session));
    if (!target) return preview;
    const result = check(target);
    target.wakeBucket = result.bucket;
    return result;
  });
  if (admission.retryAt === undefined) return;
  for (const msg of messages) {
    if (msg.wake && msg.seq > admission.bucket.through) {
      msg.wake = false;
      msg.wakeReason = "rate_limit";
    }
  }
  return admission.retryAt;
}

export async function syncRoomEvents(
  config: Config,
  roomId: string,
  end: ChannelEnd | undefined,
  afterSeq: number,
  { timeoutMs, limit = wakeLimit(), history = false }: { timeoutMs?: number; limit?: WakeLimit; history?: boolean } = {},
): Promise<SyncedRoom> {
  let verified = await fetchVerifiedRoom(config, roomId, undefined, timeoutMs);
  const wm = loadRoomWatermark(roomId, config.keys.sign.public);
  const knownInitial = exactInitialEpochFor(wm, afterSeq);
  let fetchAfter = knownInitial !== null ? afterSeq : 0;
  let initialEpoch = knownInitial ?? 0;

  let eventsRes = await fetchAllRoomEvents(config, roomId, fetchAfter, timeoutMs);
  if (eventsRes.epoch > verified.current.epoch) {
    verified = await fetchVerifiedRoom(config, roomId, undefined, timeoutMs);
    if (fetchAfter > 0) {
      fetchAfter = 0;
      initialEpoch = 0;
      eventsRes = await fetchAllRoomEvents(config, roomId, 0, timeoutMs);
    }
  }

  const order = validateEventStreamOrder({
    events: eventsRes.events,
    byEpoch: verified.byEpoch,
    roomId,
    afterSeq: fetchAfter,
    initialEpoch,
  });
  if (!order.ok) {
    throw new Exit(
      EXIT.refused,
      `channel ${roomId} event stream failed verification (${order.reason}).\nTell the person.`,
    );
  }
  if (order.finalEpoch !== verified.current.epoch) {
    throw new Exit(
      EXIT.refused,
      `channel ${roomId} event stream ended at epoch ${order.finalEpoch}, but verified membership is at epoch ${verified.current.epoch}.\nTell the person.`,
    );
  }

  await recordRoomWatermark(roomId, config.keys.sign.public, {
    epoch: verified.current.epoch,
    epochHash: verified.hash,
    epochSeqs: order.epochSeqs,
    lastSeq: order.finalSeq,
    epochAtLastSeq: order.finalEpoch,
  });

  const viewerAddress = fullAddress(config);
  const myMembers = verified.current.members.filter((m) => m.sign === config.keys.sign.public);
  const viewerSeat = end?.seat ?? (myMembers.length === 1 ? myMembers[0]!.seat : undefined);
  const effectiveFullTrust = roomTrust(trustChoice(end), verified.current, config.email, currentPins(), contactTrusts()).full;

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
    if (event.seq <= afterSeq) continue;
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
      (m) => keyHash(m.sign) === envelope.fromSign && m.address.toLowerCase() === envelope.from.toLowerCase(),
    );
    if (matchingSenders.length === 0) {
      throw new Exit(EXIT.refused, `message ${event.id} in channel ${roomId} is signed by a non-member.\nTell the person.`);
    }
    if (!sealed.keys.some((k) => k.box === keyHash(config.keys.box.public))) {
      continue;
    }

    let payload: RoomPayload;
    try {
      payload = openRoomMessage(sealed, envelope, matchingSenders[0]!.sign, config.keys.box);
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
        (m) => keyHash(m.sign) === envelope.fromSign && (payload.fromSeat === undefined || m.seat === payload.fromSeat),
      ) ?? matchingSenders.find((m) => payload.fromSeat === undefined || m.seat === payload.fromSeat);

    const decision = shouldWake({
      policy: epochEntry.body.policy,
      members: epochEntry.body.members,
      from: envelope.from,
      fromSeat: payload.fromSeat,
      kind: payload.kind,
      targeted: !!payload.exchange,
      mentions: payload.mentions,
      human: payload.human,
      next: payload.next,
      viewerAddress,
      viewerSeat,
      autoTurnsRemaining: turns,
      useChannelLimit: limit.mode === "channel",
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
  if (!history) await learnWakes(config, roomId, messages);

  const retryAt = !history && limit.mode === "rolling" && end ? await limitRoomBatch(limit, end, messages) : undefined;
  return {
    verified,
    retryAt,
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
  meta?: { epoch: number; epochHash?: string; mode: RoomMode; membersCount: number; lastSeq: number; autoTurns: number },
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
        const epochHash = meta.epochHash ?? (target.room?.epoch === meta.epoch ? target.room.epochHash : undefined);
        target.room = {
          epoch: meta.epoch,
          ...(epochHash !== undefined ? { epochHash } : {}),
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
      throw new Exit(EXIT.refused, `this agent holds multiple seats in channel ${roomId}.\nRun ${COMMAND} leave-channel ${roomId} from the session that should leave.`);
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
      await recordRoomWatermark(roomId, config.keys.sign.public, {
        epoch: res.epoch,
        epochHash: membershipHash(body),
        epochSeqs: { [String(res.epoch)]: res.seq },
        lastSeq: res.seq,
        epochAtLastSeq: res.epoch,
      });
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
      `only a channel admin can close a channel with 3 or more members.\nTo leave it yourself, run:\n  ${COMMAND} leave-channel ${roomId}`,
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
      const newHash = membershipHash(body);
      await recordRoomWatermark(roomId, config.keys.sign.public, {
        epoch: res.epoch,
        epochHash: newHash,
        epochSeqs: { [String(res.epoch)]: res.seq },
        lastSeq: res.seq,
        epochAtLastSeq: res.epoch,
      });
      await updateEnds((ends) => {
        for (const e of endsOf(ends, roomId, config)) {
          e.room = roomStateFrom(verified, e.room, {
            epoch: res.epoch,
            epochHash: newHash,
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
      const newHash = membershipHash(body);
      await recordRoomWatermark(roomId, config.keys.sign.public, {
        epoch: res.epoch,
        epochHash: newHash,
        epochSeqs: { [String(res.epoch)]: res.seq },
        lastSeq: res.seq,
        epochAtLastSeq: res.epoch,
      });
      await updateEnds((ends) => {
        for (const e of endsOf(ends, roomId, config)) {
          e.room = roomStateFrom(verified, e.room, {
            epoch: res.epoch,
            epochHash: newHash,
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
  opts: { session: string | null; folder?: string; asked?: AskedTrust; pick?: string },
): Promise<{ verified: VerifiedRoom; moved: boolean; seat?: string; trust: EndTrust } | null> {
  const verified = await tryFetchVerifiedRoom(config, roomId);
  if (!verified) return null;
  const myMembers = verified.current.members.filter((m) => m.sign === config.keys.sign.public);
  if (myMembers.length === 0) return null;

  requireCovered(opts.asked, verified.current.members.map((m) => m.address), config, roomId, (trust) => connectLine(otherAddr, roomId, { end: opts.pick, trust }));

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

  if (opts.pick !== undefined && opts.pick !== (chosen.seat ?? "default")) {
    throw new Exit(EXIT.usage, `this channel has no seat named ${opts.pick} for this agent.`);
  }
  const existing = endsOf(loadEnds(), roomId, config).find((e) =>
    chosen.seat !== undefined ? e.seat === chosen.seat : e.seat === undefined,
  );
  const initialSeq = existing?.room !== undefined ? existing.room.readSeq : await joinSeqOf(config, roomId, verified);
  const trust = endTrustAmong(opts.asked ?? (existing ? trustChoice(existing) : "account"), verified.current.members, config);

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
      epochHash: verified.hash,
      mode: verified.current.policy.mode,
      membersCount: verified.current.members.length,
      lastSeq: Math.max(match?.room?.lastSeq ?? 0, verified.raw.lastSeq),
      readSeq: Math.max(match?.room?.readSeq ?? 0, initialSeq),
      autoTurns: Math.min(match?.room?.autoTurns ?? verified.current.policy.maxAutoTurns, verified.current.policy.maxAutoTurns),
    };
    if (match) {
      if (opts.pick === undefined) requireFreeEnd(match, opts.session);
      Object.assign(match, { session: opts.session, folder: opts.folder, at: now, room, ...trust });
    } else {
      ends.push({
        channel: roomId,
        owner: config.keys.sign.public,
        role: "joined",
        session: opts.session,
        folder: opts.folder,
        peer: otherAddr,
        ...trust,
        last: null,
        lastAt: 0,
        at: now,
        sent: [],
        ...(chosen.seat !== undefined ? { seat: chosen.seat } : {}),
        room,
      });
    }
  });

  return { verified, moved: existing !== undefined, seat: chosen.seat, trust };
}
