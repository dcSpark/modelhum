import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import {
  fromB64,
  HEADERS,
  MAX_SKEW_MS,
  requestSigningString,
  responseSigningString,
  sign,
  utf8,
  verify,
  toB64,
  type AccountId,
  type DeviceId,
} from "@handoff/protocol";

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: object;
  constructor(status: number, code: string, extra: object = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export interface Caller {
  account: AccountId;
  device: DeviceId;
}

export interface Req {
  method: string;
  path: string;
  query: URLSearchParams;
  params: string[];
  body: unknown;
  caller: Caller | null;
  ip: string;
}

export interface Res {
  status: number;
  body: object;
}

export interface Route {
  method: string;
  pattern: RegExp;
  signed: boolean;
  handle: (req: Req) => Res | Promise<Res>;
}

export interface ResponseKey {
  id: string;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

const MAX_BODY = 256 * 1024;
const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;

async function readBody(req: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "too_large");
    chunks.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

// MVP-ID-2: the caller is the device whose key signed method, path, request id, time, and body hash.
function authenticate(db: DatabaseSync, req: IncomingMessage, pathWithQuery: string, requestId: string, body: Uint8Array, now: number): Caller {
  const device = req.headers[HEADERS.device];
  const timestamp = req.headers[HEADERS.timestamp];
  const signature = req.headers[HEADERS.signature];
  if (typeof device !== "string" || typeof timestamp !== "string" || typeof signature !== "string") throw new HttpError(401, "unsigned");
  const row = db.prepare("SELECT account, sign_key, revoked_at FROM devices WHERE id = ?").get(device) as
    | { account: AccountId; sign_key: string; revoked_at: number | null }
    | undefined;
  if (!row) throw new HttpError(401, "unknown_device");
  const ts = Date.parse(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_SKEW_MS) throw new HttpError(401, "clock_skew");
  let ok = false;
  try {
    ok = verify(fromB64(signature), requestSigningString(req.method ?? "", pathWithQuery, requestId, timestamp, body), fromB64(row.sign_key));
  } catch {
    ok = false;
  }
  if (!ok) throw new HttpError(401, "bad_signature");
  if (row.revoked_at !== null) throw new HttpError(401, "revoked");
  db.prepare("DELETE FROM request_ids WHERE seen_at < ?").run(now - 2 * MAX_SKEW_MS);
  const seen = db.prepare("INSERT OR IGNORE INTO request_ids (device, request_id, seen_at) VALUES (?, ?, ?)").run(device, requestId, now);
  if (seen.changes === 0) throw new HttpError(409, "replayed");
  return { account: row.account, device: device as DeviceId };
}

export function serve(routes: Route[], db: DatabaseSync, key: ResponseKey, now: () => number): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://relay");
    const pathWithQuery = url.pathname + url.search;
    const rawId = req.headers[HEADERS.requestId];
    const requestId = typeof rawId === "string" && REQUEST_ID.test(rawId) ? rawId : "";
    let out: Res;
    try {
      if (!requestId) throw new HttpError(400, "missing_request_id");
      const body = await readBody(req);
      let params: string[] = [];
      const route = routes.find((r) => {
        if (r.method !== req.method) return false;
        const m = r.pattern.exec(url.pathname);
        if (m) params = m.slice(1);
        return m !== null;
      });
      if (!route) throw new HttpError(404, "not_found");
      const caller = route.signed ? authenticate(db, req, pathWithQuery, requestId, body, now()) : null;
      let parsed: unknown = null;
      if (body.length > 0) {
        try {
          parsed = JSON.parse(Buffer.from(body).toString("utf8"));
        } catch {
          throw new HttpError(400, "bad_json");
        }
      }
      out = await route.handle({ method: req.method ?? "", path: url.pathname, query: url.searchParams, params, body: parsed, caller, ip: req.socket.remoteAddress ?? "" });
    } catch (e) {
      if (e instanceof HttpError) out = { status: e.status, body: { error: e.code, ...e.extra } };
      else {
        console.error("relay: internal error", (e as Error).message);
        out = { status: 500, body: { error: "internal" } };
      }
    }
    // MVP-NET-4: sign status, path, request id, time, and body, so a proxy cannot alter an answer.
    const bytes = utf8(JSON.stringify(out.body));
    const timestamp = new Date(now()).toISOString();
    const signature = sign(responseSigningString(out.status, pathWithQuery, requestId, timestamp, bytes), key.secretKey);
    res.writeHead(out.status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      [HEADERS.responseTimestamp]: timestamp,
      [HEADERS.responseSignature]: toB64(signature),
      [HEADERS.responseKey]: key.id,
    });
    res.end(bytes);
  });
}
