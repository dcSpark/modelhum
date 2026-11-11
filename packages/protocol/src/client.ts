import { fromB64, randomBytes, toB64, toB64Url, utf8, sha256Hex } from "./encoding.ts";
import { sign, verify } from "./crypto.ts";
import { HEADERS, MAX_RESPONSE_AGE_MS, requestSigningString, responseSigningString } from "./signing.ts";
import type { DeviceId } from "./ids.ts";

export interface RelayResponse<T = unknown> {
  status: number;
  body: T;
}

export class RelayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: Record<string, unknown>;
  constructor(status: number, body: Record<string, unknown>) {
    super(`relay ${status} ${String(body.error ?? "")}`);
    this.status = status;
    this.code = String(body.error ?? "unknown");
    this.body = body;
  }
}

export class UntrustedResponse extends Error {}

export interface RelayClientOptions {
  baseUrl: string;
  // MVP-NET-4: the response keys built into this release.
  responseKeys: Uint8Array[];
  device?: { id: DeviceId; signSecret: Uint8Array };
  fetch?: typeof fetch;
  now?: () => number;
}

export const responseKeyId = (k: Uint8Array) => sha256Hex(k).slice(0, 16);

export class RelayClient {
  private readonly o: RelayClientOptions;
  constructor(o: RelayClientOptions) {
    this.o = o;
  }

  withDevice(device: { id: DeviceId; signSecret: Uint8Array }): RelayClient {
    return new RelayClient({ ...this.o, device });
  }

  // Sends one signed request, retrying with a new request id on 409 replayed (MVP-ID-2).
  async call<T = unknown>(method: string, pathWithQuery: string, body?: unknown, signal?: AbortSignal): Promise<RelayResponse<T>> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.once<T>(method, pathWithQuery, body, signal);
      if (res.status === 409 && (res.body as { error?: string }).error === "replayed" && attempt < 2) continue;
      return res;
    }
  }

  // Like call, but throws RelayError on any status other than 2xx.
  async ok<T = unknown>(method: string, pathWithQuery: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const res = await this.call<T>(method, pathWithQuery, body, signal);
    if (res.status < 200 || res.status > 299) throw new RelayError(res.status, res.body as Record<string, unknown>);
    return res.body;
  }

  private async once<T>(method: string, pathWithQuery: string, body: unknown, signal?: AbortSignal): Promise<RelayResponse<T>> {
    const now = this.o.now ?? Date.now;
    const bytes = body === undefined ? new Uint8Array() : utf8(JSON.stringify(body));
    const requestId = toB64Url(randomBytes(18));
    const timestamp = new Date(now()).toISOString();
    const headers: Record<string, string> = { [HEADERS.requestId]: requestId };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.o.device) {
      headers[HEADERS.device] = this.o.device.id;
      headers[HEADERS.timestamp] = timestamp;
      headers[HEADERS.signature] = toB64(sign(requestSigningString(method, pathWithQuery, requestId, timestamp, bytes), this.o.device.signSecret));
    }
    const doFetch = this.o.fetch ?? fetch;
    const res = await doFetch(new URL(pathWithQuery, this.o.baseUrl), { method, headers, body: body === undefined ? undefined : Buffer.from(bytes), signal });
    const resBytes = new Uint8Array(await res.arrayBuffer());
    const sig = res.headers.get(HEADERS.responseSignature);
    const ts = res.headers.get(HEADERS.responseTimestamp);
    const keyId = res.headers.get(HEADERS.responseKey);
    const key = this.o.responseKeys.find((k) => responseKeyId(k) === keyId);
    if (!sig || !ts || !key) throw new UntrustedResponse(`unsigned or unknown-key response from relay (status ${res.status})`);
    const age = Math.abs(now() - Date.parse(ts));
    if (!Number.isFinite(age) || age > MAX_RESPONSE_AGE_MS) throw new UntrustedResponse("stale relay response");
    let good = false;
    try {
      good = verify(fromB64(sig), responseSigningString(res.status, pathWithQuery, requestId, ts, resBytes), key);
    } catch {
      good = false;
    }
    if (!good) throw new UntrustedResponse("relay response signature does not verify");
    return { status: res.status, body: JSON.parse(Buffer.from(resBytes).toString("utf8")) as T };
  }
}
