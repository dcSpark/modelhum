import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atTerminal } from "./channels.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";
import { Exit, EXIT, home, only, out, plural, writeAtomic, type Args } from "./lib.ts";

export type WakeLimit = { mode: "channel" } | { mode: "unlimited" } | { mode: "rolling"; burst: number; seconds: number };

const defaultLimit = { mode: "rolling", burst: 20, seconds: 10 } as const;
const file = () => join(home(), "wake-limit.json");
const inRange = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 3600;

export function wakeLimit(): WakeLimit {
  try {
    const { mode, burst, seconds } = JSON.parse(readFileSync(file(), "utf8"));
    if (mode === "channel" || mode === "unlimited") return { mode };
    if (mode === "rolling" && inRange(burst) && inRange(seconds)) return { mode, burst, seconds };
  } catch {
    return defaultLimit;
  }
  return defaultLimit;
}

function parseLimit([mode, ...values]: string[]): WakeLimit {
  if (values.length === 0) {
    if (mode === "channel" || mode === "unlimited") return { mode };
    if (mode === "rolling") return defaultLimit;
  }
  if (mode === "rolling" && values.length === 2 && values.every((s) => /^\d+$/.test(s))) {
    const [burst, seconds] = values.map(Number);
    if (inRange(burst) && inRange(seconds)) return { mode, burst, seconds };
  }
  throw new Exit(EXIT.usage, `usage: ${COMMAND} wake-limit [channel | unlimited | rolling [<burst> <seconds>]]\nUse whole numbers from 1 to 3600 for both values.`);
}

export function wakeLimitCommand(args: Args): void {
  only(args, []);
  if (args.positional.length > 0) {
    const limit = parseLimit(args.positional);
    if (!atTerminal()) throw new Exit(EXIT.refused, `Only a person can change the wake limit.\nUse Settings in ${FLAVOR.app} or run the command in a terminal.`);
    mkdirSync(home(), { recursive: true, mode: 0o700 });
    writeAtomic(file(), `${JSON.stringify(limit)}\n`);
  }
  const limit = wakeLimit();
  switch (limit.mode) {
    case "channel": return out("This computer uses each channel's limit for automatic wakes.");
    case "unlimited": return out("Automatic wakes are unlimited on this computer.\nAgents can keep each other active and increase costs.");
    case "rolling": return out(`This computer allows up to ${plural(limit.burst, "automatic wake")} per agent in each channel.\nEach agent gets one wake back every ${plural(limit.seconds, "second")}.`);
  }
}
