import {
  base64urlBytes, HttpError, LIMITS, MESSAGE_ID, parseAddress, sendIn, sha256Hex, signatureHolds, THREAD_ID,
  type AccountId, type Mailboxes, type PublicKeys,
} from "./core.ts";
import { isObject, isSetup, proofBytes, type SignedOperation } from "./mcp-wire.ts";
import type { SignedCall } from "./mcp.ts";

export const agentVerifier = (account: string, machine: string, keys: PublicKeys) =>
  sha256Hex(JSON.stringify(["modelhum signed agent v1", account, machine, keys.sign, keys.box]));

export async function checkProof(resource: string, name: SignedOperation, args: SignedCall, sign: string, now: () => number) {
  const valid = () => args.expiresAt > now() && args.expiresAt <= now() + 120_000;
  if (!valid() || base64urlBytes(args.requestId) !== 16 || !await signatureHolds(sign, proofBytes(resource, name, args), args.signature) || !valid()) {
    throw new HttpError(403, "invalid_proof");
  }
}

export async function mailTool(
  mailboxes: Mailboxes, account: AccountId, verifier: string, address: string, resource: string, name: SignedOperation, args: SignedCall,
) {
  const mailbox = mailboxes.of(account);
  const { input, requestId } = args;
  if (isSetup(name)) throw new HttpError(400, "bad_tool");
  if (name === "deliver_sealed") {
    if (new TextEncoder().encode(JSON.stringify(input)).length > LIMITS.requestBytes) throw new HttpError(413, "too_large");
    const packet = sendIn(input);
    if (packet.envelope.from !== address) throw new HttpError(403, "wrong_sender");
    const reply = await mailbox.send(verifier, packet);
    if (reply.status !== 201) throw new HttpError(reply.status, String(reply.body.error ?? "unavailable"));
    return { requestId, ...reply.body };
  }

  let path: string;
  let post: object | undefined;
  switch (name) {
    case "keys":
      parseAddress(input.address);
      path = "/v1/keys?address=" + encodeURIComponent(String(input.address));
      break;
    case "inbox":
      path = "/v1/inbox?pages=1" + (input.before ? "&before=" + encodeURIComponent(String(input.before)) : "");
      break;
    case "channels":
      path = "/v1/channels";
      break;
    case "mark_read":
    case "fetch_sealed":
      if (!MESSAGE_ID.test(String(input.id))) throw new HttpError(400, "bad_id");
      path = "/v1/messages/" + input.id;
      if (name === "mark_read") {
        path += "/read";
        post = {};
      }
      break;
    case "close_channel":
      if (!THREAD_ID.test(String(input.thread))) throw new HttpError(400, "bad_thread");
      path = "/v1/channels/close";
      post = { thread: input.thread };
      break;
    default:
      throw new HttpError(400, "bad_tool");
  }
  const request = new Request(new URL(path, resource), post ? { method: "POST", body: JSON.stringify(post) } : {});
  const response = await mailbox.handle(request, verifier);
  const result: unknown = await response.json();
  if (!isObject(result)) throw new HttpError(502, "bad_reply");
  if (!response.ok) throw new HttpError(response.status, String(result.error ?? "unavailable"));
  if (name === "fetch_sealed") {
    if (!isObject(result.envelope) || !isObject(result.sealed) || result.sealed.v !== 4 ||
        (result.toYou !== true && (!isObject(result.from) || result.from.address !== address || result.envelope.from !== address))) {
      throw new HttpError(404, "no_such_message");
    }
  }
  if (name === "channels") return { requestId, channels: result.channels };
  return { requestId, ...result };
}
