const CALLBACK_URL_CHARS = 1024;
const NOT_PUBLIC_HOST = /(^|\.)(localhost|local|internal|lan|home|arpa|test|invalid|onion)$/;

/** A callback has a public HTTPS address, so that nobody can make another person's machine call into a private network. */
export function callbackUrl(raw: unknown): URL | null {
  if (typeof raw !== "string" || raw.length > CALLBACK_URL_CHARS || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  const host = url.hostname.replace(/\.$/, "");
  const named = host.includes(".") && !host.startsWith("[") && !/^[0-9.]+$/.test(host) && !NOT_PUBLIC_HOST.test(host);
  const plain = url.protocol === "https:" && url.port === "" && url.username === "" && url.password === "" && url.hash === "";
  return named && plain ? url : null;
}

/** The key in a Standard Webhooks secret: https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md */
export function callbackKey(secret: unknown): Uint8Array | null {
  if (typeof secret !== "string" || !/^whsec_[A-Za-z0-9+/]{32,88}={0,2}$/.test(secret)) return null;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  return key.length >= 24 && key.length <= 64 ? key : null;
}

const GROK_URL = /https:\/\/api2\.cursor\.sh\/automations\/webhook\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/i;

/** The personal routine's POST URL. https://docs.grok.com/grok-bot/routine-triggers#webhooks */
export function grokUrl(raw: unknown): URL | null {
  const url = callbackUrl(raw);
  return url && raw === url.href && GROK_URL.exec(raw)?.[0] === raw ? url : null;
}

export const grokKey = (key: unknown): key is string =>
  typeof key === "string" && /^[A-Za-z0-9._~+\/-]{16,512}={0,2}$/.test(key);

/**
 * The URL and the key of a routine, as a person pastes both into one field of Grok Bot. The field
 * has one line, so nothing may stand between them. The key can come first, or as the whole
 * Authorization header that Grok also offers to copy.
 */
export function grokPasted(text: string): { url: URL | null; key: string | null } {
  const url = GROK_URL.exec(text)?.[0];
  const key = (url ? text.replace(url, " ") : text).trim().replace(/^(?:authorization:\s*)?(?:bearer\s+)?/i, "");
  return { url: grokUrl(url), key: grokKey(key) ? key : null };
}
