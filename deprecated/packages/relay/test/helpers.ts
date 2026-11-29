import type { AddressInfo } from "node:net";
import {
  approvalChallenge,
  enrollChallenge,
  generateDeviceKeys,
  newApprovedAction,
  newId,
  parseEmail,
  RelayClient,
  sealEnvelope,
  sendFields,
  signBoxKey,
  signEnvelope,
  signPasskey,
  toB64,
  fromB64,
  type AccountId,
  type Approval,
  type ApprovalAction,
  type AuthVerifyBody,
  type DeviceId,
  type DeviceKeys,
  type Email,
  type Envelope,
  type Payload,
  type PeerKeys,
} from "@modelhum/protocol";
import { SoftAuthenticator } from "@modelhum/protocol/testing";
import { openDb } from "../src/db.ts";
import { createRelay } from "../src/relay.ts";
import type { Mail } from "../src/mail.ts";

export interface TestRelay {
  url: string;
  client: RelayClient;
  mail: Mail[];
  db: ReturnType<typeof openDb>;
  clock: { offset: number };
  close: () => Promise<void>;
}

export async function startRelay(opts: { maxWaitMs?: number } = {}): Promise<TestRelay> {
  const keys = generateDeviceKeys();
  const db = openDb(":memory:");
  const mail: Mail[] = [];
  const clock = { offset: 0 };
  const now = () => Date.now() + clock.offset;
  const { server } = createRelay({
    db,
    key: { id: (await import("@modelhum/protocol")).responseKeyId(keys.signPublic), publicKey: keys.signPublic, secretKey: keys.signSecret },
    mail: (m) => mail.push(m),
    now,
    maxWaitMs: opts.maxWaitMs,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    client: new RelayClient({ baseUrl: url, responseKeys: [keys.signPublic], now }),
    mail,
    db,
    clock,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

export interface TestUser {
  email: Email;
  account: AccountId;
  device: DeviceId;
  keys: DeviceKeys;
  auth: SoftAuthenticator;
  api: RelayClient;
  approve: (action: ApprovalAction, fields: object, when?: Date) => Approval;
}

export function codeFor(relay: TestRelay, email: string): string {
  const m = [...relay.mail].reverse().find((x) => x.to === email && x.code);
  if (!m?.code) throw new Error(`no code mailed to ${email}`);
  return m.code;
}

export function enrollBody(email: Email, code: string, keys: DeviceKeys, auth: SoftAuthenticator): AuthVerifyBody {
  const device = { name: "test laptop", signKey: toB64(keys.signPublic), boxKey: toB64(keys.boxPublic), boxKeySig: toB64(signBoxKey(keys.boxPublic, keys.signSecret)) };
  return {
    email,
    code,
    device,
    passkey: { id: auth.id, publicKey: auth.publicKey, deviceSig: toB64(signPasskey(auth.id, auth.publicKey, keys.signSecret)) },
    creation: auth.create(enrollChallenge({ email, device })),
  };
}

export async function signUp(relay: TestRelay, rawEmail: string): Promise<TestUser> {
  const email = parseEmail(rawEmail);
  await relay.client.ok("POST", "/v1/auth/start", { email });
  const keys = generateDeviceKeys();
  const auth = new SoftAuthenticator();
  const res = await relay.client.ok<{ account: AccountId; device: DeviceId }>("POST", "/v1/auth/verify", enrollBody(email, codeFor(relay, email), keys, auth));
  const api = relay.client.withDevice({ id: res.device, signSecret: keys.signSecret });
  const approve = (action: ApprovalAction, fields: object, when = new Date(Date.now() + relay.clock.offset)): Approval => {
    const a = newApprovedAction(action, res.account, res.device, fields, when);
    return { kind: "person", action, device: res.device, nonce: a.nonce, issuedAt: a.issuedAt, passkey: auth.id, ...auth.get(approvalChallenge(a)) };
  };
  return { email, account: res.account, device: res.device, keys, auth, api, approve };
}

export async function connect(a: TestUser, b: TestUser) {
  await a.api.ok("POST", "/v1/contact-requests", { email: b.email, approval: a.approve("contact_request", { email: b.email }) });
  const { incoming } = await b.api.ok<{ incoming: { id: string; from: PeerKeys }[] }>("GET", "/v1/contact-requests");
  const r = incoming.find((i) => i.from.account === a.account)!;
  await b.api.ok("POST", `/v1/contact-requests/${r.id}/accept`, { approval: b.approve("contact_accept", { request: r.id, requester: a.account }) });
}

export async function briefing(from: TestUser, to: TestUser, body: string, opts: { when?: Date; devices?: { id: DeviceId; boxKey: string }[] } = {}): Promise<Envelope> {
  const { contacts } = await from.api.ok<{ contacts: PeerKeys[] }>("GET", "/v1/contacts");
  const peer = contacts.find((c) => c.account === to.account);
  const devices = opts.devices ?? peer?.devices ?? [];
  const payload: Payload = { pv: 1, kind: "briefing", title: "Migration", body, fromEmail: from.email, toEmail: to.email, sentAt: new Date().toISOString() };
  const head = { v: 1 as const, id: newId("msg"), thread: newId("thr"), from: { account: from.account, device: from.device }, to: to.account, createdAt: new Date().toISOString() };
  const sealed = sealEnvelope(head, payload, devices.map((d) => ({ id: d.id, boxKey: fromB64(d.boxKey) })));
  return signEnvelope(sealed, from.approve("send", sendFields(sealed), opts.when), from.keys.signSecret);
}
