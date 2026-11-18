// Request and response bodies of the relay API (specs/mvp.md, Relay API). Both sides import
// these, so a field rename breaks the type check on both at once.
import type { AccountId, DeviceId, MessageId, PasskeyId, RequestId } from "./ids.ts";
import type { Email } from "./email.ts";
import type { Approval } from "./approval.ts";
import type { Envelope } from "./envelope.ts";
import type { DeviceKeysPublic, PasskeyRecord } from "./enroll.ts";
import type { Base64Url, Hex } from "./encoding.ts";

export interface ApiError {
  error: string;
}

export interface AuthStartBody {
  email: Email;
}

export interface AuthVerifyBody {
  email: Email;
  code: string;
  device: DeviceKeysPublic;
  passkey: PasskeyRecord;
  // The passkey creation ceremony, bound to enrollChallenge({ email, device }).
  creation: { authenticatorData: Base64Url; clientDataJSON: Base64Url };
}

export interface AuthVerifyResponse {
  account: AccountId;
  device: DeviceId;
}

export interface PublicDevice extends DeviceKeysPublic {
  id: DeviceId;
}

export interface PeerKeys {
  account: AccountId;
  email: Email;
  devices: PublicDevice[];
  passkeys: PasskeyRecord[];
}

export interface MeResponse {
  account: AccountId;
  email: Email;
  device: PublicDevice;
  passkey: PasskeyRecord;
}

export interface ContactRequestBody {
  email: Email;
  approval: Approval;
}

export interface IncomingRequest {
  id: RequestId;
  from: PeerKeys;
  approval: Approval; // the requester's approval of { email: <your email> }
  createdAt: string;
  expiresAt: string;
}

export type OutgoingVisibleState = "pending" | "accepted" | "withdrawn" | "expired";

export interface OutgoingRequest {
  id: RequestId;
  toEmail: Email;
  state: OutgoingVisibleState;
  createdAt: string;
  peer?: PeerKeys; // set once accepted
  acceptApproval?: Approval; // the accepter's approval of { request, requester }
}

export interface ContactRequestsResponse {
  incoming: IncomingRequest[];
  outgoing: OutgoingRequest[];
}

export interface ApprovalBody {
  approval: Approval;
}

export interface ContactsResponse {
  contacts: PeerKeys[];
}

export interface SubmitMessageBody {
  envelope: Envelope;
}

export type RelayMessageState = "queued" | "delivered" | "expired" | "undeliverable" | "rejected" | "revoked_after_delivery";

export interface SubmitMessageResponse {
  id: MessageId;
  state: RelayMessageState;
}

export interface DevicesChangedResponse {
  error: "devices_changed";
  devices: PublicDevice[];
}

export interface InboxResponse {
  envelopes: Envelope[];
}

export interface AckBody {
  result: "stored" | "rejected";
  reason?: string;
}

export interface MessageStatusResponse {
  id: MessageId;
  state: RelayMessageState;
  reason?: string;
}

export interface ApprovalRecordView {
  action: string;
  hash: Hex;
  issuedAt: string;
  checkedAt: string;
}

export interface ApprovalsResponse {
  approvals: ApprovalRecordView[];
}

export interface VersionResponse {
  min: string;
}

export type { PasskeyId };
