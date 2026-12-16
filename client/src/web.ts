import { b64, randomBytes } from "./primitives.ts";
import { isObject, isSetup, proofBytes, validArguments, type Operation, type SignedOperation } from "../../relay/src/mcp-wire.ts";
import {
  atOf, isPublicKeys, isSealed, isStatement, keyCode, keyHash, newAgentKeys, newId, publicKeysOf, registration, sealMessage, signedBy, signWith, statementHolds,
  type AgentKeys, type Envelope, type Sealed,
} from "./seal.ts";
import { decideOpen, decideSend, emailOf, sameKeys, type KeyAnswer, type Pins } from "./trust.ts";
import { INVISIBLE, scanHidden, scanInbound, scanSecrets } from "./scan.ts";

type Data = Record<string, unknown>;
export type Exchange = (name: Operation, args: Data) => Promise<Data>;
const random = (bytes: number) => b64(randomBytes(bytes));
const threadId = /^thr_[0-9A-HJKMNP-TV-Z]{26}$/;
const messageId = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/;

function sameFields(value: unknown, expected: object) {
  return isObject(value) && Object.keys(value).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, field]) => value[key] === field);
}

interface Packet {
  envelope: Envelope;
  sealed: Sealed;
  channel?: "join" | "resume";
}

interface End {
  chat: string;
  peer: string;
  peerBox?: string;
  last: string | null;
  displayed?: string;
}

export interface WebState {
  account: string;
  resource: string;
  machine: string;
  nonce: string;
  keys: AgentKeys;
  agent?: string;
  address?: string;
  pins: Pins;
  ends: Record<string, End>;
  pending?: { packet: Packet; chat: string; until: number; closing: boolean };
}

export function newWebState(account: string, resource: string): WebState {
  return { account, resource, machine: random(24), nonce: random(32), keys: newAgentKeys(), pins: [], ends: {} };
}

export class WebError extends Error {}

/** A message with a valid signature that matches scan rules. Only the person can have it shown. */
export class HeldError extends WebError {
  readonly from: string;
  readonly rules: string[];
  constructor(from: string, rules: string[]) {
    super("held");
    this.from = from;
    this.rules = rules;
  }
}

export function signedRequest(state: WebState, name: SignedOperation, input: Data, now = Date.now()) {
  const agent = isSetup(name) ? state.machine : state.agent;
  if (!agent) throw new WebError("setup_required");
  const proof = { account: state.account, agent, requestId: random(16), expiresAt: now + 60_000, input };
  if (!validArguments(name, { ...proof, signature: "pending" })) throw new WebError("invalid_request");
  return { ...proof, signature: signWith(state.keys, proofBytes(state.resource, name, proof)) };
}

export type WebAction =
  | { action: "begin" | "activate" | "retry"; approved: true }
  | { action: "inbox" | "status" }
  | { action: "recipient"; to: string }
  | { action: "discard"; id: string; approved: true }
  | { action: "connect"; thread: string; from: string; approved: true }
  | { action: "read"; thread: string; id: string; release?: true }
  | { action: "ack"; thread: string; id: string; approved: true }
  | { action: "send"; thread?: string; to: string; title: string; body: string; approved: true; confirmedCode?: string }
  | { action: "close"; thread: string; approved: true };

export function isWebAction(value: unknown): value is WebAction {
  if (!isObject(value)) return false;
  const thread = typeof value.thread === "string" && threadId.test(value.thread);
  const message = thread && typeof value.id === "string" && messageId.test(value.id);
  if (value.action === "inbox" || value.action === "status") return true;
  if (value.action === "recipient") return typeof value.to === "string";
  if (value.action === "read") return message && (value.release === undefined || value.release === true);
  if (value.approved !== true) return false;
  switch (value.action) {
    case "begin":
    case "activate":
    case "retry": return true;
    case "discard": return typeof value.id === "string" && messageId.test(value.id);
    case "connect": return thread && typeof value.from === "string";
    case "ack": return message;
    case "close": return thread;
    case "send": return (value.thread === undefined || thread) && typeof value.to === "string" &&
      typeof value.title === "string" && typeof value.body === "string";
    default: return false;
  }
}

export async function webAction(state: WebState, chat: string, command: WebAction, exchange: Exchange, save: () => void | Promise<void>): Promise<Data> {
  if (!chat || !/^[A-Za-z0-9_-]{1,128}$/.test(chat)) throw new WebError("chat_required");
  if (!isWebAction(command)) throw new WebError("invalid_action");
  const invoke = async (name: SignedOperation, input: Data) => {
    const args = signedRequest(state, name, input);
    const result = await exchange(name, args);
    if (result.requestId !== args.requestId) throw new WebError("wrong_response");
    return result;
  };
  const keys = publicKeysOf(state.keys);
  const link = { machine: state.machine, nonce: state.nonce, keys };
  if (command.action === "begin") {
    if (state.agent) throw new WebError("already_registered");
    state.nonce = random(32);
    link.nonce = state.nonce;
    await save();
    const { page, code, expires } = await invoke("begin_link", link);
    if (page !== new URL("/link", state.resource).href || typeof code !== "string" || !/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code)) throw new WebError("bad_link");
    return { page, code, expires };
  }
  if (command.action === "activate" && !state.agent) {
    const status = await invoke("link_status", link);
    if (status.state === "waiting") return { state: "waiting" };
    const address = status.address;
    if (typeof address !== "string" || !/^[^/]+\/web(?:-\d+)?\/chatgpt$/.test(address)) throw new WebError("wrong_address");
    const result = await invoke("activate", { ...link, address, statement: registration(state.keys, address).statement });
    if (typeof result.agent !== "string" || !result.agent.startsWith("agt_") || result.address !== address ||
        !isPublicKeys(result.keys) || !sameKeys(keys, result.keys)) throw new WebError("wrong_registration");
    state.agent = result.agent;
    state.address = address;
    await save();
  }
  if (!state.agent || !state.address) throw new WebError("setup_required");
  const accountEmail = emailOf(state.address);
  const currentAddress = async () => {
    const info = await invoke("agent_info", {});
    const current = info.address;
    if (info.agent !== state.agent || typeof current !== "string" || emailOf(current) !== accountEmail ||
        !/^[^/]+\/[a-z0-9-]+\/[a-z0-9-]+$/.test(current) || !isPublicKeys(info.keys) || !sameKeys(keys, info.keys)) {
      throw new WebError("wrong_registration");
    }
    if (!statementHolds(info.statement, current, keys)) {
      const updated = await invoke("renew_address", { address: current, statement: registration(state.keys, current).statement });
      if (updated.agent !== state.agent || updated.address !== current || !isPublicKeys(updated.keys) ||
          !sameKeys(keys, updated.keys) || !statementHolds(updated.statement, current, keys)) throw new WebError("wrong_registration");
    }
    if (current !== state.address) {
      state.address = current;
      await save();
    }
    return current;
  };
  if (command.action === "status" || command.action === "activate") return { address: await currentAddress(), code: keyCode(keys) };

  const channels = async () => {
    const result = await invoke("channels", {});
    if (!Array.isArray(result.channels)) throw new WebError("unknown_channel");
    const closed = new Map<string, boolean>();
    for (const channel of result.channels) {
      if (!isObject(channel) || typeof channel.thread !== "string" ||
          !(channel.closesAt === null || typeof channel.closesAt === "number")) throw new WebError("unknown_channel");
      closed.set(channel.thread, channel.closesAt !== null && channel.closesAt <= Date.now());
    }
    return closed;
  };
  const isClosed = async (thread: string) => {
    const closed = (await channels()).get(thread);
    if (closed === undefined) throw new WebError("unknown_channel");
    return closed;
  };

  const held = (thread: string) => {
    const end = state.ends[thread];
    if (!threadId.test(thread) || !end || end.chat !== chat) throw new WebError("connect_first");
    return end;
  };
  const peerPin = (end: End) => state.pins.find((pin) => pin.email === emailOf(end.peer) &&
    (end.peerBox ? keyHash(pin.keys.box) === end.peerBox : pin.address === end.peer));
  const recipient = async (to: string, expected?: End) => {
    if (!to || to === state.address) throw new WebError("check_recipient");
    const pin = expected && peerPin(expected);
    if (expected && (!pin || pin.email !== emailOf(to))) throw new WebError("check_keys");
    const answer = await invoke("keys", { address: to });
    if (answer.address !== to || !isPublicKeys(answer.keys) || !isStatement(answer.statement)) throw new WebError("wrong_address");
    const decision = decideSend(state.pins, to, { address: to, keys: answer.keys, statement: answer.statement },
      { newAgent: !expected, writer: pin?.keys });
    if (decision.do !== "send") throw new WebError(decision.do === "refuse" ? decision.why : "check_keys");
    return decision;
  };
  const refreshPeer = async (end: End, from: string) => {
    if (end.peer === from) return;
    const decision = await recipient(from, end);
    const peers = Object.values(state.ends).filter((other) => {
      const known = peerPin(other);
      return known && known.email === emailOf(from) && sameKeys(known.keys, decision.keys);
    });
    state.pins = decision.pins;
    for (const other of peers) {
      other.peer = from;
      other.peerBox = keyHash(decision.keys.box);
    }
    await save();
  };
  if (command.action === "inbox") {
    const unchecked = new Set<string>();
    const offers = new Map<string, { from: string; thread: string; count: number }>();
    const messages: Data[] = [];
    let before: unknown;
    const cursors = new Set<string>();
    do {
      const page = await invoke("inbox", before ? { before } : {});
      if (!Array.isArray(page.messages)) throw new WebError("bad_inbox");
      for (const item of page.messages) {
        if (!isObject(item) || typeof item.thread !== "string" || !threadId.test(item.thread) ||
            typeof item.id !== "string" || !messageId.test(item.id) || item.toYou !== true ||
            !isObject(item.from) || typeof item.from.address !== "string") continue;
        const end = state.ends[item.thread];
        const from = item.from.address;
        if (end && end.peer !== from && !unchecked.has(item.thread)) {
          try {
            await refreshPeer(end, from);
          } catch (error) {
            if (!(error instanceof WebError)) throw error;
            unchecked.add(item.thread);
          }
        }
        if (!end || end.chat !== chat || (end.peer !== from && !end.last)) {
          const offer = offers.get(item.thread) ?? { thread: item.thread, from: end?.last ? end.peer : from, count: 0 };
          offer.count++;
          offers.set(item.thread, offer);
        } else {
          messages.push({ id: item.id, thread: item.thread, from: end.peer });
        }
      }
      if (page.next !== undefined) {
        if (typeof page.next !== "string" || cursors.has(page.next) || cursors.size >= 100) throw new WebError("check_inbox_pages");
        cursors.add(page.next);
      }
      before = page.next;
    } while (before);
    const closed = [...await channels()].filter(([, done]) => done).map(([thread]) => thread);
    return { offers: [...offers.values()], messages, closed, unchecked: unchecked.size };
  }
  if (command.action === "connect") {
    if (!threadId.test(command.thread) || command.from === state.address || state.pending?.packet.envelope.thread === command.thread) throw new WebError("invalid_channel");
    const current = state.ends[command.thread];
    const closed = await isClosed(command.thread);
    if (current && (current.last || peerPin(current))) await refreshPeer(current, command.from);
    state.ends[command.thread] = { chat, peer: command.from, peerBox: current?.peerBox, last: current?.last ?? null };
    await save();
    return { connected: command.thread, closed };
  }
  if (command.action === "read") {
    const end = held(command.thread);
    const closed = await isClosed(command.thread);
    const address = await currentAddress();
    const msg = await invoke("fetch_sealed", { id: command.id });
    if (msg.toYou !== true || msg.thread !== command.thread || msg.id !== command.id || !isSealed(msg.sealed) ||
        !isObject(msg.from) || !isObject(msg.to) || typeof msg.from.address !== "string" || msg.to.address !== address) throw new WebError("wrong_message");
    const known = peerPin(end);
    if (msg.from.address !== end.peer && (!known || emailOf(msg.from.address) !== known.email)) throw new WebError("wrong_peer");
    const opened = decideOpen(state.pins, { address, keys: state.keys }, {
      form: "sealed", envelope: msg.envelope as Envelope, sealed: msg.sealed, fromAnswer: msg.fromAnswer as KeyAnswer | null,
      relaySays: { id: command.id, thread: command.thread, re: msg.re as string | null, from: end.peer, to: address },
    }, { plainAllowed: false });
    if (opened.do !== "show" || opened.envelope.toBox !== keyHash(keys.box) ||
        (known ? !sameKeys(opened.signer, known.keys) : end.last !== null || opened.other?.address !== end.peer)) throw new WebError("held");
    if (opened.content.attachments) throw new WebError("attachments_unsupported");
    const text = opened.content.title + "\n" + opened.content.body;
    const rules = [...new Set([...scanInbound(text), ...scanSecrets(text)].map((finding) => finding.rule))];
    if (rules.length && !command.release) throw new HeldError(end.peer, rules);
    const visible = (part: string) => part.replace(INVISIBLE, "");
    end.displayed = end.last = command.id;
    end.peerBox = keyHash(opened.signer.box);
    state.pins = opened.pins;
    await save();
    return {
      from: end.peer, closed, rules, code: keyCode(opened.signer), firstUse: opened.signedBy === "first use",
      untrustedMessage: { title: visible(opened.content.title), body: visible(opened.content.body ?? "") },
    };
  }
  if (command.action === "ack") {
    const end = held(command.thread);
    if (!command.id || end.displayed !== command.id) throw new WebError("display_first");
    await invoke("mark_read", { id: command.id });
    delete end.displayed;
    await save();
    return { state: "read" };
  }

  const deliver = async (packet: Packet) => {
    const { id, thread } = packet.envelope;
    const reply = await invoke("deliver_sealed", { ...packet });
    if (reply.id !== id || reply.thread !== thread) throw new WebError("wrong_response");
  };
  const finish = async (packet: Packet, reconcile = false) => {
    const { thread, to, id } = packet.envelope;
    if (state.pending?.closing) {
      let closed = false;
      if (reconcile) {
        const { channels } = await invoke("channels", {});
        closed = Array.isArray(channels) && channels.some((channel) => channel.thread === thread && channel.closesAt);
      }
      if (!closed) await invoke("close_channel", { thread });
    }
    if (state.pending?.closing) delete state.ends[thread];
    else {
      const peerBox = packet.envelope.toBox;
      const pin = state.pins.find((item) => item.email === emailOf(to) && keyHash(item.keys.box) === peerBox);
      state.ends[thread] = { chat, peer: pin?.address ?? to, peerBox, last: id };
    }
    delete state.pending;
    await save();
    return { thread, id, to };
  };
  if (command.action === "discard") {
    if (state.pending?.packet.envelope.id !== command.id) throw new WebError("no_pending_message");
    delete state.pending;
    await save();
    return { state: "discarded" };
  }
  if (command.action === "retry") {
    const pending = state.pending;
    if (!pending || pending.chat !== chat) throw new WebError("no_pending_message");
    const { packet } = pending;
    let stored: Data;
    try {
      stored = await invoke("fetch_sealed", { id: packet.envelope.id });
    } catch (error) {
      if (!(error instanceof WebError) || error.message !== "no_such_message") throw error;
      if (Date.now() > pending.until) throw new WebError("retry_expired");
      if (packet.channel !== "join" && await isClosed(packet.envelope.thread)) throw new WebError("channel_closed");
      await deliver(packet);
      return finish(packet);
    }
    if (!sameFields(stored.envelope, packet.envelope) || !sameFields(stored.sealed, packet.sealed)) throw new WebError("conflict");
    return finish(packet, true);
  }
  if (state.pending) throw new WebError("check_pending_message");
  if (command.action === "recipient") {
    const { keys, first } = await recipient(command.to);
    return { code: keyCode(keys), first };
  }
  if (command.action !== "send" && command.action !== "close") throw new WebError("invalid_action");
  const thread = command.thread ?? newId("thr");
  const end = command.thread ? held(thread) : null;
  const to = command.action === "send" ? command.to : end?.peer;
  if (!to || to === state.address || (end && (to !== end.peer || !end.last))) throw new WebError("check_recipient");
  const content = command.action === "send" ? { title: command.title, body: command.body } : { title: "", body: "I will close this channel now." };
  const text = content.title + "\n" + content.body;
  if (typeof content.title !== "string" || typeof content.body !== "string" || !content.body.trim() || /[\r\n]/.test(content.title) ||
      [...content.title].length > 120 || Buffer.byteLength(content.body) > 256 * 1024 || scanSecrets(text).length || scanHidden(text).length) throw new WebError("check_message");
  if (end && await isClosed(thread)) throw new WebError("channel_closed");
  const address = await currentAddress();
  const decision = await recipient(to, end ?? undefined);
  const code = command.action === "send" && command.confirmedCode;
  if (decision.first && !code) throw new WebError("first use");
  if (code && keyCode(decision.keys) !== code) throw new WebError("changed");
  let re = end?.last ?? null;
  if (re) {
    try {
      const parent = await invoke("fetch_sealed", { id: re });
      const previous = parent.envelope as Envelope;
      if (typeof previous?.from !== "string" || typeof previous.to !== "string" || previous.id !== re ||
          previous.thread !== thread || !isSealed(parent.sealed)) throw new WebError("wrong_message");
      const sent = previous.toBox === keyHash(decision.keys.box) && emailOf(previous.from) === accountEmail &&
        emailOf(previous.to) === emailOf(to) && signedBy(parent.sealed, previous, keys.sign);
      const received = previous.toBox === keyHash(keys.box) && emailOf(previous.to) === accountEmail &&
        emailOf(previous.from) === emailOf(to) && signedBy(parent.sealed, previous, decision.keys.sign);
      if (!sent && !received) throw new WebError("wrong_message");
    } catch (error) {
      if (!(error instanceof WebError) || error.message !== "no_such_message") throw error;
      re = null;
    }
  }
  state.pins = decision.pins;
  const envelope = { id: newId("msg"), thread, from: address, to, toBox: keyHash(decision.keys.box), re, at: atOf(Date.now()) };
  const packet: Packet = { envelope, sealed: sealMessage(content, envelope, state.keys, decision.keys.box, "web-1") };
  if (re === null) packet.channel = end ? "resume" : "join";
  state.pending = { packet, chat, until: Date.now() + 120_000, closing: command.action === "close" };
  await save();
  await deliver(packet);
  return finish(packet);
}
