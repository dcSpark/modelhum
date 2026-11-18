import { randomBytes } from "./encoding.ts";

export type Ulid = string;
export type AccountId = `acc_${Ulid}`;
export type DeviceId = `dev_${Ulid}`;
export type PasskeyId = `pk_${string}`;
export type RequestId = `req_${Ulid}`;
export type MessageId = `msg_${Ulid}`;
export type ThreadId = `thr_${Ulid}`;
export type DraftId = `drf_${Ulid}`;

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function ulid(now = Date.now()): Ulid {
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const rand = randomBytes(16);
  let r = "";
  for (let i = 0; i < 16; i++) r += CROCKFORD[rand[i]! % 32];
  return time + r;
}

type Prefixed = { acc: AccountId; dev: DeviceId; req: RequestId; msg: MessageId; thr: ThreadId; drf: DraftId };

export function newId<P extends keyof Prefixed>(prefix: P): Prefixed[P] {
  return `${prefix}_${ulid()}` as Prefixed[P];
}

export function parseId<P extends keyof Prefixed>(prefix: P, raw: unknown): Prefixed[P] {
  if (typeof raw !== "string" || !raw.startsWith(`${prefix}_`) || !ULID_RE.test(raw.slice(prefix.length + 1))) {
    throw new Error(`expected a ${prefix}_ id`);
  }
  return raw as Prefixed[P];
}

export function isId<P extends keyof Prefixed>(prefix: P, raw: unknown): raw is Prefixed[P] {
  try {
    parseId(prefix, raw);
    return true;
  } catch {
    return false;
  }
}

export function parsePasskeyId(raw: unknown): PasskeyId {
  if (typeof raw !== "string" || !/^pk_[A-Za-z0-9_-]{16,1366}$/.test(raw)) throw new Error("expected a pk_ id");
  return raw as PasskeyId;
}
