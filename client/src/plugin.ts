// handoff plugin install|update: adds the copy of the Handoff plugin that the installers keep in
// ~/.handoff/plugin to Codex, with Codex's own `codex plugin` command, or brings Codex's copy up to
// it. update, which the installers run, leaves alone a plugin that the person removed or turned off.

import { existsSync, readFileSync, rmSync } from "node:fs";
import { platform } from "node:os";
import { join, resolve } from "node:path";
import { cachedVersions, codexHome, codexMarketplace, codexPlugin, onPath, PLUGIN_KEY, runCodex, sameFolder } from "./codex.ts";
import { Exit, EXIT, harness, home, only, out, writeAtomic, type Args } from "./lib.ts";
import { dropCodexHooks } from "./notices.ts";

export const pluginCopy = () => join(home(), "plugin");
const installRecord = () => join(home(), "plugin-installed");
const reviewNote = () => join(home(), "plugin-review");

/** What the person still has to do in Codex after the plugin changed, for the Handoff app, until it is dismissed. */
export function pluginReview(): string | null {
  try {
    return readFileSync(reviewNote(), "utf8").trim() || null;
  } catch {
    return null;
  }
}

function installedHomes(): string[] {
  try {
    return readFileSync(installRecord(), "utf8").split("\n").filter((line) => line !== "");
  } catch {
    return [];
  }
}

const installedHere = () => installedHomes().some((folder) => sameFolder(folder, codexHome()));

function recordInstall(): void {
  if (installedHere()) return;
  writeAtomic(installRecord(), [...installedHomes(), resolve(codexHome())].map((folder) => `${folder}\n`).join(""));
}

function versionOf(folder: string): string {
  try {
    const manifest = JSON.parse(readFileSync(join(folder, "plugins", "handoff", ".codex-plugin", "plugin.json"), "utf8")) as { version?: unknown };
    return typeof manifest.version === "string" && /^[0-9A-Za-z.-]{1,40}$/.test(manifest.version) ? manifest.version : "";
  } catch {
    return "";
  }
}

const typed = (path: string) => (/^[A-Za-z0-9_.:/\\-]+$/.test(path) ? path : platform() === "win32" ? `"${path}"` : `'${path.replaceAll("'", `'\\''`)}'`);

const firstLine = (output: string) => output.split(/\r?\n/).find((line) => line.trim() !== "")?.trim().slice(0, 300) ?? "nothing";

export async function plugin(args: Args): Promise<void> {
  only(args, []);
  const [action, ...extra] = args.positional;
  if (extra.length > 0 || (action !== "install" && action !== "update" && action !== "dismiss")) throw new Exit(EXIT.usage, "usage: handoff plugin install|update|dismiss");
  if (action === "dismiss") return rmSync(reviewNote(), { force: true });
  const asked = action === "install";
  const problem = (text: string) => {
    if (asked) throw new Exit(EXIT.refused, text);
    out(text.charAt(0).toUpperCase() + text.slice(1));
  };

  if (!existsSync(codexHome()) && harness() !== "codex") {
    if (asked) out("Codex is not on this machine, so there is nothing to change.");
    return;
  }
  const folder = pluginCopy();
  if (!existsSync(join(folder, ".agents", "plugins", "marketplace.json"))) {
    if (!asked) return;
    throw new Exit(EXIT.refused, `this machine has no copy of the Handoff plugin for Codex.\nThe installer of a newer Handoff puts one in ${folder}.\n\nTo get it, run:\n  handoff update`);
  }
  let version = versionOf(folder);
  const before = codexPlugin();
  const registered = codexMarketplace();
  if (before && before.key !== PLUGIN_KEY) return out(`Codex has the Handoff plugin from another marketplace, ${before.key}, so it was left as it is.`);
  const removedOrOff = (before === null && installedHere()) || before?.enabled === false;
  if (!asked && removedOrOff) return;

  const codex = onPath("codex");
  if (!codex) {
    if (before?.enabled) return out(`The Handoff plugin in Codex stays at its old version, because the codex command is not on PATH.\n\nTo update it, run:\n  codex plugin add ${PLUGIN_KEY}`);
    return out(`Codex gets the Handoff skills and hooks only from the Handoff plugin.\nThe plugin was not added, because the codex command is not on PATH.\n\nTo add it, run:\n  codex plugin marketplace add ${typed(folder)}\n  codex plugin add ${PLUGIN_KEY}`);
  }
  if (registered === null) {
    const added = runCodex(codex, ["plugin", "marketplace", "add", folder]);
    if (!added.ok) return problem(`Codex did not add the Handoff marketplace in ${folder}.\nIt said: ${firstLine(added.output)}`);
  } else if (!sameFolder(registered, folder)) {
    // Codex takes one source for each marketplace name, as when the person added the repository.
    out(`Codex gets the Handoff plugin from ${registered || "another marketplace"}, so ${folder} was not added.`);
    if (!asked) return;
    version = "";
  }
  // Codex asks for a new review of the hooks after any change to the plugin's files, a new version too.
  const known = before?.enabled === true && version !== "" && cachedVersions(before.key).includes(version);
  const installed = runCodex(codex, ["plugin", "add", PLUGIN_KEY]);
  if (!installed.ok || codexPlugin()?.enabled !== true) return problem(`Codex did not install the Handoff plugin.\nIt said: ${firstLine(installed.output)}`);
  recordInstall();

  let hooks: string | null = null;
  try {
    hooks = dropCodexHooks();
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
  }
  const numbered = version ? ` ${version}` : "";
  const changed = before?.enabled === true && version !== "" && !known;
  if (!before?.enabled) {
    out(`Added the Handoff plugin${numbered} to Codex.`);
    out("It gives Codex the Handoff skills, and two hooks that tell a session about new messages when it starts and at each prompt.");
  } else if (known) {
    out(`The Handoff plugin in Codex is up to date, at version ${version}.`);
  } else if (version) {
    out(`The Handoff plugin in Codex is now version ${version}.`);
  } else {
    out("Codex installed the Handoff plugin again, from where it gets it.");
  }
  if (hooks) out(`Removed the Handoff hooks from ${hooks}, because the plugin has the same hooks.`);
  const review = !before?.enabled || hooks
    ? "Codex runs the plugin's hooks only after you review them.\nOpen Codex, run /hooks, and trust the two Handoff hooks."
    : changed
      ? "Codex asks for a new review of the plugin's hooks after each change to the plugin.\nOpen Codex, run /hooks, and trust the two Handoff hooks again."
      : null;
  if (review) {
    out(`\n${review}`);
    if (!before?.enabled || hooks) out("New Codex sessions get the plugin.");
    writeAtomic(reviewNote(), `${review.replaceAll("\n", " ")}\n`);
  }
}
