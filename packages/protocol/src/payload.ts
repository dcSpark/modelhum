import type { Email } from "./email.ts";
import { isEmail } from "./email.ts";
import { isId, type MessageId } from "./ids.ts";

interface PayloadBase {
  pv: 1;
  fromEmail: Email;
  toEmail: Email;
  sentAt: string;
  overrides?: string[];
}

export type Payload = PayloadBase &
  (
    | { kind: "briefing"; title: string; body: string; source?: { project?: string; branch?: string } }
    | { kind: "question"; body: string; about?: MessageId }
    | { kind: "answer"; body: string; answers: MessageId }
  );

export type PayloadKind = Payload["kind"];
export const PAYLOAD_KINDS: readonly PayloadKind[] = ["briefing", "question", "answer"];

export const LIMITS = {
  bodyBytes: 64 * 1024,
  titleChars: 120,
  envelopeBytes: 128 * 1024,
} as const;

export type PayloadParse = { ok: true; payload: Payload } | { ok: false; unsupported: boolean; reason: string };

const str = (v: unknown): v is string => typeof v === "string";

// Unknown fields are dropped, an unknown pv or kind is unsupported, anything else malformed is invalid (MVP-MSG-1).
export function parsePayload(raw: unknown): PayloadParse {
  if (typeof raw !== "object" || raw === null) return { ok: false, unsupported: false, reason: "not_object" };
  const r = raw as Record<string, unknown>;
  if (r.pv !== 1) return { ok: false, unsupported: true, reason: "unknown_pv" };
  if (!str(r.kind) || !PAYLOAD_KINDS.includes(r.kind as PayloadKind)) return { ok: false, unsupported: true, reason: "unknown_kind" };
  if (!isEmail(r.fromEmail) || !isEmail(r.toEmail) || !str(r.sentAt) || !str(r.body)) {
    return { ok: false, unsupported: false, reason: "bad_schema" };
  }
  if (Buffer.byteLength(r.body, "utf8") > LIMITS.bodyBytes) return { ok: false, unsupported: false, reason: "too_large" };
  let overrides: string[] | undefined;
  if (r.overrides !== undefined) {
    if (!Array.isArray(r.overrides) || !r.overrides.every(str)) return { ok: false, unsupported: false, reason: "bad_schema" };
    overrides = r.overrides;
  }
  const base = { pv: 1 as const, fromEmail: r.fromEmail, toEmail: r.toEmail, sentAt: r.sentAt, body: r.body, overrides };
  switch (r.kind) {
    case "briefing": {
      if (!str(r.title) || [...r.title].length > LIMITS.titleChars) return { ok: false, unsupported: false, reason: "bad_schema" };
      let source: { project?: string; branch?: string } | undefined;
      if (r.source !== undefined) {
        const s = r.source as Record<string, unknown> | null;
        if (typeof s !== "object" || s === null) return { ok: false, unsupported: false, reason: "bad_schema" };
        if ((s.project !== undefined && !str(s.project)) || (s.branch !== undefined && !str(s.branch))) {
          return { ok: false, unsupported: false, reason: "bad_schema" };
        }
        source = { project: s.project as string | undefined, branch: s.branch as string | undefined };
      }
      return { ok: true, payload: { ...base, kind: "briefing", title: r.title, source } };
    }
    case "question":
      if (r.about !== undefined && !isId("msg", r.about)) return { ok: false, unsupported: false, reason: "bad_schema" };
      return { ok: true, payload: { ...base, kind: "question", about: r.about as MessageId | undefined } };
    default:
      if (!isId("msg", r.answers)) return { ok: false, unsupported: false, reason: "bad_schema" };
      return { ok: true, payload: { ...base, kind: "answer", answers: r.answers } };
  }
}
