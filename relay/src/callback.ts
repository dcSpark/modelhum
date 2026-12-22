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

/** The personal routine's POST URL. https://docs.grok.com/grok-bot/routine-triggers#webhooks */
export function grokUrl(raw: unknown): URL | null {
  const url = callbackUrl(raw);
  if (!url || url.origin !== "https://api2.cursor.sh" || url.href !== url.origin + url.pathname || raw !== url.href) return null;
  return /^\/automations\/webhook\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(url.pathname) ? url : null;
}

export const grokKey = (key: unknown): key is string =>
  typeof key === "string" && /^[A-Za-z0-9._~+\/-]{16,512}={0,2}$/.test(key);
