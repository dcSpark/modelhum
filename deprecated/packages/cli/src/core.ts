import {
  canonicalJson,
  checkApproval,
  fromB64,
  ONE_DAY,
  openEnvelope,
  parseEnvelope,
  parsePayload,
  RelayClient,
  RelayError,
  safetyNumber,
  sendFields,
  sha256Hex,
  TEN_MINUTES,
  verifyDeviceKeys,
  verifyEnvelopeSig,
  verifyPasskeyRecord,
  type AccountId,
  type Approval,
  type DeviceKeys,
  type Email,
  type Envelope,
  type PeerKeys,
  type ContactRequestsResponse,
} from "@handoff/protocol";
import { audit, readConfig, readKeys, readStore, withLock, writeStore, type Config } from "./home.ts";
import type { InboundMessage, PinnedContact, StoreData } from "./model.ts";
import { responseKeysFor } from "./relays.ts";
import { scanInbound } from "./scan.ts";

export const EXIT = { ok: 0, usage: 1, network: 2, refused: 3, person: 4 } as const;

export class Exit extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export interface Session {
  config: Required<Config>;
  keys: DeviceKeys & { storeKey: Uint8Array };
  api: RelayClient;
}

export function relayClient(relayUrl: string): RelayClient {
  return new RelayClient({ baseUrl: relayUrl, responseKeys: responseKeysFor(relayUrl) });
}

export function session(): Session {
  const config = readConfig();
  const keys = readKeys();
  if (!config?.account || !config.device || !config.passkey || !config.email || !keys) {
    throw new Exit(EXIT.person, "not signed in: run handoff setup --email <your work email>");
  }
  return {
    config: config as Required<Config>,
    keys,
    api: relayClient(config.relayUrl).withDevice({ id: config.device, signSecret: keys.signSecret }),
  };
}

export function withStore<T>(s: Session, fn: (data: StoreData) => T): T {
  return withLock("store", () => {
    const data = readStore(s.keys.storeKey);
    const out = fn(data);
    writeStore(s.keys.storeKey, data);
    return out;
  });
}

export const readOnlyStore = (s: Session): StoreData => withLock("store", () => readStore(s.keys.storeKey));

export async function relay<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof RelayError) {
      if (e.code === "revoked") throw new Exit(EXIT.person, "this device was revoked: run handoff setup to sign in again");
      throw new Exit(e.status === 403 || e.status === 409 ? EXIT.refused : EXIT.network, `relay refused: ${e.code}${e.body.reason ? ` (${String(e.body.reason)})` : ""}`);
    }
    if (e instanceof Exit) throw e;
    throw new Exit(EXIT.network, `cannot reach the relay: ${(e as Error).message}`);
  }
}

// MVP-CON-4: keys are pinned only after the box key and passkey signatures check out.
export function keysAreSound(p: PeerKeys): boolean {
  return p.devices.length > 0 && p.passkeys.length > 0 && p.devices.every(verifyDeviceKeys) && p.passkeys.every((pk) => p.devices.some((d) => verifyPasskeyRecord(pk, d.signKey)));
}

const keyIds = (devices: { id: string; signKey: string; boxKey: string }[], passkeys: { id: string; publicKey: object }[]) =>
  canonicalJson({ d: devices.map((d) => [d.id, d.signKey, d.boxKey]).sort(), p: passkeys.map((p) => [p.id, canonicalJson(p.publicKey)]).sort() });

export function sameKeys(pin: PinnedContact, p: PeerKeys): boolean {
  return keyIds(pin.devices, pin.passkeys) === keyIds(p.devices, p.passkeys);
}

export function pin(data: StoreData, p: PeerKeys) {
  const existing = data.contacts.find((c) => c.account === p.account);
  const now = new Date().toISOString();
  if (existing && !sameKeys(existing, p)) {
    existing.state = "key_changed";
    existing.newDevices = p.devices;
    existing.newPasskeys = p.passkeys;
    audit("key_change", p.account, "keys differ from the pin");
    return;
  }
  if (existing) {
    existing.state = "trusted";
    return;
  }
  data.contacts.push({ account: p.account, email: p.email, devices: p.devices, passkeys: p.passkeys, state: "trusted", newDevices: [], newPasskeys: [], pinnedAt: now, verifiedAt: null });
  audit("contact", p.account, "pinned");
}

const passkeysOf = (p: { passkeys: PeerKeys["passkeys"] }) => p.passkeys.map((k) => ({ id: k.id, publicKey: k.publicKey }));

// Brings pins in line with the relay: accepted requests this device made become pins, changed
// keys move a pin to key_changed, and contacts the relay no longer lists become removed.
export async function syncContacts(s: Session): Promise<void> {
  const [requests, { contacts }] = await relay(
    Promise.all([s.api.ok<ContactRequestsResponse>("GET", "/v1/contact-requests"), s.api.ok<{ contacts: (PeerKeys & { state: string })[] }>("GET", "/v1/contacts")]),
  );
  withStore(s, (data) => {
    for (const out of requests.outgoing) {
      if (out.state !== "accepted" || !out.peer || !out.acceptApproval) continue;
      if (data.contacts.some((c) => c.account === out.peer!.account && c.state !== "removed")) continue;
      const mine = data.myRequests.some((r) => r.email === out.toEmail);
      const sound = keysAreSound(out.peer) && out.peer.email === out.toEmail;
      const approved =
        sound &&
        checkApproval(out.acceptApproval, {
          action: "contact_accept",
          account: out.peer.account,
          fields: { request: out.id, requester: s.config.account },
          passkeys: passkeysOf(out.peer),
          now: new Date(),
          maxAgeMs: 30 * ONE_DAY,
        }) === null;
      if (!mine || !approved) {
        audit("reject", out.id, mine ? "acceptance does not verify" : "acceptance for a request this device never made");
        continue;
      }
      pin(data, out.peer);
    }
    for (const c of contacts) {
      const p = data.contacts.find((x) => x.account === c.account);
      if (p && p.state !== "removed" && keysAreSound(c)) pin(data, c);
    }
    for (const p of data.contacts) {
      if (p.state !== "removed" && !contacts.some((c) => c.account === p.account)) p.state = "removed";
    }
  });
}

export function contactByEmail(data: StoreData, email: Email): PinnedContact | undefined {
  return data.contacts.find((c) => c.email === email);
}

export function safety(s: Session, c: PinnedContact): string {
  return safetyNumber(
    { signKeys: [Buffer.from(s.keys.signPublic).toString("base64")], passkeys: [s.config.passkey.publicKey.spki] },
    { signKeys: c.devices.map((d) => d.signKey), passkeys: c.passkeys.map((p) => p.publicKey.spki) },
  );
}

export type Verdict = { ok: true; message: InboundMessage } | { ok: false; reason: string };

const MAX_AGE = 15 * ONE_DAY;

// MVP-READ-2: verify before storing. Returns the message to store, or the reason to reject.
export function verifyInbound(s: Session, data: StoreData, raw: unknown): Verdict {
  let env: Envelope;
  try {
    env = parseEnvelope(raw);
  } catch {
    return { ok: false, reason: "bad_schema" };
  }
  const contact = data.contacts.find((c) => c.account === env.from.account && c.state !== "removed");
  if (!contact) return { ok: false, reason: "not_a_contact" };
  if (env.to !== s.config.account) return { ok: false, reason: "not_for_me" };
  const created = Date.parse(env.createdAt);
  if (!Number.isFinite(created) || Date.now() - created > MAX_AGE) return { ok: false, reason: "too_old" };
  const hash = sha256Hex(canonicalJson(env));
  const base = { id: env.id, from: env.from.account, fromEmail: contact.email, hash, envelope: env, storedAt: new Date().toISOString(), readAt: null, announced: false };
  const device = contact.devices.find((d) => d.id === env.from.device);
  if (!device) {
    const newDevice = contact.newDevices.find((d) => d.id === env.from.device);
    if (newDevice && verifyEnvelopeSig(env, fromB64(newDevice.signKey))) return { ok: true, message: { ...base, payload: null, state: "awaiting_key" } };
    return { ok: false, reason: "unknown_device" };
  }
  if (!verifyEnvelopeSig(env, fromB64(device.signKey))) return { ok: false, reason: "bad_signature" };
  const approvalReason = checkApproval(env.approval as Approval, {
    action: "send",
    account: env.from.account,
    fields: sendFields(env),
    passkeys: passkeysOf(contact),
    now: new Date(created),
    maxAgeMs: ONE_DAY,
  });
  if (approvalReason) {
    if (approvalReason === "wrong_passkey" && contact.newPasskeys.some((p) => p.id === env.approval.passkey)) {
      return { ok: true, message: { ...base, payload: null, state: "awaiting_key" } };
    }
    return { ok: false, reason: "bad_approval" };
  }
  let opened: unknown;
  try {
    opened = openEnvelope(env, s.config.device, s.keys.boxPublic, s.keys.boxSecret);
  } catch {
    return { ok: false, reason: "cannot_decrypt" };
  }
  const parsed = parsePayload(opened);
  if (!parsed.ok) {
    if (parsed.unsupported) return { ok: true, message: { ...base, payload: null, state: "unsupported", reason: parsed.reason } };
    return { ok: false, reason: "bad_schema" };
  }
  const p = parsed.payload;
  if (p.fromEmail !== contact.email || p.toEmail !== s.config.email) return { ok: false, reason: "wrong_email" };
  // Body findings carry body line numbers; a finding in the title or source fields is line 0.
  const header = p.kind === "briefing" ? [p.title, p.source?.project ?? "", p.source?.branch ?? ""].join("\n") : "";
  const findings = [...scanInbound(header).map((f) => ({ rule: f.rule, line: 0 })), ...scanInbound(p.body).map((f) => ({ rule: f.rule, line: f.line }))];
  if (findings.length > 0) return { ok: true, message: { ...base, payload: p, state: "held", findings } };
  return { ok: true, message: { ...base, payload: p, state: "readable" } };
}

// Fetch, verify, store, and acknowledge. Storing happens before the acknowledgement, so a crash
// in between leaves one copy and a later run acknowledges it again as a retry (MVP-READ-2).
export async function fetchInbox(s: Session, wait = 0, signal?: AbortSignal): Promise<{ stored: InboundMessage[]; rejected: number }> {
  await syncContacts(s);
  const { envelopes } = await relay(s.api.ok<{ envelopes: unknown[] }>("GET", `/v1/inbox${wait ? `?wait=${wait}` : ""}`, undefined, signal));
  const acks: { id: string; result: "stored" | "rejected"; reason?: string }[] = [];
  const stored: InboundMessage[] = [];
  let rejected = 0;
  withStore(s, (data) => {
    for (const raw of envelopes) {
      const id = (raw as { id?: unknown }).id;
      if (typeof id !== "string" || !/^msg_[0-9A-Z]{26}$/.test(id)) continue;
      const hash = sha256Hex(canonicalJson(raw));
      const from = (raw as { from?: { account?: AccountId } }).from?.account;
      const prior = data.inbound.find((m) => m.id === id && m.from === from);
      if (prior) {
        if (prior.hash === hash) acks.push({ id, result: "stored" });
        else {
          acks.push({ id, result: "rejected", reason: "id_reused" });
          audit("reject", id, "id_reused");
          rejected++;
        }
        continue;
      }
      const v = verifyInbound(s, data, raw);
      if (!v.ok) {
        acks.push({ id, result: "rejected", reason: v.reason });
        audit("reject", id, v.reason);
        rejected++;
        continue;
      }
      data.inbound.push(v.message);
      data.noticeSeq++;
      stored.push(v.message);
      audit("receive", id, `${v.message.state} from ${v.message.fromEmail}`);
      acks.push({ id, result: "stored" });
    }
  });
  for (const a of acks) await relay(s.api.ok("POST", `/v1/inbox/${a.id}/ack`, { result: a.result, ...(a.reason ? { reason: a.reason } : {}) }));
  return { stored, rejected };
}

export const approvalMaxAge = TEN_MINUTES;
