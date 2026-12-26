// Without --json both forms print text for a person to read, and need a terminal for their
// input. With --json they print what the app reads:
//
//   modelhum channels --json
//     { "conversations": CONVERSATION[], "channels": CHANNEL[], "clients": CLIENT[] }   newest first
//     CONVERSATION = { "id": "thr_…", "messages": 3, "unread": 1, "started": 1700000000000, "last": MESSAGE & { "preview": string | null } }
//     Each conversation is a channel (rule A-21). started is when its first message that this
//     machine knows was sent, in milliseconds. subject is the first non-control title, if present.
//     fullTrust on an end comes from the local trust decision. senderRole on a message is the
//     local end that sent it, when this computer still has its sent ID.
//     CHANNEL = { "id": "thr_…", "agent": "claude", "address": FULL ADDRESS, "peer": FULL ADDRESS | null,
//                 "role": "opened" | "joined" | "offered" | "sent", "opened": ms, "closesAt": ms | null, "closed": boolean,
//                 "line": "modelhum connect-to-channel …" | null, "byReading"?: true,
//                 "session": "Fix the retry worker" | null, "folder": "~/src/billing" | null }
//     Each conversation has one or two: one for each agent here that is a side of it. An end that
//     a session holds is opened or joined. peer is null only for an end that modelhum
//     create-channel-here opened and that no other end has joined yet: line is then the line that
//     connects the other end. closesAt is when the relay closes the channel. session is the
//     name that Claude Code or Codex shows for the session that holds the end, and folder is the
//     folder that the session worked in when it took the end, with ~ for the home folder.
//     An agent here that no session holds an end for has an offered end when a message on the
//     channel went to it: line is the line that connects a session to it, and byReading says that a
//     session also connects when it reads the message (rule A-21). Else it has a sent
//     end: it wrote on the channel from a terminal, and line is null. For both, opened is when
//     the first message here was sent, and session and folder are null.
//     CLIENT = { "device": "ana@example.com/studio", "client": "0.11.0", "at": ms }
//     For each device that sent a message that this machine opened, the version of Modelhum
//     that its newest one carries, and when it was sent.
//
//   modelhum channels <thread-id> --json
//     { "id": "thr_…", "messages": (MESSAGE & { "body"?: string | null })[] }      oldest first
//     Exit code 3 when this machine's agents have no message in that thread.
//
//   modelhum channels mark-read <thread-id>|<message-id> --json
//   modelhum channels delete <thread-id>|<message-id> --json
//     { "read": ["msg_…"], "deleted": ["msg_…"] }
//     Exit code 3 when this machine's agents have no such message, or none in that thread.
//
//   MESSAGE = {
//     "id": "msg_…", "thread": "thr_…",
//     "re": "msg_…" | null,          the message it replies to
//     "at": 1763200000000,           when it was sent, in milliseconds
//     "bytes": 412,                  the size of the encrypted title and text
//     "state": "queued" | "delivered" | "read" | "undelivered",
//     "from": SIDE, "to": SIDE,
//     "incoming": true,              it is for an agent on this machine
//     "encrypted": true,             false for a message from before encryption
//     "event"?: "connection" | "closing",  a local notice or a signed group control matched to a close
//     "sessionNotice"?: string,      readable summary of a session request or reply between this person's devices
//     "title": string | null,
//     "attachments"?: { "name": string, "bytes": number, "expires": ms }[],
//     "client": string | null,       the version of Modelhum that sent it, which its sender signed. null for a held one
//     "held": string | null          why the message is not shown. title, client, preview, and body are then null
//   }
//   SIDE = { "email", "name", "device": string | null, "agent": string | null, "address", "verified": boolean }
//          address is the agent's full address: email/device/agent. For a message that is shown
//          it is the address that its sender signed, of the day it was sent. For one that is
//          held it is the relay's word, of today, and device and agent are null, and address is
//          the email, when the relay no longer knows the agent.
//
// "unread" counts the messages for this machine's agents that they have not read. "preview" is
// the start of the text or the file names on one line, at most 160 characters. A message with
// files only has no "body" field. Title, preview, and body are what
// a sender wrote, so the app shows them as plain text. A conversation is built from the last 50
// messages that each agent here received and the last 50 that it sent, which is what the relay
// lists. Each is opened by the same rules as modelhum read, and what is shown of one that opens
// (its id, conversation, the message it replies to, its time, and who it is from and for)
// is what its sender signed. Looking at a conversation this way marks nothing read.
//
// mark-read and delete are how a person puts a message away, a held one too, which no agent
// can open and so never marks read (rule P-16). mark-read tells the relay, as the agent here that
// the message is for, so it leaves that agent's inbox and its sender sees it read. delete does
// the same for what was not read, and this machine keeps the ids it deleted in deleted.json and
// leaves them out from then on. Only this machine's view changes. A new message in the
// conversation shows it again, with that message alone.
//
// These commands print message text in bulk, without the lines that tell an agent that the text
// is data. So they refuse to run inside an agent program, whatever --harness and
// MODELHUM_HARNESS say. The app runs them with none of the variables that such a program sets.
// The text form also refuses when its input is not a terminal, which is how agent programs run
// commands. mark-read and delete print no message text, and run without a terminal, but not inside
// an agent program either: what an agent did not read, and what is held, are for the person.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connectLine, endsOf, heard, isOwnAndApproved, learn, loadEnds, offerLine, toItself, trustChoice, trustNow, updateEnds, withInstallHint } from "./channels.ts";
import { attachmentInfo, attachmentNotice, type AttachmentInfo } from "./files.ts";
import { listInbox } from "./inbox.ts";
import { contactTrusts } from "./contact-trust.ts";
import { currentPins, howToApproveHere, MESSAGE_ID, openAndUpdatePins, THREAD_ID, whyHeld, type FullMessage, type Opened } from "./keys.ts";
import { api, Exit, EXIT, flag, fullAddress, harness, home, identities, iso, markedBy, NOT_SET_UP, only, out, plural, RelayError, settle, withLock, writeAtomic, type Args, type Config, type MessageInfo, type Side } from "./lib.ts";
import { membersWithLocalNames, fetchAllRoomEvents, fetchVerifiedRoom, listChannelsAndRooms, loadRoomWatermark, recordRoomWatermark, type RoomRef, type VerifiedRoom } from "./room-client.ts";
import { membershipHash, roomTrust, validateEventStreamOrder, verifyInviteGrant, verifyRoomJoinRequest, type RoomMode } from "./rooms.ts";
import { displayName } from "./display-name.ts";
import { sessionNotice } from "./start-session.ts";
import { INVISIBLE } from "./scan.ts";
import { isSealedV5, keyHash, openRoomMessage, SealError, type MessageKind } from "./seal.ts";
import { sessionName, shortFolder } from "./sessions.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

const PREVIEW_CHARS = 160;

/** The ids of the messages that the person deleted from this machine's view (rule P-16). */
export const deletedFile = () => join(home(), "deleted.json");

function loadDeleted(): Set<string> {
  try {
    const raw = JSON.parse(readFileSync(deletedFile(), "utf8")) as { ids?: unknown };
    return new Set(Array.isArray(raw.ids) ? raw.ids.filter((id): id is string => typeof id === "string" && MESSAGE_ID.test(id)) : []);
  } catch {
    return new Set();
  }
}

interface Known {
  info: MessageInfo;
  reader?: Config;
  sender?: { config: Config; message: FullMessage };
}

interface Entry {
  id: string;
  thread: string;
  re: string | null;
  at: number;
  bytes: number;
  state: string;
  from: ReturnType<typeof side>;
  to: ReturnType<typeof side>;
  incoming: boolean;
  encrypted: boolean;
  title: string | null;
  body?: string | null;
  attachments?: AttachmentInfo[];
  client: string | null;
  held: string | null;
  unread: boolean;
  fromSeat?: string;
  mentions?: string[];
  kind?: MessageKind;
  seq?: number;
  event?: "connection" | "closing";
  sessionNotice?: string;
  one?: Known;
}

interface RoomSnapshot {
  roomId: string;
  verified: VerifiedRoom;
  closesAt: number | null;
  pendingJoins: { id: string; address: string; at: number }[];
  members: { address: string; role: string; introducedBy?: string; seat?: string; localName?: string }[];
  localAgents: { config: Config; ref: RoomRef; readSeq: number }[];
}

interface GatheredRooms {
  closing: Map<string, number | null>;
  rooms: Map<string, RoomSnapshot>;
  entries: Entry[];
  allMessageIds: Set<string>;
}

async function known(configs: Config[]): Promise<Map<string, Known>> {
  const all = new Map<string, Known>();
  await Promise.all(
    configs.map(async (config) => {
      const [inbox, sent] = await Promise.all([
        listInbox(config.relay, config.token, { all: true }),
        api<{ messages: FullMessage[] }>(config.relay, "GET", "/v1/sent", { token: config.token }),
      ]);
      for (const info of inbox.messages) all.set(info.id, { ...all.get(info.id), info, reader: config });
      // A channel's end learns its other end from the messages that arrived for it.
      await learn(config, inbox.messages.map(heard));
      for (const message of sent.messages) all.set(message.id, { info: message, ...all.get(message.id), sender: { config, message: { ...message, toYou: false } } });
    }),
  );
  return all;
}

async function fetched(one: Known): Promise<{ config: Config; message: FullMessage }> {
  if (one.sender && one.sender.message.sealed !== null) return one.sender;
  const config = one.reader ?? one.sender!.config;
  return { config, message: await api<FullMessage>(config.relay, "GET", `/v1/messages/${encodeURIComponent(one.info.id)}`, { token: config.token }) };
}

const side = (s: Side) => ({ email: s.email, name: s.name, device: s.device, agent: s.agent, address: s.address, verified: s.verified === true });

function signedSide(address: string, listed: Side) {
  const [email = "", device = null, agent = null] = address.split("/");
  const same = listed.email === email;
  return { email, name: same ? listed.name : "", device, agent, address, verified: same && listed.verified === true };
}

function addressSide(address: string, ownEmail: string, ownName: string): ReturnType<typeof side> {
  const [email = "", device = null, agent = null] = address.split("/");
  const same = email.toLowerCase() === ownEmail.toLowerCase();
  return { email, name: same ? ownName : "", device, agent, address, verified: false };
}

function entryOf(one: Known, opened: Opened, boxes: Set<string>): Entry {
  const { info } = one;
  const base =
    opened.do === "show"
      ? {
          id: opened.envelope.id,
          thread: opened.envelope.thread,
          re: opened.envelope.re,
          at: Date.parse(opened.envelope.at),
          from: signedSide(opened.envelope.from, info.from),
          to: signedSide(opened.envelope.to, info.to),
          incoming: boxes.has(opened.envelope.toBox),
        }
      : {
          id: info.id,
          thread: info.thread,
          re: info.re,
          at: info.at,
          from: side(info.from),
          to: side(info.to),
          incoming: one.reader !== undefined,
        };
  return {
    ...base,
    sessionNotice: opened.do === "show" && base.from.email === base.to.email && base.from.device !== base.to.device
      ? sessionNotice(opened.content, base.thread, base.re !== null) : undefined,
    bytes: info.bytes,
    state: info.state,
    encrypted: opened.do !== "show plain",
    title: opened.do === "hold" ? null : opened.content.title,
    body: opened.do === "hold" ? null : opened.content.body,
    attachments: opened.do === "show" ? attachmentInfo(opened.content.attachments) : undefined,
    client: opened.do === "show" ? opened.client : null,
    held: opened.do === "hold" ? whyHeld(opened) : null,
    unread: one.reader !== undefined && info.state !== "read",
    one,
  };
}

function described(e: Entry) {
  return {
    id: e.id,
    thread: e.thread,
    re: e.re,
    at: e.at,
    bytes: e.bytes,
    state: e.state,
    from: e.from,
    to: e.to,
    incoming: e.incoming,
    encrypted: e.encrypted,
    title: e.title,
    attachments: e.attachments,
    client: e.client,
    held: e.held,
    event: e.event,
    sessionNotice: e.sessionNotice,
    fromSeat: e.fromSeat,
    ...(e.mentions !== undefined ? { mentions: e.mentions } : {}),
    ...(e.kind !== undefined ? { kind: e.kind } : {}),
    ...(e.seq !== undefined ? { seq: e.seq } : {}),
  };
}

function verifiedPendingJoinsOf(verified: VerifiedRoom): { id: string; address: string; at: number }[] {
  const out: { id: string; address: string; at: number }[] = [];
  for (const req of verified.raw.pendingJoins) {
    if (req.state !== "waiting") continue;
    const grant = verified.raw.invites.find(
      (g) => g.body.invitePub === req.body.invitePub && verifyInviteGrant(g, verified.current),
    );
    if (!grant || !verifyRoomJoinRequest(req, grant)) continue;
    out.push({ id: req.id, address: req.body.address, at: req.createdAt });
  }
  return out;
}

async function gatherRooms(agents: Config[], deleted: Set<string>): Promise<GatheredRooms> {
  const closing = new Map<string, number | null>();
  const refsByRoom = new Map<string, { config: Config; ref: RoomRef }[]>();
  const held = loadEnds();

  await Promise.all(
    agents.map(async (config) => {
      const res = await listChannelsAndRooms(config);
      for (const c of res.channels) closing.set(c.thread, c.closesAt);
      for (const ref of res.rooms ?? []) {
        if (ref.closesAt !== null) closing.set(ref.thread, ref.closesAt);
        refsByRoom.set(ref.thread, [...(refsByRoom.get(ref.thread) ?? []), { config, ref }]);
      }
    }),
  );

  const rooms = new Map<string, RoomSnapshot>();
  const entries: Entry[] = [];
  const allMessageIds = new Set<string>();

  for (const [roomId, localList] of refsByRoom) {
    let verified: VerifiedRoom;
    let primary = localList[0]!.config;
    try {
      verified = await fetchVerifiedRoom(primary, roomId);
    } catch (e) {
      if (e instanceof RelayError && (e.status === 404 || e.status === 403)) continue;
      throw e;
    }
    const adminLocal = localList.find((item) =>
      verified.current.members.some((m) => m.sign === item.config.keys.sign.public && m.role === "admin"),
    );
    if (adminLocal && adminLocal.config !== primary) {
      try {
        verified = await fetchVerifiedRoom(adminLocal.config, roomId);
        primary = adminLocal.config;
      } catch (e) {
        if (!(e instanceof RelayError && (e.status === 404 || e.status === 403))) throw e;
      }
    }

    const localAgents = localList.map(({ config, ref }) => ({
      config,
      ref,
      readSeq: Math.max(0, ref.lastSeq - ref.unread),
    }));
    const readSeqBySign = new Map(localAgents.map((a) => [a.config.keys.sign.public, a.readSeq]));

    const closesAt = verified.current.closesAt ?? localList[0]!.ref.closesAt ?? null;
    if (closesAt !== null) closing.set(roomId, closesAt);
    rooms.set(roomId, {
      roomId,
      verified,
      closesAt,
      pendingJoins: verifiedPendingJoinsOf(verified),
      members: membersWithLocalNames(verified.current, held).map((m) => ({
        localName: m.localName,
        address: m.address,
        role: m.role,
        ...(m.introducedBy ? { introducedBy: m.introducedBy } : {}),
        ...(m.seat ? { seat: m.seat } : {}),
      })),
      localAgents,
    });

    let eventsRes = await fetchAllRoomEvents(primary, roomId, 0).catch(() => null);
    if (!eventsRes) continue;
    if (eventsRes.epoch > verified.current.epoch) {
      verified = await fetchVerifiedRoom(primary, roomId);
      eventsRes = await fetchAllRoomEvents(primary, roomId, 0).catch(() => null);
      if (!eventsRes) continue;
    }

    const knownEpochSeqs = new Map<number, number>();
    for (const a of localAgents) {
      const wm = loadRoomWatermark(roomId, a.config.keys.sign.public);
      if (!wm) continue;
      for (const [epStr, seq] of Object.entries(wm.epochSeqs)) {
        const ep = Number(epStr);
        if (Number.isInteger(ep) && !knownEpochSeqs.has(ep)) knownEpochSeqs.set(ep, seq);
      }
    }

    let scanPrevSeq = 0;
    let streamMaxEpoch = 0;
    let tamperFromSeq = Infinity;
    for (const ev of eventsRes.events) {
      if (!Number.isInteger(ev.seq) || ev.seq <= scanPrevSeq) break;
      scanPrevSeq = ev.seq;
      if (ev.kind === "membership") {
        const expected = verified.byEpoch.get(ev.epoch);
        if (
          ev.epoch === streamMaxEpoch + 1 &&
          expected &&
          ev.membership?.body &&
          membershipHash(ev.membership.body) === membershipHash(expected.body)
        ) {
          streamMaxEpoch = ev.epoch;
          const recorded = knownEpochSeqs.get(ev.epoch);
          if (recorded !== undefined && recorded !== ev.seq) {
            tamperFromSeq = Math.min(tamperFromSeq, recorded, ev.seq);
          }
        }
      }
    }
    for (const [ep, recorded] of knownEpochSeqs.entries()) {
      if (ep > streamMaxEpoch) tamperFromSeq = Math.min(tamperFromSeq, recorded);
    }

    const order = validateEventStreamOrder({
      events: eventsRes.events,
      byEpoch: verified.byEpoch,
      roomId,
      afterSeq: 0,
      initialEpoch: 0,
    });
    if (order.ok && order.finalEpoch === verified.current.epoch && tamperFromSeq === Infinity) {
      await recordRoomWatermark(roomId, primary.keys.sign.public, {
        epoch: verified.current.epoch,
        epochHash: verified.hash,
        epochSeqs: order.epochSeqs,
        lastSeq: order.finalSeq,
        epochAtLastSeq: order.finalEpoch,
      });
    }

    let prevSeq = 0;
    let activeEpoch = 0;
    for (const event of eventsRes.events) {
      const seqOk = Number.isInteger(event.seq) && event.seq > prevSeq;
      if (seqOk) prevSeq = event.seq;

      if (event.kind === "membership") {
        const expected = verified.byEpoch.get(event.epoch);
        if (
          seqOk &&
          event.epoch === activeEpoch + 1 &&
          expected &&
          event.membership?.body &&
          membershipHash(event.membership.body) === membershipHash(expected.body)
        ) {
          activeEpoch = event.epoch;
        }
        continue;
      }

      allMessageIds.add(event.id);
      if (deleted.has(event.id)) continue;

      const { envelope, sealed } = event;
      const epochEntry = activeEpoch >= 1 ? verified.byEpoch.get(activeEpoch) : undefined;
      const sender = epochEntry?.body.members.find((m) => keyHash(m.sign) === envelope.fromSign && m.address.toLowerCase() === envelope.from.toLowerCase());
      const fromSide = addressSide(envelope.from, primary.email, primary.name);
      const bytes = isSealedV5(sealed) ? Buffer.from(sealed.text, "base64url").length : 0;

      const localReceivers = epochEntry
        ? localAgents.filter((a) => {
            const seats = epochEntry.body.members.filter((m) => m.sign === a.config.keys.sign.public);
            if (seats.length === 0) return false;
            return keyHash(a.config.keys.sign.public) !== envelope.fromSign || seats.length > 1 || endsOf(held, roomId, a.config).length > 1;
          })
        : [];
      const incoming = localReceivers.length > 0;
      const isUnread = localReceivers.some((a) => (readSeqBySign.get(a.config.keys.sign.public) ?? 0) < event.seq);
      const toMember = incoming
        ? fullAddress(localReceivers[0]!.config)
        : (verified.current.members.find((m) => keyHash(m.sign) !== envelope.fromSign)?.address ?? fullAddress(primary));
      const toSide = addressSide(toMember, primary.email, primary.name);

      let heldReason: string | null = null;
      let title: string | null = null;
      let body: string | null | undefined = null;
      let attachments: AttachmentInfo[] | undefined;
      let client: string | null = null;
      let fromSeat: string | undefined;
      let mentions: string[] | undefined;
      let kind: MessageKind | undefined;

      if (!seqOk) {
        heldReason = "This message appeared out of order in the room event stream.";
      } else if (event.seq >= tamperFromSeq) {
        heldReason = "The relay changed the order of room membership events.";
      } else if (
        activeEpoch < 1 ||
        event.epoch !== activeEpoch ||
        envelope.epoch !== activeEpoch ||
        (streamMaxEpoch < verified.current.epoch && activeEpoch >= streamMaxEpoch)
      ) {
        heldReason = "This message used a superseded or wrong room epoch.";
      } else if (envelope.room !== roomId || envelope.id !== event.id || !isSealedV5(sealed)) {
        heldReason = "What the relay says about this room message is not valid.";
      } else if (!epochEntry) {
        heldReason = `Unknown membership epoch ${envelope.epoch}.`;
      } else if (envelope.membersHash !== epochEntry.membersHash) {
        heldReason = "The message membership hash does not match the verified room chain.";
      } else if (!sender) {
        heldReason = "The sender is not in the verified membership for that epoch.";
      } else {
        const opener = localAgents.find((a) => sealed.keys.some((k) => k.box === keyHash(a.config.keys.box.public)));
        if (!opener) continue;
        try {
          const payload = openRoomMessage(sealed, envelope, sender.sign, opener.config.keys.box);
          if (payload.fromSeat !== undefined && !epochEntry.body.members.some((m) => m.sign === sender.sign && m.seat === payload.fromSeat)) {
            throw new SealError("The sender does not hold this seat.");
          }
          fromSeat = payload.fromSeat;
          title = payload.title;
          body = payload.body;
          attachments = attachmentInfo(payload.attachments);
          client = payload.client;
          mentions = payload.mentions;
          kind = payload.kind;
        } catch (e) {
          heldReason = e instanceof SealError ? e.message : "Could not open this room message.";
        }
      }

      const next = verified.byEpoch.get(activeEpoch + 1)?.body;
      entries.push({
        id: event.id,
        thread: roomId,
        re: envelope.re,
        at: Date.parse(envelope.at) || event.at,
        bytes,
        state: isUnread ? "delivered" : "read",
        from: fromSide,
        to: toSide,
        incoming,
        encrypted: true,
        title,
        body,
        attachments,
        client,
        held: heldReason,
        unread: isUnread,
        fromSeat,
        ...(mentions !== undefined ? { mentions } : {}),
        ...(kind !== undefined ? { kind } : {}),
        event: kind === "control" && next?.action === "close" && next.actorSign === sender?.sign ? "closing" : undefined,
        seq: event.seq,
      });
    }
  }

  return { closing, rooms, entries, allMessageIds };
}

function hasSubject(message: Entry): boolean {
  const title = displayName(message.title);
  if (!title || message.event || message.sessionNotice || message.kind === "control") return false;
  return title !== `Connected to channel ${message.thread}` && title !== "Closed this channel" &&
    title !== "Left this channel" && !title.startsWith("Closing this channel at ");
}

function preview(text: string): string {
  const line = [...text.replace(/\s+/g, " ").trim()];
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS).join("")}…` : line.join("");
}

type Described = ReturnType<typeof described>;
type Listed = { id: string; subject?: string; messages: number; unread: number; started: number; last: Described & { preview: string | null } };
type Shown = Described & { body?: string | null; senderRole?: string };

const plain = (text: string) => text.replace(INVISIBLE, "");
const oneLine = (text: string) => plain(text).replace(/\s+/g, " ").trim();
const party = (s: Described["from"]) => `${oneLine(s.address)}${s.name ? ` ("${oneLine(s.name)}")` : ""}${s.verified ? ", signed in" : ""}`;

function printList(listed: Listed[]): void {
  if (listed.length === 0) return out("This machine's agents have no conversations yet.");
  out(`${plural(listed.length, "conversation")} of this machine's agents, newest first:`);
  for (const { id, messages, unread, last } of listed) {
    out(`  ${oneLine(id)}  with ${party(last.incoming ? last.from : last.to)}  ${plural(messages, "message")}${unread > 0 ? `, ${unread} unread` : ""}`);
    const what = last.held !== null ? `held: ${oneLine(last.held)}` : [last.title ? `"${oneLine(last.title)}"` : "", oneLine(last.preview ?? "")].filter(Boolean).join(" ");
    out(`    ${iso(last.at)}  ${last.incoming ? "received" : "sent"}: ${what}`);
  }
  out(`\nTo show one, run:\n  ${COMMAND} channels <thread-id>`);
  out(`To put one away, run one of these:\n  ${COMMAND} channels mark-read <thread-id>\n  ${COMMAND} channels delete <thread-id>`);
}

function printThread(id: string, messages: Shown[]): void {
  out(`Conversation ${id}, ${plural(messages.length, "message")}, oldest first.\nLines that start with | are what a sender wrote.`);
  for (const m of messages) {
    out("");
    out(`${iso(m.at)}  ${oneLine(m.id)}${m.re ? `  in reply to ${oneLine(m.re)}` : ""}`);
    out(`  from ${party(m.from)}`);
    out(`  to ${party(m.to)}  ${m.incoming ? (m.state === "read" ? "read" : "unread") : oneLine(m.state)}`);
    if (m.held !== null) {
      out("  held, and nothing of it is shown.");
      for (const line of m.held.split("\n")) if (line.trim()) out(`  ${oneLine(line)}`);
      continue;
    }
    if (!m.encrypted) out("  not encrypted: it is from before Modelhum encrypted messages, so the relay could have read or written it.");
    const hidden = `${m.title ?? ""}${m.body ?? ""}`.match(INVISIBLE)?.length ?? 0;
    if (hidden > 0) out(`  ${plural(hidden, "hidden character")} taken out`);
    if (m.title) out(`  title: ${oneLine(m.title)}`);
    if (m.body) for (const line of plain(m.body).replace(/\n+$/, "").split("\n")) out(`  | ${line}`);
    for (const notice of m.attachments?.map(attachmentNotice) ?? []) {
      for (const line of plain(notice).split("\n")) out(`  | ${line}`);
    }
  }
}

/**
 * Marks read what an agent here has not read of one message, or of a conversation, and with
 * delete also leaves those messages out of this machine's view from then on (rule P-16).
 */
async function putAway(action: "mark-read" | "delete", target: string | undefined, json: boolean): Promise<void> {
  if (target === undefined || !(THREAD_ID.test(target) || MESSAGE_ID.test(target))) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} channels ${action} <thread-id>|<message-id> [--json]`);
  }
  const machine = await settle();
  if (!machine) throw new Exit(EXIT.refused, NOT_SET_UP);
  // What was deleted before the relay is asked. Only those ids may be dropped below.
  const deleted = loadDeleted();
  const agents = identities(machine);
  const [listed, gathered] = await Promise.all([known(agents), gatherRooms(agents, deleted)]);
  // The thread and id are the relay's word. A message whose envelope says otherwise is held, and
  // then the conversations list shows it under the relay's word too.
  const chosen = [...listed.values()].filter((one) => !deleted.has(one.info.id) && (one.info.id === target || one.info.thread === target));
  const chosenRooms = gathered.entries.filter((e) => !deleted.has(e.id) && (e.id === target || e.thread === target));
  if (chosen.length === 0 && chosenRooms.length === 0) {
    throw new Exit(EXIT.refused, THREAD_ID.test(target) ? `this machine's agents have no message in the conversation ${target}` : `this machine's agents have no message ${target}`);
  }
  // Each is marked read as the agent here that it is for, which is what the relay takes.
  const unread = chosen.filter((one) => one.reader !== undefined && one.info.state !== "read");
  for (const one of unread) {
    await api(one.reader!.relay, "POST", `/v1/messages/${encodeURIComponent(one.info.id)}/read`, { token: one.reader!.token });
  }
  const roomReadIds: string[] = [];
  const roomSeqByRoom = new Map<string, number>();
  for (const e of chosenRooms) {
    if (e.seq !== undefined) roomSeqByRoom.set(e.thread, Math.max(roomSeqByRoom.get(e.thread) ?? 0, e.seq));
    if (e.unread) roomReadIds.push(e.id);
  }
  for (const [roomId, maxSeq] of roomSeqByRoom) {
    const snap = gathered.rooms.get(roomId);
    if (!snap) continue;
    for (const { config, readSeq } of snap.localAgents) {
      if (maxSeq > readSeq) {
        await api(config.relay, "POST", `/v1/rooms/${encodeURIComponent(roomId)}/read`, {
          token: config.token,
          body: { seq: maxSeq },
        });
      }
      await updateEnds((ends) => {
        for (const end of endsOf(ends, roomId, config)) {
          if (end.room) end.room.readSeq = Math.max(end.room.readSeq, maxSeq);
        }
      });
    }
  }
  const gone = action === "delete" ? [...new Set([...chosen.map((one) => one.info.id), ...chosenRooms.map((e) => e.id)])] : [];
  if (gone.length > 0) {
    await withLock(join(home(), "deleted.lock"), () => {
      // The relay lists the newest messages, so one that was deleted before it was asked, and
      // that it no longer lists, cannot come back, and its id need not be kept. An id that
      // another command added meanwhile may be newer than this listing, and stays.
      const kept = [...loadDeleted()].filter((id) => listed.has(id) || gathered.allMessageIds.has(id) || !deleted.has(id));
      writeAtomic(deletedFile(), `${JSON.stringify({ v: 1, ids: [...new Set([...kept, ...gone])] })}\n`);
    });
  }
  const read = [...new Set([...unread.map((one) => one.info.id), ...roomReadIds])];
  if (json) return out(JSON.stringify({ read, deleted: gone }, null, 2));
  const them = (n: number) => (n === 1 ? "it" : "them");
  if (action === "delete") {
    out(`Deleted ${plural(gone.length, "message")} from this machine's conversations.\nOnly this machine stops showing ${them(gone.length)}.`);
    if (read.length > 0) out(`${read.length} of them ${read.length === 1 ? "was" : "were"} unread here, and ${read.length === 1 ? "is" : "are"} now marked read.\nThe sender sees ${them(read.length)} as read.`);
  } else if (read.length > 0) {
    out(`Marked ${plural(read.length, "message")} read.\nThe agents here no longer see ${them(read.length)} in their inbox, and the sender sees ${them(read.length)} as read.`);
  } else {
    out("Nothing to mark, because no message there waits for an agent on this machine.");
  }
}

export async function conversations(args: Args): Promise<void> {
  only(args, ["json"]);
  const json = flag(args, "json") === "true";
  const [first, ...extra] = args.positional;
  const action = first === "mark-read" || first === "delete" ? first : null;
  if (action !== null) {
    if (extra.length > 1) throw new Exit(EXIT.usage, `usage: ${COMMAND} channels ${action} <thread-id>|<message-id> [--json]`);
    if (markedBy() !== null || harness() !== null) {
      throw new Exit(
        EXIT.refused,
        `an AI cannot run ${COMMAND} channels ${action}.\nOnly the person puts away unread or held messages, in the ${FLAVOR.app} app or in a terminal.`,
      );
    }
    return putAway(action, extra[0], json);
  }
  const thread = first;
  if (extra.length > 0 || (thread !== undefined && !THREAD_ID.test(thread))) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} channels [<thread-id>] [--json], or ${COMMAND} channels mark-read|delete <thread-id>|<message-id> [--json]`);
  }
  if (markedBy() !== null || harness() !== null) {
    throw new Exit(
      EXIT.refused,
      `an AI cannot run ${COMMAND} channels.\nIt shows message text without the marks that say it is data.\n\nTo read one message, run:\n  ${COMMAND} read <message-id>`,
    );
  }
  if (!json && !process.stdin.isTTY) {
    throw new Exit(EXIT.refused, `${COMMAND} channels runs only in a terminal.\n\nTo read one message, run:\n  ${COMMAND} read <message-id>`);
  }
  const machine = await settle();
  if (!machine) throw new Exit(EXIT.refused, NOT_SET_UP);
  const agents = identities(machine);
  const boxes = new Set(agents.map((config) => keyHash(config.keys.box.public)));
  // What the person deleted here is not fetched or opened again (rule P-16).
  const deleted = loadDeleted();
  const [knownMap, gathered] = await Promise.all([known(agents), gatherRooms(agents, deleted)]);
  const knownHere = [...knownMap.values()].filter((one) => !deleted.has(one.info.id));
  const got = await Promise.all(knownHere.map(fetched));
  const localEnds = loadEnds();
  const byId = new Map<string, Entry>();
  for (const [i, one] of knownHere.entries()) {
    const { info } = one;
    const message = { ...got[i]!.message, thread: info.thread, re: info.re, from: info.from, to: info.to };
    const entry = entryOf(one, await openAndUpdatePins(got[i]!.config, message, info.id), boxes);
    if (one.sender && entry.encrypted && entry.held === null) {
      for (const end of endsOf(localEnds, entry.thread, one.sender.config)) {
        if (end.connectionId === entry.id) entry.event = "connection";
        if (end.closingIds?.includes(entry.id)) entry.event = "closing";
      }
    }
    byId.set(entry.id, entry);
  }
  for (const entry of gathered.entries) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  }
  const all = [...byId.values()].sort((a, b) => a.at - b.at || (a.seq ?? 0) - (b.seq ?? 0) || a.id.localeCompare(b.id));

  if (thread !== undefined) {
    const inThread = all.filter((s) => s.thread === thread);
    if (inThread.length === 0) throw new Exit(EXIT.refused, `this machine's agents have no message in the conversation ${thread}`);
    const senders = new Map<string, string>();
    for (const end of localEnds) {
      if (end.channel === thread && end.role) {
        for (const id of end.sent) senders.set(id, end.role);
      }
    }
    const messages: Shown[] = inThread.map((s) => ({ ...described(s), body: s.body, senderRole: senders.get(s.id) }));
    return json ? out(JSON.stringify({ id: thread, messages }, null, 2)) : printThread(thread, messages);
  }

  const threads = new Map<string, Entry[]>();
  for (const s of all) threads.set(s.thread, [...(threads.get(s.thread) ?? []), s]);
  const ends = channelsOf(agents, all, gathered);
  const listed: Listed[] = [...threads]
    .sort(([, a], [, b]) => b.at(-1)!.at - a.at(-1)!.at || b.at(-1)!.id.localeCompare(a.at(-1)!.id))
    .map(([id, messages]) => {
      const last = messages.at(-1)!;
      const subject = messages.find(hasSubject)?.title;
      return {
        id,
        subject: subject ? preview(subject) : undefined,
        messages: messages.length,
        unread: messages.filter((s) => s.unread).length,
        started: messages[0]!.at,
        last: { ...described(last), preview: last.body === null ? null : preview(last.body || last.attachments?.map((file) => file.name).join(", ") || "") },
      };
    });
  if (json) return out(JSON.stringify({ conversations: listed, channels: ends, clients: clientsOf(all) }, null, 2));
  printList(listed);
  printChannels(ends);
}

/** For each device that sent a message here that opened, the version of Modelhum in its newest one. `entries` is oldest first. */
function clientsOf(entries: Entry[]): { device: string; client: string; at: number }[] {
  const newest = new Map<string, { device: string; client: string; at: number }>();
  for (const s of entries) {
    if (s.client === null) continue;
    const device = s.from.address.split("/").slice(0, 2).join("/");
    newest.set(device, { device, client: s.client, at: s.at });
  }
  return [...newest.values()].sort((a, b) => b.at - a.at);
}

type ChannelInfo = {
  seat?: string;
  id: string;
  agent: string;
  address: string;
  peer: string | null;
  role: "opened" | "joined" | "offered" | "sent";
  opened: number;
  closesAt: number | null;
  closed: boolean;
  line: string | null;
  byReading?: true;
  session: string | null;
  folder: string | null;
  fullTrust?: boolean;
  /** The person's own devices whose approval on this computer would give this end full trust. */
  unapproved?: string[];
  isGroup?: boolean;
  mode?: RoomMode;
  maxAutoTurns?: number;
  members?: RoomSnapshot["members"];
  pendingJoins?: { id: string; address: string; at: number }[];
};

function roomAddon(room: RoomSnapshot | undefined): Pick<ChannelInfo, "isGroup" | "mode" | "maxAutoTurns" | "members" | "pendingJoins"> {
  if (!room) return {};
  return {
    isGroup: true,
    mode: room.verified.current.policy.mode,
    maxAutoTurns: room.verified.current.policy.maxAutoTurns,
    members: room.members,
    pendingJoins: room.pendingJoins,
  };
}

/**
 * Each conversation is a channel (rule A-21), so each has an entry here: this machine's ends of it,
 * and for an agent here that holds no end, the end that a message to it offers, or else the one it
 * wrote on from a terminal. Newest first, with when the relay closes each. `entries` is oldest first.
 */
function channelsOf(configs: Config[], entries: Entry[], gathered: GatheredRooms): ChannelInfo[] {
  const { closing, rooms } = gathered;
  const held = loadEnds();
  const closes = (thread: string) => {
    const closesAt = closing.get(thread) ?? rooms.get(thread)?.closesAt ?? null;
    return { closesAt, closed: closesAt !== null && closesAt <= Date.now() };
  };
  const unheld = new Map<string, ChannelInfo>();
  for (const s of entries) {
    if (!s.one) continue;
    const sides: [Config | undefined, "offered" | "sent"][] = [[s.one.reader, "offered"], [s.one.sender?.config, "sent"]];
    for (const [config, role] of sides) {
      if (!config || held.some((end) => end.channel === s.thread && end.owner === config.keys.sign.public)) continue;
      const key = `${s.thread} ${config.agent}`;
      const there = unheld.get(key);
      if (there && (there.role === "offered" || role === "sent")) continue;
      unheld.set(key, {
        id: s.thread,
        agent: config.agent,
        address: `${config.email}/${config.device}/${config.agent}`,
        peer: role === "offered" ? s.from.address : s.to.address,
        role,
        opened: there?.opened ?? s.at,
        ...closes(s.thread),
        line: role === "offered" ? offerLine(s.one.info, config) : null,
        ...(role === "offered" && !rooms.has(s.thread) && isOwnAndApproved(s.from.address, config) ? { byReading: true } : {}),
        session: null,
        folder: null,
        ...roomAddon(rooms.get(s.thread)),
      });
    }
  }
  for (const [roomId, room] of rooms) {
    for (const { config, ref } of room.localAgents) {
      if (held.some((end) => end.channel === roomId && end.owner === config.keys.sign.public)) continue;
      const key = `${roomId} ${config.agent}`;
      if (unheld.has(key)) continue;
      const address = fullAddress(config);
      const other = room.members.find((m) => m.address.toLowerCase() !== address.toLowerCase())?.address ?? null;
      unheld.set(key, {
        id: roomId,
        agent: config.agent,
        address,
        peer: other,
        role: "offered",
        opened: ref.updatedAt,
        ...closes(roomId),
        line: other ? connectLine(other, roomId) : null,
        session: null,
        folder: null,
        ...roomAddon(room),
      });
    }
  }
  return held
    .flatMap((end): ChannelInfo[] => {
      const config = configs.find((c) => c.keys.sign.public === end.owner);
      if (!config) return [];
      const role = end.role ?? "opened";
      const address = `${config.email}/${config.device}/${config.agent}`;
      const room = rooms.get(end.channel);
      const trust = room ? roomTrust(trustChoice(end), room.verified.current, config.email, currentPins(), contactTrusts()) : end.room ? { full: false, unapproved: [] } : trustNow(end, config);
      const info: ChannelInfo = {
        seat: end.seat,
        id: end.channel,
        agent: config.agent,
        address,
        peer: end.peer,
        role,
        opened: end.at,
        ...closes(end.channel),
        line: end.peer === null && role === "opened" && !room ? withInstallHint(config.relay, connectLine(address, end.channel, { trust: trustChoice(end) })) : null,
        fullTrust: trust.full,
        unapproved: trust.unapproved.length ? trust.unapproved : undefined,
        session: end.session === null ? null : sessionName(end.session),
        folder: end.folder === undefined ? null : shortFolder(end.folder),
        ...roomAddon(room),
      };
      // A channel that a session opened to its own agent offers its second end to another session of it.
      const waitsForSecond = !room && toItself(end, config) && held.filter((other) => other.channel === end.channel && other.owner === end.owner).length === 1;
      return waitsForSecond ? [info, { ...info, peer: address, role: "offered", byReading: true, line: connectLine(address, end.channel, { trust: trustChoice(end) }), session: null, folder: null }] : [info];
    })
    .concat([...unheld.values()])
    .sort((a, b) => b.opened - a.opened);
}

function printChannels(ends: ChannelInfo[]): void {
  if (ends.length === 0) return;
  out(`\nChannels (${ends.length}):`);
  for (const end of ends) {
    const state = end.closed ? `closed at ${iso(end.closesAt!)}` : end.closesAt !== null ? `closes at ${iso(end.closesAt)}` : end.role === "offered" ? "waiting for a session here" : end.role === "sent" ? "written from a terminal, which no session here holds" : end.peer === null ? "waiting for the other session" : "open";
    out(`  ${oneLine(end.id)}  ${oneLine(end.agent)}${end.session === null ? "" : ` ("${oneLine(end.session)}")`} ↔ ${end.peer === null ? "no other end yet" : oneLine(end.peer)}  ${state}${end.fullTrust === undefined || (end.peer === null && !end.fullTrust) ? "" : end.fullTrust ? ", full trust" : ", normal trust"}`);
  }
  const waitingFor = new Map(ends.filter((end) => !end.closed).flatMap((end) => (end.unapproved ?? []).map((device) => [device, end.address.split("/")[1]!])));
  for (const [device, here] of waitingFor) {
    if (device !== here) out(`\n${device} is not approved on this computer, so its channels have normal trust.\n${howToApproveHere({ device: here }, device)}`);
  }
  const offered = ends.filter((end) => end.role === "offered" && !end.closed && end.line !== null);
  if (offered.some((end) => end.byReading)) out("\nA session connects to a channel from another of your AIs when you ask it to check its messages.");
  if (offered.length > 0) {
    out(`\nTo connect an AI session to ${offered.length === 1 ? "the channel that waits for one" : "a channel that waits for one"}, paste its line into that session:`);
    for (const end of offered) if (end.line !== null) out(`  ${oneLine(end.line)}`);
  }
  const waiting = ends.filter((end) => end.role === "opened" && end.peer === null && !end.closed && end.line !== null);
  if (waiting.length > 0) {
    out(`\nTo connect the other AI session to ${waiting.length === 1 ? "the channel that waits for it" : "a channel that waits for it"}, paste its line into that session:`);
    for (const end of waiting) if (end.line !== null) out(`  ${oneLine(end.line)}`);
  }
  if (ends.some((end) => (end.role === "opened" || end.role === "joined") && !end.closed)) out(`\nTo close one, run:\n  ${COMMAND} close-channel <channel-id> [--at <when>]`);
}
