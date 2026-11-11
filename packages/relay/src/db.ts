import { DatabaseSync } from "node:sqlite";

// One row shape per relay record in specs/mvp.md "Data model". No column holds a plaintext
// payload: queue.envelope is the sealed envelope, deleted on acknowledgement (MVP-OPS-1).
const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL,
  sign_key TEXT NOT NULL, box_key TEXT NOT NULL, box_key_sig TEXT NOT NULL,
  enrolled_at INTEGER NOT NULL, revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY, account TEXT NOT NULL, spki TEXT NOT NULL, alg INTEGER NOT NULL,
  device_sig TEXT NOT NULL, device TEXT NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS codes (email TEXT PRIMARY KEY, code_mac TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS contact_requests (
  id TEXT PRIMARY KEY, from_account TEXT NOT NULL, to_email TEXT NOT NULL, approval TEXT NOT NULL,
  state TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, closed_at INTEGER,
  accept_approval TEXT, accepted_by TEXT
);
CREATE TABLE IF NOT EXISTS contact_sides (owner TEXT NOT NULL, peer TEXT NOT NULL, state TEXT NOT NULL, since INTEGER NOT NULL, PRIMARY KEY (owner, peer));
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, from_account TEXT NOT NULL, from_device TEXT NOT NULL, to_account TEXT NOT NULL,
  envelope_hash TEXT NOT NULL, bytes INTEGER NOT NULL, state TEXT NOT NULL, reason TEXT,
  queued_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS queue (
  message TEXT NOT NULL, device TEXT NOT NULL, envelope TEXT NOT NULL, queued_at INTEGER NOT NULL, fetched_at INTEGER,
  PRIMARY KEY (message, device)
);
CREATE TABLE IF NOT EXISTS approvals (account TEXT NOT NULL, action TEXT NOT NULL, hash TEXT NOT NULL, issued_at TEXT NOT NULL, checked_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, seen_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS request_ids (device TEXT NOT NULL, request_id TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (device, request_id));
CREATE TABLE IF NOT EXISTS security_log (at INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rate (key TEXT NOT NULL, window_start INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (key, window_start));
`;

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  return db;
}

export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
