// A stand-in for a Clerk instance in tests: a signing key, the list of public keys a relay
// fetches, and tokens like the ones the Handoff app gets for a person who is signed in.

import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import type { ClerkOptions } from "../relay/src/clerk.ts";

const clerkKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const strangerKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const ISSUER = "https://clerk.handoff.test";

const keysAt = (issuer: string) => async (url: string) => {
  if (url !== `${issuer}/.well-known/jwks.json`) throw new Error(`unexpected key address ${url}`);
  return [{ ...clerkKey.publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256", use: "sig" } as JsonWebKey];
};

export const clerk: ClerkOptions = { issuer: ISSUER, audience: "handoff", publishableKey: "pk_test_example", fetchKeys: keysAt(ISSUER) };

/** The same instance at another address, such as a server of a test's own that hands a browser Clerk's script. Its tokens name that address. */
export const clerkAt = (issuer: string): ClerkOptions => ({ ...clerk, issuer, fetchKeys: keysAt(issuer) });

export const b64 = (data: Buffer | string) => Buffer.from(data).toString("base64url");

export function signedToken(claims: Record<string, unknown>, how: { key?: KeyObject; kid?: string; alg?: string } = {}): string {
  const header = b64(JSON.stringify({ alg: how.alg ?? "RS256", kid: how.kid ?? "key-1", typ: "JWT" }));
  const payload = b64(JSON.stringify(claims));
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(how.key ?? clerkKey.privateKey);
  return `${header}.${payload}.${b64(signature)}`;
}

/** The token the app gets from Clerk for a person who is signed in. */
export function signedIn(now: () => number, email: string, changes: Record<string, unknown> = {}, how: Parameters<typeof signedToken>[1] = {}): string {
  const seconds = Math.floor(now() / 1000);
  return signedToken({ iss: ISSUER, aud: "handoff", sub: `user_${email}`, email, email_verified: true, name: "Ana Pérez", exp: seconds + 60, nbf: seconds - 5, ...changes }, how);
}
