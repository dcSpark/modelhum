import { generateKeyPairSync, sign as nodeSign, type KeyObject } from "node:crypto";
import { concat, randomBytes, sha256, toB64Url, utf8, type Base64Url } from "./encoding.ts";
import { RP_ID, type PasskeyPublicKey } from "./webauthn.ts";
import { passkeyIdFromRawId } from "./enroll.ts";
import type { PasskeyId } from "./ids.ts";

export interface AuthenticatorOptions {
  userVerified?: boolean;
  userPresent?: boolean;
  rpId?: string;
  origin?: string;
  type?: string;
  crossOrigin?: boolean;
}

// A software passkey for tests that do not run a browser. It produces the same bytes a
// browser does for an ES256 credential: authenticator data, client data JSON, and a DER signature.
export class SoftAuthenticator {
  readonly id: PasskeyId;
  readonly publicKey: PasskeyPublicKey;
  private readonly privateKey: KeyObject;

  constructor() {
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = pair.privateKey;
    this.id = passkeyIdFromRawId(toB64Url(randomBytes(16)));
    this.publicKey = { spki: toB64Url(pair.publicKey.export({ format: "der", type: "spki" })), alg: -7 };
  }

  private ceremony(type: string, challenge: Uint8Array, o: AuthenticatorOptions) {
    const flags = (o.userPresent === false ? 0 : 0x01) | (o.userVerified === false ? 0 : 0x04);
    const authData = concat(sha256(o.rpId ?? RP_ID), new Uint8Array([flags]), new Uint8Array([0, 0, 0, 1]));
    const client = {
      type: o.type ?? type,
      challenge: toB64Url(challenge),
      origin: o.origin ?? "http://localhost:4567",
      ...(o.crossOrigin ? { crossOrigin: true } : {}),
    };
    const clientDataJSON = utf8(JSON.stringify(client));
    return { authData, clientDataJSON };
  }

  create(challenge: Uint8Array, o: AuthenticatorOptions = {}): { authenticatorData: Base64Url; clientDataJSON: Base64Url } {
    const { authData, clientDataJSON } = this.ceremony("webauthn.create", challenge, o);
    return { authenticatorData: toB64Url(authData), clientDataJSON: toB64Url(clientDataJSON) };
  }

  get(challenge: Uint8Array, o: AuthenticatorOptions = {}) {
    const { authData, clientDataJSON } = this.ceremony("webauthn.get", challenge, o);
    const signature = nodeSign("sha256", concat(authData, sha256(clientDataJSON)), this.privateKey);
    return {
      authenticatorData: toB64Url(authData),
      clientDataJSON: toB64Url(clientDataJSON),
      signature: toB64Url(signature),
    };
  }
}
