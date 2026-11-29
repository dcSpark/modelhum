import { sha256Hex, utf8 } from "./encoding.ts";

export const HEADERS = {
  device: "modelhum-device",
  requestId: "modelhum-request-id",
  timestamp: "modelhum-timestamp",
  signature: "modelhum-signature",
  responseTimestamp: "modelhum-response-timestamp",
  responseSignature: "modelhum-response-signature",
  responseKey: "modelhum-response-key",
} as const;

export const MAX_SKEW_MS = 300 * 1000;
export const MAX_RESPONSE_AGE_MS = 5 * 60 * 1000;

export const requestSigningString = (method: string, pathWithQuery: string, requestId: string, timestamp: string, body: Uint8Array) =>
  utf8(["modelhum request v1", method.toUpperCase(), pathWithQuery, requestId, timestamp, sha256Hex(body)].join("\n"));

export const responseSigningString = (status: number, pathWithQuery: string, requestId: string, timestamp: string, body: Uint8Array) =>
  utf8(["modelhum response v1", String(status), pathWithQuery, requestId, timestamp, sha256Hex(body)].join("\n"));

