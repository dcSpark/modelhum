// Checks the tokens that Clerk signs for a person who is signed in.
//
// The Handoff app signs a person in with Clerk and sends the relay the short-lived session token
// that Clerk gives it. The Clerk application is set up to put the person's primary email and
// whether Clerk verified it into that token (Sessions > Customize session token):
//
//   { "email": "{{user.primary_email_address}}", "email_verified": "{{user.email_verified}}", "name": "{{user.full_name}}" }
//
// The relay trusts an email only from such a token, with a good signature from the Clerk
// instance it is set up for.
//
// No dependencies: the signature is checked with Web Crypto, which Node and Workers both have.

export interface ClerkOptions {
  /** The Clerk instance's Frontend API address. It is also the issuer of the instance's tokens. */
  issuer: string;
  /** When set, a token must name this audience, so one made for another service is refused. */
  audience?: string;
  /** The key the app shows Clerk's sign-in with. It is public. */
  publishableKey?: string;
  /** Fetches the instance's signing keys. Tests replace it. */
  fetchKeys?: (url: string) => Promise<JsonWebKey[]>;
}

/** What a good token says about the person. */
export interface Person {
  /** Clerk's id for the user. */
  sub: string;
  email: string;
  name: string;
}

export class TokenError extends Error {}

const SKEW_MS = 10_000;
const REFETCH_AFTER_MS = 60_000;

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
  if (!response.ok) throw new TokenError(`the signing keys could not be fetched (status ${response.status})`);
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
    // Not a publishable key.
  }
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host) || !host.includes(".")) throw new Error("the Clerk publishable key does not hold an address");
  return { issuer: `https://${host}`, publishableKey, ...(audience ? { audience } : {}) };
}

export const looksLikeJwt = (token: string) => /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token);

/** Returns a function that checks one token and says who it is for, or throws a TokenError. */
export function createVerifier(options: ClerkOptions, now: () => number): (token: string) => Promise<Person> {
  const issuer = options.issuer.replace(/\/+$/, "");
  const keys = new Map<string, CryptoKey>();
  let fetchedAt = 0;

  async function keyFor(kid: string): Promise<CryptoKey> {
    // A key id the relay has not seen may be a new signing key, so the keys are fetched again,
    // but not more than once a minute.
    if (!keys.has(kid) && Date.now() - fetchedAt > REFETCH_AFTER_MS) {
      fetchedAt = Date.now();
      const fetched = await (options.fetchKeys ?? fetchKeys)(`${issuer}/.well-known/jwks.json`);
      keys.clear();
      for (const jwk of fetched) {
        const id = (jwk as { kid?: unknown }).kid;
        if (jwk.kty !== "RSA" || typeof id !== "string") continue;
        keys.set(id, await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
      }
    }
    const key = keys.get(kid);
    if (!key) throw new TokenError("signed with a key this Clerk instance does not list");
    return key;
  }

  return async (token: string): Promise<Person> => {
    if (!looksLikeJwt(token)) throw new TokenError("not a token");
    const [headerPart, payloadPart, signaturePart] = token.split(".") as [string, string, string];
    let header: Record<string, unknown>;
    let claims: Record<string, unknown>;
    try {
      header = parse(headerPart);
      claims = parse(payloadPart);
    } catch {
      throw new TokenError("not a token");
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new TokenError("not signed the way Clerk signs");
    const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
    const good = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", await keyFor(header.kid), decode(signaturePart), signed);
    if (!good) throw new TokenError("the signature does not match");

    const time = now();
    if (typeof claims.iss !== "string" || claims.iss.replace(/\/+$/, "") !== issuer) throw new TokenError("from another issuer");
    if (typeof claims.exp !== "number" || claims.exp * 1000 < time - SKEW_MS) throw new TokenError("expired");
    if (typeof claims.nbf === "number" && claims.nbf * 1000 > time + SKEW_MS) throw new TokenError("not valid yet");
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (options.audience !== undefined && !audiences.includes(options.audience)) throw new TokenError("made for another service");
    if (typeof claims.sub !== "string" || claims.sub === "" || claims.sub.length > 200) throw new TokenError("names no user");
    if (typeof claims.email !== "string" || claims.email === "") throw new TokenError("carries no email");
    if (claims.email_verified !== true && claims.email_verified !== "true") throw new TokenError("the email is not verified");
    return { sub: claims.sub, email: claims.email, name: typeof claims.name === "string" ? claims.name : "" };
  };
}
