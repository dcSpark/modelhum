import type {
  AccountId,
  DraftId,
  Email,
  Envelope,
  MessageId,
  PasskeyRecord,
  Payload,
  PayloadKind,
  PublicDevice,
  ThreadId,
} from "@handoff/protocol";

export interface PinnedContact {
  account: AccountId;
  email: Email;
  devices: PublicDevice[];
  passkeys: PasskeyRecord[];
  state: "trusted" | "key_changed" | "removed";
  newDevices: PublicDevice[];
  newPasskeys: PasskeyRecord[];
  pinnedAt: string;
  verifiedAt: string | null;
}

// A contact request this device approved. The requester pins the other side only for one of these (MVP-CON-2).
export interface MyRequest {
  email: Email;
  createdAt: string;
}

export interface Draft {
  id: DraftId;
  to: Email;
  kind: PayloadKind;
  title?: string;
  body: string;
  re?: MessageId;
  allow: string[];
  createdAt: string;
}

export type OutboundState =
  | "awaiting_approval"
  | "sending"
  | "key_changed"
  | "queued"
  | "delivered"
  | "expired"
  | "undeliverable"
  | "rejected"
  | "failed"
  | "revoked_after_delivery";

// specs/mvp.md "Outbound message". Every state change goes through moveOutbound, so a state
// the chart does not allow cannot be written.
const NEXT: Record<OutboundState, OutboundState[]> = {
  awaiting_approval: ["sending", "key_changed"],
  sending: ["queued", "failed", "key_changed", "delivered", "rejected", "undeliverable", "expired"],
  key_changed: [],
  queued: ["delivered", "expired", "undeliverable", "rejected"],
  delivered: ["rejected", "revoked_after_delivery"],
  failed: ["queued", "delivered", "rejected", "expired", "undeliverable"],
  expired: [],
  undeliverable: [],
  rejected: [],
  revoked_after_delivery: [],
};

export interface OutboundMessage {
  draft: DraftId;
  message: MessageId;
  thread: ThreadId;
  to: Email;
  kind: PayloadKind;
  replaces: MessageId | null;
  envelope: Envelope;
  state: OutboundState;
  reason?: string;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export function moveOutbound(o: OutboundMessage, to: OutboundState, reason?: string): OutboundMessage {
  if (o.state === to) return o;
  if (!NEXT[o.state].includes(to)) throw new Error(`outbound ${o.message}: ${o.state} cannot become ${to}`);
  return { ...o, state: to, reason, updatedAt: new Date().toISOString() };
}

export interface Finding {
  rule: string;
  line: number;
}

export type InboundState =
  | { state: "readable" }
  | { state: "held"; findings: Finding[] }
  | { state: "awaiting_key" }
  | { state: "unsupported"; reason: string };

export type InboundMessage = {
  id: MessageId;
  from: AccountId;
  fromEmail: Email;
  hash: string;
  envelope: Envelope;
  payload: Payload | null;
  storedAt: string;
  readAt: string | null;
  announced: boolean;
} & InboundState;

export interface StoreData {
  contacts: PinnedContact[];
  myRequests: MyRequest[];
  drafts: Draft[];
  outbound: OutboundMessage[];
  inbound: InboundMessage[];
  noticeSeq: number;
}

export const emptyStore = (): StoreData => ({ contacts: [], myRequests: [], drafts: [], outbound: [], inbound: [], noticeSeq: 0 });
