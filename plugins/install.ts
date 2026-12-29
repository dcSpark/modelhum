import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND, FLAVOR } from "../client/src/flavor.ts";
import { clientCommand, Exit, EXIT, home, out } from "../client/src/lib.ts";
import { dropHooksOf } from "../client/src/notices.ts";

export const pluginCopy = () => join(home(), "plugin");

export const TAKERS = ["claude", "codex"] as const;
export type Taker = (typeof TAKERS)[number];

export function versionOf(folder: string, manifest: string): string {
  try {
    const parsed = JSON.parse(readFileSync(join(folder, "plugins", manifest, "plugin.json"), "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && /^[0-9A-Za-z.-]{1,40}$/.test(parsed.version) ? parsed.version : "";
  } catch {
    return "";
  }
}

export const firstLine = (output: string) => output.split(/\r?\n/).find((line) => line.trim() !== "")?.trim().slice(0, 300) ?? "nothing";

export const problemFor = (asked: boolean) => (text: string) => {
  if (asked) throw new Exit(EXIT.refused, text);
  out(text.charAt(0).toUpperCase() + text.slice(1));
};

export const tryAgain = (program: Taker) => `\n\nTo try again, run:\n  ${COMMAND} plugin install --only ${program}`;

export const needsCommand = (program: Taker, to: "add" | "update") => `\n\nTo ${to} it, install the ${program} command so that it is on PATH, then run:\n  ${clientCommand()} plugin install --only ${program}`;

export const noCopy = (folder: string, name: string) => `this machine has no copy of the ${FLAVOR.app} plugin for ${name}.\nThe installer of a newer Modelhum puts one in ${folder}.\n\nTo get it, run:\n  ${clientCommand()} update`;

export function details(lines: string[]): void {
  const said = lines.filter((line) => line !== "");
  if (said.length > 0) out(`\n${said.join("\n")}`);
}

/** notices on says when the settings file is not valid JSON, so this leaves such a file as it is. */
export function dropSettingsHooks(program: Taker): string | null {
  try {
    return dropHooksOf(program);
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    return null;
  }
}
