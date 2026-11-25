// The one place where what Handoff sends to Sentry loses what can name a person or open an
// account. The client and the relay run each envelope through it at their transport, the last
// step before the envelope leaves. It reads the envelope as Sentry's ingest does
// (https://develop.sentry.dev/sdk/data-model/envelopes/), changes the strings of every header and
// payload, and writes each item's length again where the item had one. test/scrub-cases.json
// holds the cases.

export interface Places {
  /** The person's home folder, which becomes ~. */
  userHome?: string;
  /** Handoff's own folder, which becomes <handoff-home>. */
  handoffHome?: string;
  /** The relay built into the client. An address there keeps its origin and path. */
  relay?: string;
}

/** Keys that hold a computer's name, a person, an address of one, or a query, wherever they are. Keys that start with "user." go too. */
const DELETED = new Set(["server_name", "user", "user_agent.original", "server.address", "client.address", "query_string", "url.query", "http.query"]);
/** What an event's request holds besides its address and method. */
const REQUEST_DELETED = new Set(["headers", "cookies", "data", "env"]);
const VALUE_CHARS = 300;

const ADDRESS = /\b(?:https?|wss?):\/\/[^\s"'<>`]+/gi;
const HOME = /(?:\/Users\/|\/home\/|\b[A-Z]:[\\/]Users[\\/])[^\\/\s"'<>:]+/gi;
const BEARER = /\b(Bearer\s+)\S+/g;
const SECRET = /\bh[kli]_[A-Za-z0-9_.-]{16,}|\beyJ[\w-]*\.[\w-]+\.[\w-]*|\b[0-9a-f]{64}\b/gi;
const ACCOUNT = /\bacc_[0-9A-Za-z]{26}\b/g;
/** A device's or an agent's name, as AGENT_NAME in client/src/lib.ts has it, when it is a whole word. */
const NAME = "[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])";
/** An email address, and a Handoff address: <email>, <email>/<device> or <email>/<device>/<agent>. */
const EMAIL = new RegExp(`[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\\.[A-Za-z]{2,}(?:/${NAME}){0,2}`, "g");

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const literal = (place: string) => new RegExp(`${place.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9._-])`, "g");

function cleaner(places: Places): (text: string) => string {
  const named: [RegExp, string][] = [];
  if (places.handoffHome && places.handoffHome.length > 1) named.push([literal(places.handoffHome), "<handoff-home>"]);
  if (places.userHome && places.userHome.length > 1) named.push([literal(places.userHome), "~"]);
  const relay = places.relay === undefined ? null : (URL.parse(places.relay)?.origin ?? null);
  const address = (found: string) => {
    const url = URL.parse(found);
    return url !== null && url.origin === relay ? `${url.origin}${url.pathname}` : "<url>";
  };
  return (text) => {
    for (const [pattern, to] of named) text = text.replace(pattern, to);
    return text.replace(ADDRESS, address).replace(HOME, "~").replace(BEARER, "$1<secret>").replace(SECRET, "<secret>").replace(ACCOUNT, "<account>").replace(EMAIL, "<email>");
  };
}

function walk(value: unknown, clean: (text: string) => string, key?: string): unknown {
  if (typeof value === "string") return clean(value);
  if (Array.isArray(value)) return value.map((each) => walk(each, clean));
  if (!isObject(value)) return value;
  const kept: Record<string, unknown> = {};
  for (const [name, inner] of Object.entries(value)) {
    if (DELETED.has(name) || name.startsWith("user.") || (key === "request" && REQUEST_DELETED.has(name))) continue;
    kept[name] = walk(inner, clean, name);
  }
  return kept;
}

/** A SyntaxError can quote the text it could not read, so its value goes. Other values are cut. */
function shortenExceptions(payload: unknown): void {
  const values = isObject(payload) && isObject(payload.exception) ? payload.exception.values : undefined;
  if (!Array.isArray(values)) return;
  for (const exception of values) {
    if (!isObject(exception) || typeof exception.value !== "string") continue;
    const chars = Array.from(exception.value);
    if (exception.type === "SyntaxError") exception.value = "(removed)";
    else if (chars.length > VALUE_CHARS) exception.value = `${chars.slice(0, VALUE_CHARS - 1).join("")}…`;
  }
}

/**
 * The envelope as it may leave, or null for one that is not an envelope, which then does not
 * leave. An item whose payload is not JSON is left out.
 */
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
  // The envelope header's DSN has the shape of an email address, and Sentry's ingest needs it as it is.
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
