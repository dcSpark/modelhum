import { createHmac, createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import type { ClerkOptions } from "../relay/src/clerk.ts";

const clerkKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const strangerKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const ISSUER = "https://clerk.modelhum.test";

const keysAt = (issuer: string) => async (url: string) => {
  if (url !== `${issuer}/.well-known/jwks.json`) throw new Error(`unexpected key address ${url}`);
  return [{ ...clerkKey.publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256", use: "sig" } as JsonWebKey];
};

export const clerk: ClerkOptions = { issuer: ISSUER, audience: "modelhum", publishableKey: "pk_test_example", fetchKeys: keysAt(ISSUER) };

export const clerkAt = (issuer: string): ClerkOptions => ({ ...clerk, issuer, fetchKeys: keysAt(issuer) });

export const b64 = (data: Buffer | string) => Buffer.from(data).toString("base64url");

export function signedToken(claims: Record<string, unknown>, how: { key?: KeyObject; kid?: string; alg?: string; typ?: string } = {}): string {
  const header = b64(JSON.stringify({ alg: how.alg ?? "RS256", kid: how.kid ?? "key-1", typ: how.typ ?? "JWT" }));
  const payload = b64(JSON.stringify(claims));
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(how.key ?? clerkKey.privateKey);
  return `${header}.${payload}.${b64(signature)}`;
}

export function signedIn(now: () => number, email: string, changes: Record<string, unknown> = {}, how: Parameters<typeof signedToken>[1] = {}): string {
  const seconds = Math.floor(now() / 1000);
  return signedToken({ iss: ISSUER, aud: "modelhum", sub: `user_${email}`, email, email_verified: true, name: "Ana Pérez", exp: seconds + 60, nbf: seconds - 5, ...changes }, how);
}

export const WEBHOOK_SECRET = `whsec_${Buffer.from("the signing secret of the test webhook").toString("base64")}`;

/** A call from Clerk to the relay's webhook, signed as Svix signs it. */
export function clerkWebhook(now: () => number, event: object, how: { secret?: string; at?: number; body?: string } = {}): Request {
  const id = `msg_${Math.random().toString(36).slice(2)}`;
  const timestamp = String(Math.floor((how.at ?? now()) / 1000));
  const body = how.body ?? JSON.stringify(event);
  const key = Buffer.from((how.secret ?? WEBHOOK_SECRET).replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return new Request("https://relay.test/clerk/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${b64("an old one")} v1,${signature}` },
    body,
  });
}
