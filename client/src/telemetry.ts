import { readFileSync } from "node:fs";
import { join } from "node:path";

declare const HANDOFF_CLIENT_SENTRY_DSN: string | undefined;

const BUILT_IN_DSN = typeof HANDOFF_CLIENT_SENTRY_DSN === "string" && HANDOFF_CLIENT_SENTRY_DSN !== "" ? HANDOFF_CLIENT_SENTRY_DSN : null;

export const analyticsFile = (home: string) => join(home, "analytics.json");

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

export type Analytics = "off" | "sends" | "no-address";

export function analyticsState(home: string, dsn = sentryAddress().dsn): Analytics {
  if (!analyticsOn(home)) return "off";
  return dsn === null ? "no-address" : "sends";
}

function localIngest(dsn: string): URL | null {
  const url = URL.parse(dsn);
  const local = url !== null && (url.protocol === "http:" || url.protocol === "https:") && url.username !== "" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && /\/\d+$/.test(url.pathname);
  return local ? url : null;
}

export function sentryAddress(environment: NodeJS.ProcessEnv = process.env, builtIn = BUILT_IN_DSN): { dsn: string | null; said: string } {
  const variable = environment.HANDOFF_SENTRY_DSN;
  if (variable === undefined) return builtIn === null ? { dsn: null, said: "none in this build" } : { dsn: builtIn, said: `${URL.parse(builtIn)?.host ?? "not a URL"}, built in` };
  if (variable === "off") return { dsn: null, said: "none, because HANDOFF_SENTRY_DSN is off" };
  const local = localIngest(variable);
  if (local) return { dsn: variable, said: `${local.host}, from HANDOFF_SENTRY_DSN` };
  return { dsn: null, said: "none, because HANDOFF_SENTRY_DSN is not off or a local address" };
}
