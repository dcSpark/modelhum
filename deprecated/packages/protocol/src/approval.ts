import { canonicalJson } from "./jcs.ts";
import { concat, sha256, toB64, randomBytes, utf8, fromB64, type Base64, type Base64Url } from "./encoding.ts";
import type { AccountId, DeviceId, PasskeyId } from "./ids.ts";
import { checkCeremony, verifyAssertionSignature, type CeremonyRejection, type PasskeyPublicKey } from "./webauthn.ts";

export const APPROVAL_ACTIONS = ["send", "contact_request", "contact_accept", "unblock", "trust", "release", "account_delete"] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];

export interface ApprovedAction {
  v: 1;
  action: ApprovalAction;
  account: AccountId;
  device: DeviceId;
  fields: object;
  nonce: Base64;
  issuedAt: string;
}

export interface Approval {
  kind: "person";
  action: ApprovalAction;
  device: DeviceId;
  nonce: Base64;
  issuedAt: string;
  passkey: PasskeyId;
  authenticatorData: Base64Url;
  clientDataJSON: Base64Url;
  signature: Base64Url;
}

export const approvalChallenge = (a: ApprovedAction): Uint8Array =>
  sha256(concat(utf8("modelhum approval v1"), utf8(canonicalJson(a))));

export function newApprovedAction(
  action: ApprovalAction,
  account: AccountId,
  device: DeviceId,
  fields: object,
  now = new Date(),
): ApprovedAction {
  return { v: 1, action, account, device, fields, nonce: toB64(randomBytes(16)), issuedAt: now.toISOString() };
}

export type ApprovalRejection =
  | CeremonyRejection
  | "wrong_action"
  | "wrong_kind"
  | "wrong_passkey"
  | "stale"
  | "future"
  | "bad_nonce";

export interface ApprovalExpectation {
  action: ApprovalAction;
  account: AccountId;
  fields: object;
  passkeys: { id: PasskeyId; publicKey: PasskeyPublicKey }[];
  now: Date;
  maxAgeMs: number;
}

export const TEN_MINUTES = 10 * 60 * 1000;
export const ONE_DAY = 24 * 60 * 60 * 1000;
const CLOCK_SLACK = 5 * 60 * 1000;

// Rebuilds the ApprovedAction from what the verifier already knows plus the approval's own
// nonce, device, and time, then runs every check in MVP-ID-5 except nonce reuse, which needs
// the verifier's store.
export function checkApproval(approval: Approval, expect: ApprovalExpectation): ApprovalRejection | null {
  if (approval.kind !== "person") return "wrong_kind";
  if (approval.action !== expect.action) return "wrong_action";
  try {
    if (fromB64(approval.nonce).length !== 16) return "bad_nonce";
  } catch {
    return "bad_nonce";
  }
  const issued = Date.parse(approval.issuedAt);
  if (!Number.isFinite(issued) || new Date(issued).toISOString() !== approval.issuedAt) return "stale";
  if (issued > expect.now.getTime() + CLOCK_SLACK) return "future";
  if (expect.now.getTime() - issued > expect.maxAgeMs) return "stale";
  const passkey = expect.passkeys.find((p) => p.id === approval.passkey);
  if (!passkey) return "wrong_passkey";
  const rebuilt: ApprovedAction = {
    v: 1,
    action: expect.action,
    account: expect.account,
    device: approval.device,
    fields: expect.fields,
    nonce: approval.nonce,
    issuedAt: approval.issuedAt,
  };
  const ceremony = checkCeremony({
    type: "webauthn.get",
    challenge: approvalChallenge(rebuilt),
    authenticatorData: approval.authenticatorData,
    clientDataJSON: approval.clientDataJSON,
  });
  if (ceremony) return ceremony;
  if (!verifyAssertionSignature(passkey.publicKey, approval.authenticatorData, approval.clientDataJSON, approval.signature)) {
    return "bad_signature";
  }
  return null;
}
