import { mkdirSync } from "node:fs";
import { atTerminal } from "./channels.ts";
import { Exit, EXIT, home, only, out, writeAtomic, type Args } from "./lib.ts";
import { analyticsFile, analyticsState, type Analytics } from "./telemetry.ts";

const SAID: Record<Analytics, string> = {
  sends:
    "Analytics is on for this computer.\n" +
    "Handoff sends error reports, timings and log lines to its makers, through Sentry in the United States.\n" +
    "They do not contain message text, titles, file contents, email addresses or the path of your home folder.\n\n" +
    "To turn it off, run:\n  handoff analytics off",
  "no-address": "Analytics is on for this computer.\nThis build of Handoff has no address for Sentry, so it sends nothing.\n\nTo turn it off, run:\n  handoff analytics off",
  off: "Analytics is off for this computer.\nHandoff sends no error reports, timings or log lines from this computer.\n\nTo turn it on, run:\n  handoff analytics on",
};

/** handoff analytics [on|off]: changes the person's choice, and then says which one holds. */
export function analytics(args: Args): void {
  only(args, []);
  const [word, ...extra] = args.positional;
  if (extra.length > 0 || (word !== undefined && word !== "on" && word !== "off")) throw new Exit(EXIT.usage, "usage: handoff analytics [on|off]");
  if (word === "on" && !atTerminal()) throw new Exit(EXIT.refused, "an AI cannot turn analytics on.\nOnly the person can turn it on, in the Handoff app or in a terminal.");
  if (word !== undefined) {
    mkdirSync(home(), { recursive: true, mode: 0o700 });
    writeAtomic(analyticsFile(home()), `${JSON.stringify({ off: word === "off" })}\n`);
  }
  out(SAID[analyticsState(home())]);
}

/** The end of a handoff setup that made this computer ready, while this run sends analytics. */
export function analyticsNotice(): void {
  if (analyticsState(home()) === "sends") out("\nHandoff sends error reports, timings and log lines to its makers.\nTo turn this off, run:\n  handoff analytics off");
}
