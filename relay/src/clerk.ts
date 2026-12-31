export interface ClerkOptions {
  issuer: string;
  audience?: string;
  publishableKey?: string;
  fetchKeys?: (url: string) => Promise<JsonWebKey[]>;
}

export interface Person {
  sub: string;
  email: string;
  name: string;
}

export class TokenError extends Error {}

/** The relay could not get Clerk's signing keys, so it cannot tell if the token is good. A new sign-in does not help. */
export class SigningKeysError extends Error {}

const SKEW_MS = 10_000;
const WEBHOOK_SKEW_MS = 5 * 60_000;
const REFETCH_AFTER_MS = 60_000;
const KEY_LIFETIME_MS = 60 * 60_000;

function decode(part: string): Uint8Array<ArrayBuffer> {
  const text = atob(part.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(new ArrayBuffer(text.length));
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

function parse(part: string): Record<string, unknown> {
  const value: unknown = JSON.parse(new TextDecoder().decode(decode(part)));
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TokenError("not an object");
  return value as Record<string, unknown>;
}

async function fetchKeys(url: string): Promise<JsonWebKey[]> {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) throw new SigningKeysError(`the signing keys could not be fetched (status ${response.status})`);
  const body = (await response.json()) as { keys?: JsonWebKey[] };
  return Array.isArray(body.keys) ? body.keys : [];
}

/**
 * The settings for a Clerk application, from its publishable key. The key is public and holds
 * the address of the application's Frontend API, which is also the issuer of its tokens.
 */
export function clerkFromPublishableKey(publishableKey: string, audience?: string): ClerkOptions {
  const encoded = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec(publishableKey)?.[1];
  let host = "";
  try {
    host = encoded ? new TextDecoder().decode(decode(encoded)).replace(/\$$/, "") : "";
  } catch {
  }
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) || !host.includes(".")) throw new Error("the Clerk publishable key does not hold an address");
  return { issuer: `https://${host}`, publishableKey, ...(audience ? { audience } : {}) };
}

export const looksLikeJwt = (token: string) => /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token);

function claimsVerifier(options: ClerkOptions, now: () => number, kind: "oauth" | "session") {
  const issuer = options.issuer.replace(/\/+$/, "");
  const keys = new Map<string, CryptoKey>();
  let fetchedAt = -Infinity;
  let attemptedAt = -Infinity;
  let refreshing: Promise<void> | undefined;

  async function refresh() {
    const fetched = await (options.fetchKeys ?? fetchKeys)(`${issuer}/.well-known/jwks.json`);
    const updated = new Map<string, CryptoKey>();
    for (const jwk of fetched) {
      const id = (jwk as { kid?: unknown }).kid;
      if (jwk.kty !== "RSA" || typeof id !== "string") continue;
      updated.set(id, await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
    }
    keys.clear();
    for (const [id, key] of updated) keys.set(id, key);
    fetchedAt = Date.now();
  }

  async function keyFor(kid: string): Promise<CryptoKey> {
    const time = Date.now();
    if (time - fetchedAt >= KEY_LIFETIME_MS) keys.clear();
    const cached = keys.get(kid);
    if (cached) return cached;
    if (!refreshing && time - attemptedAt >= REFETCH_AFTER_MS) {
      attemptedAt = time;
      refreshing = refresh()
        .catch((cause: unknown) => { throw cause instanceof SigningKeysError ? cause : new SigningKeysError("the signing keys could not be fetched", { cause }); })
        .finally(() => { refreshing = undefined; });
    }
    if (refreshing) await refreshing;
    const key = keys.get(kid);
    if (!key && fetchedAt < attemptedAt) throw new SigningKeysError("the signing keys could not be fetched");
    if (!key) throw new TokenError("signed with a key this Clerk instance does not list");
    return key;
  }

  return async (token: string) => {
    if (!looksLikeJwt(token)) throw new TokenError("not a token");
    const [headerPart, payloadPart, signaturePart] = token.split(".") as [string, string, string];
    let header: Record<string, unknown>;
    let claims: Record<string, unknown>;
    let signature: Uint8Array<ArrayBuffer>;
    try {
      header = parse(headerPart);
      claims = parse(payloadPart);
      signature = decode(signaturePart);
    } catch {
      throw new TokenError("not a token");
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new TokenError("not signed the way Clerk signs");
    if (kind === "oauth" && header.typ !== "at+jwt" && header.typ !== "application/at+jwt") throw new TokenError("wrong token type");
    if (kind === "session" && header.typ !== undefined && header.typ !== "JWT") throw new TokenError("wrong token type");
    const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
    const good = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", await keyFor(header.kid), signature, signed);
    if (!good) throw new TokenError("the signature does not match");

    const time = now();
    if (typeof claims.iss !== "string" || claims.iss.replace(/\/+$/, "") !== issuer) throw new TokenError("from another issuer");
    if (typeof claims.exp !== "number" || claims.exp * 1000 < time - SKEW_MS) throw new TokenError("expired");
    if (typeof claims.nbf === "number" && claims.nbf * 1000 > time + SKEW_MS) throw new TokenError("not valid yet");
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (options.audience !== undefined && !aud.includes(options.audience)) throw new TokenError("made for another service");
    if (typeof claims.sub !== "string" || claims.sub === "" || claims.sub.length > 200) throw new TokenError("names no user");
    return { claims, sub: claims.sub, aud };
  };
}

export function createOAuthVerifier(options: ClerkOptions, now: () => number, resource: string, clientIds: readonly string[]) {
  const verify = claimsVerifier({ ...options, audience: resource }, now, "oauth");
  return async (token: string) => {
    const { claims, sub, aud } = await verify(token);
    const seconds = now() / 1000;
    if (aud.length !== 1 || claims.act !== undefined) throw new TokenError("made for more than this service");
    if (typeof claims.client_id !== "string" || !clientIds.includes(claims.client_id)) {
      const shown = typeof claims.client_id === "string" && /^https:\/\/chatgpt\.com\/oauth\/[\w./-]{1,200}$/.test(claims.client_id);
      throw new TokenError(shown ? `from a ChatGPT client that this relay does not accept: ${claims.client_id}` : "from another client");
    }
    if (typeof claims.exp !== "number" || claims.exp <= seconds || !Number.isFinite(claims.exp) ||
        typeof claims.iat !== "number" || claims.iat > seconds + SKEW_MS / 1000 ||
        (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > seconds))) throw new TokenError("invalid token time");
    const scopes = claims.scp ?? (typeof claims.scope === "string" ? claims.scope.split(" ") : []);
    if (!Array.isArray(scopes) || !scopes.every((s): s is string => typeof s === "string")) throw new TokenError("invalid scopes");
    return { sub, scopes: new Set(scopes) };
  };
}

export function createVerifier(options: ClerkOptions, now: () => number): (token: string) => Promise<Person> {
  const verify = claimsVerifier(options, now, "session");
  return async (token) => {
    const { claims, sub } = await verify(token);
    if (typeof claims.email !== "string" || claims.email === "") throw new TokenError("carries no email");
    if (claims.email_verified !== true && claims.email_verified !== "true") throw new TokenError("the email is not verified");
    return { sub, email: claims.email, name: typeof claims.name === "string" ? claims.name : "" };
  };
}

/**
 * Whether a webhook call came from Clerk. Clerk sends its webhooks through Svix, which signs the
 * call's id, time and body with HMAC-SHA256 and the endpoint's signing secret:
 * https://docs.svix.com/receiving/verifying-payloads/how-manual
 */
export async function webhookHolds(secret: string, headers: Headers, body: string, now: number): Promise<boolean> {
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatures = headers.get("svix-signature");
  if (!id || !signatures || !timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now - Number(timestamp) * 1000) > WEBHOOK_SKEW_MS) return false;
  const key = await crypto.subtle.importKey("raw", decode(secret.replace(/^whsec_/, "")), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signed = new TextEncoder().encode(`${id}.${timestamp}.${body}`);
  for (const entry of signatures.split(" ")) {
    const [version, signature] = entry.split(",");
    if (version !== "v1" || !signature) continue;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = decode(signature);
    } catch {
      continue;
    }
    if (await crypto.subtle.verify("HMAC", key, bytes, signed)) return true;
  }
  return false;
}
