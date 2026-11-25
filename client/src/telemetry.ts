import { readFileSync } from "node:fs";
import { join } from "node:path";

declare const HANDOFF_CLIENT_SENTRY_DSN: string | undefined;

const BUILT_IN_DSN = typeof HANDOFF_CLIENT_SENTRY_DSN === "string" && HANDOFF_CLIENT_SENTRY_DSN !== "" ? HANDOFF_CLIENT_SENTRY_DSN : null;

export const analyticsFile = (home: string) => join(home, "analytics.json");

/**
 * The person's choice in <home>/analytics.json, which the client and the app both read. No file
 * means on. Anything but JSON with "off": false means off, because a damaged file can be the
 * person's attempt to turn analytics off. test/analytics-cases.json holds the cases.
 */
export function analyticsOn(home: string): boolean {
  let text: string;
  try {
    text = readFileSync(analyticsFile(home), "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT";
  }
  try {
    const choice = JSON.parse(text) as unknown;
    return typeof choice === "object" && choice !== null && !Array.isArray(choice) && (choice as { off?: unknown }).off === false;
  } catch {
    return false;
  }
}

/**
 * What analytics does in this run: the person's choice is off; or it is on and this run has a
 * Sentry address, so it sends; or it is on and this run has no address, so it sends nothing.
 */
export type Analytics = "off" | "sends" | "no-address";

export function analyticsState(home: string, dsn = sentryAddress().dsn): Analytics {
  if (!analyticsOn(home)) return "off";
  return dsn === null ? "no-address" : "sends";
}

/** The address when it is a Sentry DSN of a local ingest: http or https, a key, 127.0.0.1 or localhost, and a project id. */
function localIngest(dsn: string): URL | null {
  const url = URL.parse(dsn);
  const local = url !== null && (url.protocol === "http:" || url.protocol === "https:") && url.username !== "" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && /\/\d+$/.test(url.pathname);
  return local ? url : null;
}

/**
 * Where this run would send to Sentry, and why, in the words of handoff logs. HANDOFF_SENTRY_DSN
 * replaces the address that the build put in. Tests and CI set it to off. Only a local ingest
 * can take the place of the built-in address, so the variable cannot send data to another
 * server. test/sentry-dsn-cases.json holds the cases.
 */
export function sentryAddress(variable = process.env.HANDOFF_SENTRY_DSN, builtIn = BUILT_IN_DSN): { dsn: string | null; said: string } {
  if (variable === undefined) return builtIn === null ? { dsn: null, said: "none in this build" } : { dsn: builtIn, said: `${URL.parse(builtIn)?.host ?? "not a URL"}, built in` };
  if (variable === "off") return { dsn: null, said: "none, because HANDOFF_SENTRY_DSN is off" };
  const local = localIngest(variable);
  if (local) return { dsn: variable, said: `${local.host}, from HANDOFF_SENTRY_DSN` };
  return { dsn: null, said: "none, because HANDOFF_SENTRY_DSN is not off or a local address" };
}
