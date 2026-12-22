export interface Places {
  userHome?: string;
  modelhumHome?: string;
  relay?: string;
}

const DELETED = new Set(["breadcrumbs", "server_name", "user", "user_agent.original", "server.address", "client.address", "query_string", "url.query", "http.query"]);
const REQUEST_DELETED = new Set(["headers", "cookies", "data", "env"]);
const VALUE_CHARS = 300;

const WEB_ADDRESS = /\b(?:https?|wss?):\/\/[^\s"'<>`]+/gi;
const HOME = /(?:\/Users\/|\/home\/|\b[A-Z]:[\\/]Users[\\/])[^\\/\s"'<>:]+/gi;
const WEBHOOK_PATH = /\/automations\/webhook\/[a-f0-9-]+/gi;
const BEARER = /\b(Bearer\s+)\S+/g;
const SECRET = /\bh[kli]_[A-Za-z0-9_.-]{16,}|\beyJ[\w-]*\.[\w-]+\.[\w-]*|\b[0-9a-f]{64}\b/gi;
const ACCOUNT = /\bacc_[0-9A-Za-z]{26}\b/g;
const NAME = "[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])";
const EMAIL_OR_MODELHUM_ADDRESS = new RegExp(`[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\\.[A-Za-z]{2,}(?:/${NAME}){0,2}`, "g");

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const literal = (place: string) => new RegExp(`${place.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9._-])`, "g");

function cleaner(places: Places): (text: string) => string {
  const named: [RegExp, string][] = [];
  if (places.modelhumHome && places.modelhumHome.length > 1) named.push([literal(places.modelhumHome), "<modelhum-home>"]);
  if (places.userHome && places.userHome.length > 1) named.push([literal(places.userHome), "~"]);
  const relay = places.relay === undefined ? null : (URL.parse(places.relay)?.origin ?? null);
  const address = (found: string) => {
    const url = URL.parse(found);
    return url !== null && url.origin === relay ? `${url.origin}${url.pathname}` : "<url>";
  };
  return (text) => {
    for (const [pattern, to] of named) text = text.replace(pattern, to);
    return text.replace(WEB_ADDRESS, address).replace(WEBHOOK_PATH, "<url>").replace(HOME, "~").replace(BEARER, "$1<secret>").replace(SECRET, "<secret>").replace(ACCOUNT, "<account>").replace(EMAIL_OR_MODELHUM_ADDRESS, "<email>");
  };
}

function walk(value: unknown, clean: (text: string) => string, key?: string): unknown {
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map((each) => walk(each, clean));
  if (!isObject(value)) return value;
  const kept: Record<string, unknown> = {};
  for (const [name, inner] of Object.entries(value)) {
    if (DELETED.has(name) || name.startsWith("user.") || name.startsWith("culture.") || (key === "request" && REQUEST_DELETED.has(name)) || (key === "contexts" && name === "culture")) continue;
    kept[name] = walk(inner, clean, name);
  }
  return kept;
}

function shortenExceptions(payload: unknown): void {
  const values = isObject(payload) && isObject(payload.exception) ? payload.exception.values : undefined;
  if (!Array.isArray(values)) return;
  for (const exception of values) {
    if (!isObject(exception) || typeof exception.value !== "string") continue;
    const chars = Array.from(exception.value);
    // V8 and JavaScriptCore put the text that JSON.parse could not read in a SyntaxError's message.
    if (exception.type === "SyntaxError") exception.value = "(removed)";
    else if (chars.length > VALUE_CHARS) exception.value = `${chars.slice(0, VALUE_CHARS - 1).join("")}…`;
  }
}

/** The envelope as it may leave. Null means that nothing may leave. An item whose payload is not JSON is left out. */
export function scrub(envelope: string | Uint8Array, places: Places = {}): string | null {
  const bytes = typeof envelope === "string" ? encoder.encode(envelope) : envelope;
  const clean = cleaner(places);
  let at = 0;
  const line = () => {
    const found = bytes.indexOf(10, at);
    const end = found === -1 ? bytes.length : found;
    const part = bytes.subarray(at, end);
    at = end + 1;
    return part;
  };
  const json = (part: Uint8Array): unknown => JSON.parse(decoder.decode(part));
  const header = (part: Uint8Array): Record<string, unknown> | null => {
    try {
      const parsed = json(part);
      return isObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const top = header(line());
  if (top === null) return null;
  const cleanTop = walk(top, clean) as Record<string, unknown>;
  // Sentry reads the envelope header's dsn to route an envelope that comes through a tunnel, and
  // the address pattern would replace it: https://develop.sentry.dev/sdk/data-model/envelopes/
  if (typeof top.dsn === "string") cleanTop.dsn = top.dsn;
  const lines = [JSON.stringify(cleanTop)];
  while (at < bytes.length) {
    const item = header(line());
    if (item === null) return null;
    let payload: Uint8Array;
    if ("length" in item) {
      const length = item.length;
      if (typeof length !== "number" || !Number.isInteger(length) || length < 0 || at + length > bytes.length) return null;
      payload = bytes.subarray(at, at + length);
      at += length;
      if (bytes[at] === 10) at++;
    } else {
      payload = line();
    }
    let parsed: unknown;
    try {
      parsed = json(payload);
    } catch {
      continue;
    }
    const cleaned = walk(parsed, clean);
    shortenExceptions(cleaned);
    const text = JSON.stringify(cleaned);
    const head = walk(item, clean) as Record<string, unknown>;
    if ("length" in item) head.length = encoder.encode(text).length;
    lines.push(JSON.stringify(head), text);
  }
  return `${lines.join("\n")}\n`;
}
