import { existsSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { atTerminal } from "./channels.ts";
import { Exit, EXIT, home, only, out, writeAtomic, type Args } from "./lib.ts";
import { analyticsFile, analyticsState, sentryAddress, type Analytics } from "./telemetry.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

const SAID: Record<Analytics, string> = {
  sends:
    "Analytics is on for this computer.\n" +
    "Modelhum sends error reports, timings and log lines to its makers, through Sentry in the United States.\n" +
    "They do not contain message text, titles, file contents, email addresses or the path of your home folder.\n\n" +
    `To turn it off, run:\n  ${COMMAND} analytics off`,
  "no-address": `Analytics is on for this computer.\nThis build of Modelhum has no address for Sentry, so it sends nothing.\n\nTo turn it off, run:\n  ${COMMAND} analytics off`,
  off: `Analytics is off for this computer.\nModelhum sends no error reports, timings or log lines from this computer.\n\nTo turn it on, run:\n  ${COMMAND} analytics on`,
};

export function analytics(args: Args): void {
  only(args, []);
  const [word, ...extra] = args.positional;
  if (extra.length > 0 || (word !== undefined && word !== "on" && word !== "off")) throw new Exit(EXIT.usage, `usage: ${COMMAND} analytics [on|off]`);
  if (word === "on" && !atTerminal()) throw new Exit(EXIT.refused, `an AI cannot turn analytics on.\nOnly the person can turn it on, in the ${FLAVOR.app} app or in a terminal.`);
  if (word !== undefined) chooseAnalytics(word === "on");
  out(SAID[analyticsState(home())]);
}

/** Keeps the person's choice for this computer: from the command, from setup's question, or from the page where they approved this computer. */
export function chooseAnalytics(on: boolean): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  writeAtomic(analyticsFile(home()), `${JSON.stringify({ off: !on })}\n`);
}

const SENDS = `\nModelhum sends error reports, timings and log lines to its makers.\nTo turn this off, run:\n  ${COMMAND} analytics off`;
const CAN_SEND =
  "\nAnalytics is off for this computer.\n" +
  "With analytics on, Modelhum sends error reports, timings and log lines to its makers. They hold no message text.\n\n" +
  `To turn it on, the person runs in a terminal:\n  ${COMMAND} analytics on`;

/**
 * After a setup that made this computer ready. A person who chose on the page where they approved this
 * computer has a choice already. A person at a terminal with no choice yet is asked, and no answer means off.
 * An AI is not asked, because only the person can turn analytics on.
 */
export async function analyticsAfterSetup(): Promise<void> {
  if (analyticsState(home()) === "sends") return out(SENDS);
  if (existsSync(analyticsFile(home())) || sentryAddress().dsn === null) return;
  if (!atTerminal() || !process.stdin.isTTY || !process.stdout.isTTY) return out(CAN_SEND);
  const asked = createInterface({ input: process.stdin, output: process.stdout });
  try {
    out("\nModelhum can send error reports, timings and log lines to its makers. They hold no message text.");
    const answer = (await asked.question("Send them from this computer? This is optional. [y/N] ")).trim().toLowerCase();
    chooseAnalytics(answer === "y" || answer === "yes");
  } finally {
    asked.close();
  }
  out(analyticsState(home()) === "sends" ? `Analytics is on for this computer.\nTo turn it off, run:\n  ${COMMAND} analytics off` : "Analytics is off for this computer.");
}
