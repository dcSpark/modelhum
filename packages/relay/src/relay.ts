import { createHmac, timingSafeEqual, randomInt } from "node:crypto";
import type { Server } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import {
  approvalChallenge,
  canonicalJson,
  checkApproval,
  checkCeremony,
  enrollChallenge,
  envelopeBytes,
  isId,
  LIMITS,
  newId,
  ONE_DAY,
  parseEmail,
  parseEnvelope,
  parsePasskeyId,
  parsePasskeyPublicKey,
  randomBytes,
  sendFields,
  sha256Hex,
  TEN_MINUTES,
  toHex,
  verifyDeviceKeys,
  verifyPasskeyRecord,
  type AccountId,
  type Approval,
  type ApprovalAction,
  type AuthVerifyBody,
  type DeviceId,
  type Email,
  type Envelope,
  type MessageId,
  type PasskeyRecord,
  type PeerKeys,
  type PublicDevice,
  type RequestId,
} from "@handoff/protocol";
import { tx } from "./db.ts";
import { HttpError, serve, type Caller, type Req, type Res, type ResponseKey, type Route } from "./http.ts";
import type { Mailer } from "./mail.ts";

export interface RelayOptions {
  db: DatabaseSync;
  key: ResponseKey;
  mail: Mailer;
  now?: () => number;
  minVersion?: string;
  maxWaitMs?: number;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ENVELOPE_LIFETIME = 14 * DAY;
const REQUEST_LIFETIME = 30 * DAY;

type Row = Record<string, unknown>;

export function createRelay(opts: RelayOptions): { server: Server; notify: (device: DeviceId) => void } {
  const { db, mail } = opts;
  const now = opts.now ?? Date.now;
  const macKey = randomBytes(32);
  const waiters = new Map<DeviceId, Set<() => void>>();
  const maxWaitMs = opts.maxWaitMs ?? 30_000;

  const one = <T = Row>(sql: string, ...args: unknown[]) => db.prepare(sql).get(...(args as never[])) as T | undefined;
  const all = <T = Row>(sql: string, ...args: unknown[]) => db.prepare(sql).all(...(args as never[])) as T[];
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...(args as never[]));
  const iso = (ms: number) => new Date(ms).toISOString();
  const log = (kind: string, ref: string) => run("INSERT INTO security_log (at, kind, ref) VALUES (?, ?, ?)", now(), kind, ref);

  function notify(device: DeviceId) {
    const set = waiters.get(device);
    if (!set) return;
    waiters.delete(device);
    for (const wake of set) wake();
  }

  // MVP-OPS-3: a fixed window counter. The same key shape is used whether or not an email has an account.
  function limit(key: string, max: number, windowMs: number) {
    const start = Math.floor(now() / windowMs) * windowMs;
    run("INSERT INTO rate (key, window_start, count) VALUES (?, ?, 1) ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1", key, start);
    const row = one<{ count: number }>("SELECT count FROM rate WHERE key = ? AND window_start = ?", key, start)!;
    if (row.count > max) throw new HttpError(429, "rate_limited", { retryAfter: Math.ceil((start + windowMs - now()) / 1000) });
  }

  const mac = (email: string, code: string) => createHmac("sha256", macKey).update(`${email}\n${code}`).digest();

  function caller(req: Req): Caller {
    if (!req.caller) throw new HttpError(401, "unsigned");
    return req.caller;
  }

  function requireObject(body: unknown, allowed: string[]): Row {
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "bad_body");
    for (const k of Object.keys(body)) if (!allowed.includes(k)) throw new HttpError(400, "unknown_field", { field: k });
    return body as Row;
  }

  function parseApproval(raw: unknown): Approval {
    if (typeof raw !== "object" || raw === null) throw new HttpError(403, "approval_required");
    const a = raw as Row;
    for (const f of ["kind", "action", "device", "nonce", "issuedAt", "passkey", "authenticatorData", "clientDataJSON", "signature"]) {
      if (typeof a[f] !== "string") throw new HttpError(403, "approval_required");
    }
    return a as unknown as Approval;
  }

  function activePasskeys(account: AccountId) {
    return all<{ id: string; spki: string; alg: number }>("SELECT id, spki, alg FROM passkeys WHERE account = ? AND revoked_at IS NULL", account).map((p) => ({
      id: parsePasskeyId(p.id),
      publicKey: parsePasskeyPublicKey({ spki: p.spki, alg: p.alg }),
    }));
  }

  // MVP-ID-5: the relay rebuilds the approved object from the request, checks the passkey
  // ceremony, refuses a reused nonce, and keeps a record of what it checked (MVP-OPS-5).
  function requireApproval(c: Caller, raw: unknown, action: ApprovalAction, fields: object, maxAgeMs = TEN_MINUTES) {
    const approval = parseApproval(raw);
    if (approval.device !== c.device) throw new HttpError(403, "approval_refused", { reason: "wrong_device" });
    const reason = checkApproval(approval, { action, account: c.account, fields, passkeys: activePasskeys(c.account), now: new Date(now()), maxAgeMs });
    if (reason) throw new HttpError(403, "approval_refused", { reason });
    run("DELETE FROM nonces WHERE seen_at < ?", now() - DAY);
    if (run("INSERT OR IGNORE INTO nonces (nonce, seen_at) VALUES (?, ?)", approval.nonce, now()).changes === 0) {
      throw new HttpError(403, "approval_refused", { reason: "reused_nonce" });
    }
    const rebuilt = { v: 1 as const, action, account: c.account, device: approval.device, fields, nonce: approval.nonce, issuedAt: approval.issuedAt };
    run("INSERT INTO approvals (account, action, hash, issued_at, checked_at) VALUES (?, ?, ?, ?, ?)", c.account, action, toHex(approvalChallenge(rebuilt)), approval.issuedAt, now());
    return approval;
  }

  function peerKeys(account: AccountId): PeerKeys {
    const acc = one<{ email: Email }>("SELECT email FROM accounts WHERE id = ?", account)!;
    const devices = all<Row>("SELECT id, name, sign_key, box_key, box_key_sig FROM devices WHERE account = ? AND revoked_at IS NULL", account).map(
      (d): PublicDevice => ({ id: d.id as DeviceId, name: d.name as string, signKey: d.sign_key as string, boxKey: d.box_key as string, boxKeySig: d.box_key_sig as string }),
    );
    const passkeys = all<Row>("SELECT id, spki, alg, device_sig FROM passkeys WHERE account = ? AND revoked_at IS NULL", account).map(
      (p): PasskeyRecord => ({ id: parsePasskeyId(p.id), publicKey: { spki: p.spki as string, alg: p.alg as -7 | -8 }, deviceSig: p.device_sig as string }),
    );
    return { account, email: acc.email, devices, passkeys };
  }

  function setMessageState(id: string, state: string, reason: string | null = null) {
    run("UPDATE messages SET state = ?, reason = ?, updated_at = ? WHERE id = ?", state, reason, now(), id);
  }

  // MVP-ID-3: queued envelopes for a revoked device become undeliverable at once.
  function revokeDevice(device: DeviceId) {
    run("UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", now(), device);
    for (const q of all<{ message: string }>("SELECT message FROM queue WHERE device = ? AND fetched_at IS NULL", device)) {
      setMessageState(q.message, "undeliverable", "device_revoked");
    }
    run("DELETE FROM queue WHERE device = ?", device);
    log("revoke_device", device);
    notify(device);
  }

  function expire() {
    const t = now();
    for (const m of all<{ id: string }>("SELECT id FROM messages WHERE state = 'queued' AND queued_at < ?", t - ENVELOPE_LIFETIME)) {
      setMessageState(m.id, "expired");
      run("DELETE FROM queue WHERE message = ?", m.id);
    }
    run("UPDATE contact_requests SET state = 'expired', closed_at = ? WHERE state = 'pending' AND expires_at < ?", t, t);
  }

  const ok = (body: object, status = 200): Res => ({ status, body });

  const routes: Route[] = [
    {
      method: "GET",
      pattern: /^\/v1\/version$/,
      signed: false,
      handle: () => ok({ min: opts.minVersion ?? "0.0.1" }),
    },
    {
      method: "POST",
      pattern: /^\/v1\/auth\/start$/,
      signed: false,
      handle: (req) => {
        const body = requireObject(req.body, ["email"]);
        let email: Email;
        try {
          email = parseEmail(body.email);
        } catch {
          throw new HttpError(400, "invalid_email");
        }
        limit(`code:ip:${req.ip}`, 20, HOUR);
        limit(`code:email:${email}`, 5, HOUR);
        const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
        run(
          "INSERT INTO codes (email, code_mac, expires_at, attempts) VALUES (?, ?, ?, 0) ON CONFLICT (email) DO UPDATE SET code_mac = excluded.code_mac, expires_at = excluded.expires_at, attempts = 0",
          email,
          mac(email, code).toString("hex"),
          now() + TEN_MINUTES,
        );
        mail({ to: email, subject: "Your Handoff sign-in code", text: `Your Handoff sign-in code is ${code}. It expires in 10 minutes.`, code });
        return ok({}, 202);
      },
    },
    {
      method: "POST",
      pattern: /^\/v1\/auth\/verify$/,
      signed: false,
      handle: (req) => {
        const body = requireObject(req.body, ["email", "code", "device", "passkey", "creation"]) as unknown as AuthVerifyBody;
        let email: Email;
        try {
          email = parseEmail(body.email);
        } catch {
          throw new HttpError(400, "invalid_email");
        }
        // MVP-ID-1: a wrong code and an email with no pending code take the same path and answer.
        const pending = one<{ code_mac: string; expires_at: number; attempts: number }>("SELECT code_mac, expires_at, attempts FROM codes WHERE email = ?", email);
        const expected = pending ? Buffer.from(pending.code_mac, "hex") : mac("", "dummy");
        const given = mac(email, typeof body.code === "string" ? body.code : "");
        const match = timingSafeEqual(expected, given) && pending !== undefined && pending.expires_at > now() && pending.attempts < 5;
        if (!match) {
          if (pending) run("UPDATE codes SET attempts = attempts + 1 WHERE email = ?", email);
          throw new HttpError(401, "bad_code");
        }
        const d = body.device;
        const p = body.passkey;
        if (typeof d !== "object" || d === null || typeof d.name !== "string" || d.name.length > 64 || !verifyDeviceKeys(d)) {
          throw new HttpError(400, "bad_device_keys");
        }
        let passkeyId;
        try {
          passkeyId = parsePasskeyId(p.id);
          parsePasskeyPublicKey(p.publicKey);
        } catch {
          throw new HttpError(400, "bad_passkey");
        }
        if (!verifyPasskeyRecord(p, d.signKey)) throw new HttpError(400, "bad_passkey_sig");
        const device = { name: d.name, signKey: d.signKey, boxKey: d.boxKey, boxKeySig: d.boxKeySig };
        const ceremony = checkCeremony({
          type: "webauthn.create",
          challenge: enrollChallenge({ email, device }),
          authenticatorData: body.creation?.authenticatorData ?? "",
          clientDataJSON: body.creation?.clientDataJSON ?? "",
        });
        if (ceremony) throw new HttpError(400, "bad_creation", { reason: ceremony });
        return tx(db, () => {
          run("DELETE FROM codes WHERE email = ?", email);
          let account = one<{ id: AccountId }>("SELECT id FROM accounts WHERE email = ?", email)?.id;
          if (!account) {
            account = newId("acc");
            run("INSERT INTO accounts (id, email, created_at) VALUES (?, ?, ?)", account, email, now());
          }
          const previous = all<{ id: DeviceId; name: string }>("SELECT id, name FROM devices WHERE account = ? AND revoked_at IS NULL", account);
          for (const old of previous) revokeDevice(old.id);
          run("UPDATE passkeys SET revoked_at = ? WHERE account = ? AND revoked_at IS NULL", now(), account);
          const deviceId = newId("dev");
          run(
            "INSERT INTO devices (id, account, name, sign_key, box_key, box_key_sig, enrolled_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            deviceId,
            account,
            device.name,
            device.signKey,
            device.boxKey,
            device.boxKeySig,
            now(),
          );
          run(
            "INSERT INTO passkeys (id, account, spki, alg, device_sig, device, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            passkeyId,
            account,
            p.publicKey.spki,
            p.publicKey.alg,
            p.deviceSig,
            deviceId,
            now(),
          );
          if (previous.length > 0) {
            mail({ to: email, subject: "A new device was enrolled", text: `A new device, "${device.name}", was enrolled on your Handoff account at ${iso(now())}. Your previous device was signed out.` });
          }
          return ok({ account, device: deviceId });
        });
      },
    },
    {
      method: "GET",
      pattern: /^\/v1\/me$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        const keys = peerKeys(c.account);
        return ok({ account: c.account, email: keys.email, device: keys.devices.find((d) => d.id === c.device), passkey: keys.passkeys[0] });
      },
    },
    {
      method: "DELETE",
      pattern: /^\/v1\/devices\/self$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        tx(db, () => {
          revokeDevice(c.device);
          run("UPDATE passkeys SET revoked_at = ? WHERE device = ? AND revoked_at IS NULL", now(), c.device);
        });
        return ok({});
      },
    },
    {
      method: "POST",
      pattern: /^\/v1\/contact-requests$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        const body = requireObject(req.body, ["email", "approval"]);
        let email: Email;
        try {
          email = parseEmail(body.email);
        } catch {
          throw new HttpError(400, "invalid_email");
        }
        const approval = requireApproval(c, body.approval, "contact_request", { email });
        limit(`contact:${c.account}`, 20, DAY);
        return tx(db, () => {
          // MVP-CON-1: the answer is the same bytes whether or not the email has an account.
          const existing = one<{ id: RequestId }>("SELECT id FROM contact_requests WHERE from_account = ? AND to_email = ? AND state = 'pending'", c.account, email);
          if (existing) return ok({}, 202);
          const pendingOut = one<{ n: number }>("SELECT count(*) AS n FROM contact_requests WHERE from_account = ? AND state = 'pending'", c.account)!;
          if (pendingOut.n >= 50) throw new HttpError(429, "rate_limited", { retryAfter: 3600 });
          const id = newId("req");
          run(
            "INSERT INTO contact_requests (id, from_account, to_email, approval, state, created_at, expires_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
            id,
            c.account,
            email,
            JSON.stringify(approval),
            now(),
            now() + REQUEST_LIFETIME,
          );
          return ok({}, 202);
        });
      },
    },
    {
      method: "GET",
      pattern: /^\/v1\/contact-requests$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        expire();
        const me = one<{ email: Email }>("SELECT email FROM accounts WHERE id = ?", c.account)!;
        const incoming = all<Row>(
          `SELECT r.* FROM contact_requests r WHERE r.to_email = ? AND r.state = 'pending'
           AND EXISTS (SELECT 1 FROM devices d WHERE d.account = r.from_account AND d.revoked_at IS NULL)`,
          me.email,
        ).map((r) => ({
          id: r.id,
          from: peerKeys(r.from_account as AccountId),
          approval: JSON.parse(r.approval as string),
          createdAt: iso(r.created_at as number),
          expiresAt: iso(r.expires_at as number),
        }));
        // The requester sees declined requests as pending until they expire (MVP-CON-2).
        const outgoing = all<Row>("SELECT * FROM contact_requests WHERE from_account = ? ORDER BY created_at", c.account).map((r) => {
          const state = r.state === "declined" ? "pending" : r.state;
          const accepted = state === "accepted" && r.accepted_by;
          return {
            id: r.id,
            toEmail: r.to_email,
            state,
            createdAt: iso(r.created_at as number),
            ...(accepted ? { peer: peerKeys(r.accepted_by as AccountId), acceptApproval: JSON.parse(r.accept_approval as string) } : {}),
          };
        });
        return ok({ incoming, outgoing });
      },
    },
    {
      method: "POST",
      pattern: /^\/v1\/contact-requests\/(req_[0-9A-Z]{26})\/accept$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        const id = req.params[0]!;
        const body = requireObject(req.body, ["approval"]);
        const me = one<{ email: Email }>("SELECT email FROM accounts WHERE id = ?", c.account)!;
        const r = one<Row>("SELECT * FROM contact_requests WHERE id = ? AND to_email = ? AND state = 'pending'", id, me.email);
        if (!r) throw new HttpError(404, "no_such_request");
        const requester = r.from_account as AccountId;
        const approval = requireApproval(c, body.approval, "contact_accept", { request: id, requester });
        return tx(db, () => {
          run("UPDATE contact_requests SET state = 'accepted', closed_at = ?, accept_approval = ?, accepted_by = ? WHERE id = ?", now(), JSON.stringify(approval), c.account, id);
          for (const [owner, peer] of [[c.account, requester], [requester, c.account]]) {
            run("INSERT INTO contact_sides (owner, peer, state, since) VALUES (?, ?, 'active', ?) ON CONFLICT (owner, peer) DO UPDATE SET state = 'active'", owner, peer, now());
          }
          return ok({ contact: peerKeys(requester) });
        });
      },
    },
    {
      method: "POST",
      pattern: /^\/v1\/contact-requests\/(req_[0-9A-Z]{26})\/decline$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        const me = one<{ email: Email }>("SELECT email FROM accounts WHERE id = ?", c.account)!;
        const changed = run("UPDATE contact_requests SET state = 'declined', closed_at = ? WHERE id = ? AND to_email = ? AND state = 'pending'", now(), req.params[0], me.email);
        if (changed.changes === 0) throw new HttpError(404, "no_such_request");
        return ok({});
      },
    },
    {
      method: "DELETE",
      pattern: /^\/v1\/contact-requests\/(req_[0-9A-Z]{26})$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        const changed = run("UPDATE contact_requests SET state = 'withdrawn', closed_at = ? WHERE id = ? AND from_account = ? AND state = 'pending'", now(), req.params[0], c.account);
        if (changed.changes === 0) throw new HttpError(404, "no_such_request");
        return ok({});
      },
    },
    {
      method: "GET",
      pattern: /^\/v1\/contacts$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        const contacts = all<{ peer: AccountId; state: string }>("SELECT peer, state FROM contact_sides WHERE owner = ?", c.account).map((s) => ({
          ...peerKeys(s.peer),
          state: s.state,
        }));
        return ok({ contacts });
      },
    },
    {
      method: "DELETE",
      pattern: /^\/v1\/contacts\/(acc_[0-9A-Z]{26})$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        const peer = req.params[0]!;
        tx(db, () => {
          run("DELETE FROM contact_sides WHERE (owner = ? AND peer = ?) OR (owner = ? AND peer = ?)", c.account, peer, peer, c.account);
          for (const m of all<{ id: string }>(
            "SELECT id FROM messages WHERE state = 'queued' AND ((from_account = ? AND to_account = ?) OR (from_account = ? AND to_account = ?))",
            c.account,
            peer,
            peer,
            c.account,
          )) {
            run("DELETE FROM queue WHERE message = ?", m.id);
            setMessageState(m.id, "undeliverable", "contact_removed");
          }
          log("contact_removed", `${c.account}:${peer}`);
        });
        return ok({});
      },
    },
    {
      method: "POST",
      pattern: /^\/v1\/messages$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        const body = requireObject(req.body, ["envelope"]);
        let envelope: Envelope;
        try {
          envelope = parseEnvelope(body.envelope);
        } catch (e) {
          throw new HttpError(400, "bad_envelope", { detail: (e as Error).message });
        }
        if (envelopeBytes(envelope) > LIMITS.envelopeBytes) throw new HttpError(413, "too_large");
        if (envelope.from.account !== c.account || envelope.from.device !== c.device) throw new HttpError(403, "wrong_sender");
        const hash = sha256Hex(canonicalJson(envelope));
        // MVP-MSG-6: a repeated envelope gets the first answer; the same id with other bytes is refused.
        const existing = one<{ envelope_hash: string; state: string }>("SELECT envelope_hash, state FROM messages WHERE id = ?", envelope.id);
        if (existing) {
          if (existing.envelope_hash !== hash) throw new HttpError(409, "id_reused");
          return ok({ id: envelope.id, state: existing.state }, 202);
        }
        const mine = one<{ state: string }>("SELECT state FROM contact_sides WHERE owner = ? AND peer = ?", c.account, envelope.to);
        const theirs = one<{ state: string }>("SELECT state FROM contact_sides WHERE owner = ? AND peer = ?", envelope.to, c.account);
        if (!mine || !theirs || mine.state !== "active") throw new HttpError(403, "not_a_contact");
        const recipients = peerKeys(envelope.to).devices;
        const sealedTo = envelope.keys.map((k) => k.id).sort();
        const current = recipients.map((d) => d.id).sort();
        if (canonicalJson(sealedTo) !== canonicalJson(current)) throw new HttpError(409, "devices_changed", { devices: recipients });
        requireApproval(c, envelope.approval, "send", sendFields(envelope), ONE_DAY);
        limit(`send:${c.account}`, 100, DAY);
        const backlog = one<{ n: number }>("SELECT count(*) AS n FROM messages WHERE to_account = ? AND state = 'queued'", envelope.to)!;
        if (backlog.n >= 500) throw new HttpError(429, "recipient_full", { retryAfter: 3600 });
        const blocked = theirs.state === "blocked";
        tx(db, () => {
          run(
            "INSERT INTO messages (id, from_account, from_device, to_account, envelope_hash, bytes, state, queued_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)",
            envelope.id,
            c.account,
            c.device,
            envelope.to,
            hash,
            envelopeBytes(envelope),
            now(),
            now(),
          );
          // MVP-CON-3: a block answers as if accepted and drops the envelope.
          if (!blocked) {
            for (const k of envelope.keys) {
              run("INSERT INTO queue (message, device, envelope, queued_at) VALUES (?, ?, ?, ?)", envelope.id, k.id, JSON.stringify(envelope), now());
            }
          }
        });
        if (!blocked) for (const k of envelope.keys) notify(k.id);
        return ok({ id: envelope.id, state: "queued" }, 202);
      },
    },
    {
      method: "GET",
      pattern: /^\/v1\/messages\/(msg_[0-9A-Z]{26})\/status$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        expire();
        const m = one<{ state: string; reason: string | null }>("SELECT state, reason FROM messages WHERE id = ? AND from_account = ?", req.params[0], c.account);
        if (!m) throw new HttpError(404, "no_such_message");
        return ok({ id: req.params[0], state: m.state, ...(m.reason ? { reason: m.reason } : {}) });
      },
    },
    {
      method: "GET",
      pattern: /^\/v1\/inbox$/,
      signed: true,
      handle: async (req) => {
        const c = caller(req);
        const wait = Math.min(Math.max(Number(req.query.get("wait") ?? 0) || 0, 0), 30) * 1000;
        const list = () => {
          expire();
          const rows = all<{ message: string; envelope: string }>("SELECT message, envelope FROM queue WHERE device = ? ORDER BY queued_at", c.device);
          if (rows.length > 0) {
            tx(db, () => {
              for (const r of rows) {
                run("UPDATE queue SET fetched_at = coalesce(fetched_at, ?) WHERE message = ? AND device = ?", now(), r.message, c.device);
                run("UPDATE messages SET state = 'delivered', updated_at = ? WHERE id = ? AND state = 'queued'", now(), r.message);
              }
            });
          }
          return rows.map((r) => JSON.parse(r.envelope));
        };
        let envelopes = list();
        if (envelopes.length === 0 && wait > 0) {
          await new Promise<void>((resolve) => {
            const set = waiters.get(c.device) ?? new Set();
            waiters.set(c.device, set);
            const timer = setTimeout(done, Math.min(wait, maxWaitMs));
            function done() {
              clearTimeout(timer);
              set.delete(done);
              resolve();
            }
            set.add(done);
          });
          const revoked = one<{ revoked_at: number | null }>("SELECT revoked_at FROM devices WHERE id = ?", c.device);
          if (revoked?.revoked_at) throw new HttpError(401, "revoked");
          envelopes = list();
        }
        return ok({ envelopes });
      },
    },
    {
      method: "POST",
      pattern: /^\/v1\/inbox\/(msg_[0-9A-Z]{26})\/ack$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        const id = req.params[0]!;
        const body = requireObject(req.body, ["result", "reason"]);
        if (body.result !== "stored" && body.result !== "rejected") throw new HttpError(400, "bad_result");
        if (body.reason !== undefined && (typeof body.reason !== "string" || !/^[a-z_]{1,40}$/.test(body.reason))) throw new HttpError(400, "bad_reason");
        const m = one<{ state: string }>("SELECT state FROM messages WHERE id = ? AND to_account = ?", id, c.account);
        if (!m) return ok({});
        tx(db, () => {
          run("DELETE FROM queue WHERE message = ? AND device = ?", id, c.device);
          if (body.result === "rejected") setMessageState(id, "rejected", (body.reason as string | undefined) ?? "rejected");
          else if (m.state === "queued") setMessageState(id, "delivered");
          log("ack", id);
        });
        return ok({});
      },
    },
    {
      method: "GET",
      pattern: /^\/v1\/approvals$/,
      signed: true,
      handle: (req) => {
        const c = caller(req);
        const approvals = all<Row>("SELECT action, hash, issued_at, checked_at FROM approvals WHERE account = ? AND checked_at > ? ORDER BY checked_at", c.account, now() - 30 * DAY).map(
          (a) => ({ action: a.action, hash: a.hash, issuedAt: a.issued_at, checkedAt: iso(a.checked_at as number) }),
        );
        return ok({ approvals });
      },
    },
  ];

  return { server: serve(routes, db, opts.key, now), notify };
}

