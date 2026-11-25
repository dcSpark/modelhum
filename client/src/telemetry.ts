import { readFileSync } from "node:fs";
import { join } from "node:path";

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
