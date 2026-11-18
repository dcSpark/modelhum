import { sha256Hex, utf8 } from "./encoding.ts";

// MVP-ID-2: every relay request is signed by the device key. MVP-NET-4: every response is
// signed by the relay key. Both bind a random request id, so neither can be replayed elsewhere.
export const HEADERS = {
  device: "handoff-device",
  requestId: "handoff-request-id",
  timestamp: "handoff-timestamp",
  signature: "handoff-signature",
  responseTimestamp: "handoff-response-timestamp",
  responseSignature: "handoff-response-signature",
  responseKey: "handoff-response-key",
} as const;

export const MAX_SKEW_MS = 300 * 1000;
export const MAX_RESPONSE_AGE_MS = 5 * 60 * 1000;

export const requestSigningString = (method: string, pathWithQuery: string, requestId: string, timestamp: string, body: Uint8Array) =>
  utf8(["handoff request v1", method.toUpperCase(), pathWithQuery, requestId, timestamp, sha256Hex(body)].join("\n"));

export const responseSigningString = (status: number, pathWithQuery: string, requestId: string, timestamp: string, body: Uint8Array) =>
  utf8(["handoff response v1", String(status), pathWithQuery, requestId, timestamp, sha256Hex(body)].join("\n"));

