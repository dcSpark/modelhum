import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CODEX_HOOK_REVIEW, CODEX_HOOK_REVIEW_CLI } from "../../../client/src/codex-hook-review.ts";
import { cachedVersions, codexHome, codexMarketplace, codexPlugin } from "./profile.ts";
import { findPluginCommand, PLUGIN_KEY, runProgram, samePath } from "../../commands.ts";
import { FLAVOR } from "../../../client/src/flavor.ts";
import { Exit, EXIT, home, out, writeAtomic } from "../../../client/src/lib.ts";
import { isNewer } from "../../../client/src/update.ts";
import { details, dropSettingsHooks, firstLine, needsCommand, noCopy, pluginCopy, problemFor, tryAgain, versionOf } from "../../install.ts";

const installRecord = () => join(home(), "plugin-installed");
export const reviewNote = () => join(home(), "plugin-review");

/** What the person still has to do in Codex after the plugin changed, for the Modelhum app, until it is dismissed. */
export function pluginReview(): string | null {
  try {
    return readFileSync(reviewNote(), "utf8").trim() ? CODEX_HOOK_REVIEW : null;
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

const installedHere = () => installedHomes().some((folder) => samePath(folder, codexHome()));

function recordInstall(): void {
  if (installedHere()) return;
  writeAtomic(installRecord(), [...installedHomes(), resolve(codexHome())].map((folder) => `${folder}\n`).join(""));
}

/**
 * Codex looks for a new plugin only when the catalog's own branch has a new commit, and a release
 * makes none on main. `codex plugin add` takes the newest plugin at once.
 */
const fromRepository = (source: string) => /^(https:\/\/github\.com\/|git@github\.com:)?dcSpark\/modelhum(\.git)?$/i.test(source);

export async function repairCodexPlugin(): Promise<void> {
  const plugin = codexPlugin();
  if (!plugin?.enabled || plugin.key !== PLUGIN_KEY) return;
  const folder = pluginCopy();
  const source = codexMarketplace();
  if (!source || (!samePath(source, folder) && !fromRepository(source))) return;
  const version = versionOf(folder, "modelhum/.codex-plugin");
  if (version && cachedVersions(plugin.key).every((cached) => isNewer(`v${version}`, cached))) await forCodex(false, folder);
}

export async function forCodex(asked: boolean, folder: string): Promise<boolean> {
  const problem = problemFor(asked);
  if (!existsSync(join(folder, ".agents", "plugins", "marketplace.json"))) {
    if (!asked) return false;
    throw new Exit(EXIT.refused, noCopy(folder, "Codex"));
  }
  let version = versionOf(folder, "modelhum/.codex-plugin");
  const before = codexPlugin();
  const registered = codexMarketplace();
  if (before && before.key !== PLUGIN_KEY) {
    out(`Codex has the ${FLAVOR.app} plugin from another marketplace, ${before.key}, so it was left as it is.`);
    return true;
  }
  // A plugin that the person removed or turned off stays so, until they ask for it.
  const removedOrOff = (before === null && installedHere()) || before?.enabled === false;
  if (!asked && removedOrOff) return false;

  const codex = await findPluginCommand("codex");
  if (!codex) {
    if (before?.enabled) out(`The ${FLAVOR.app} plugin in Codex stays at its old version, because the codex command is not on PATH.${needsCommand("codex", "update")}`);
    else out(`Did not add the ${FLAVOR.app} plugin to Codex, because the codex command is not on PATH.\n\nCodex gets the ${FLAVOR.app} skills and hooks only from the ${FLAVOR.app} plugin.${needsCommand("codex", "add")}`);
    return true;
  }
  const repository = registered !== null && fromRepository(registered);
  if (registered === null) {
    const added = runProgram(codex, ["plugin", "marketplace", "add", folder]);
    if (!added.ok) {
      problem(`Codex did not add the ${FLAVOR.app} marketplace in ${folder}.\n\nIt said: ${firstLine(added.output)}${tryAgain("codex")}`);
      return true;
    }
  } else if (!repository && !samePath(registered, folder)) {
    // Codex takes one source for each marketplace name, as when the person added the repository.
    out(`Codex gets the ${FLAVOR.app} plugin from ${registered || "another marketplace"}, so ${folder} was not added.`);
    if (!asked) return true;
    version = "";
  }
  // Codex asks for a new review of the hooks after any change to the plugin's files, a new version too.
  const cached = before?.enabled ? cachedVersions(before.key) : [];
  const installed = runProgram(codex, ["plugin", "add", PLUGIN_KEY]);
  if (!installed.ok || codexPlugin()?.enabled !== true) {
    problem(`Codex did not install the ${FLAVOR.app} plugin.\n\nIt said: ${firstLine(installed.output)}${tryAgain("codex")}`);
    return true;
  }
  recordInstall();
  if (repository) version = cachedVersions(PLUGIN_KEY)[0] ?? "";
  const known = version !== "" && cached.includes(version);

  const hooks = dropSettingsHooks("codex");
  const numbered = version ? ` ${version}` : "";
  const changed = before?.enabled === true && version !== "" && !known;
  if (!before?.enabled) out(`Added the ${FLAVOR.app} plugin${numbered} to Codex.`);
  else if (known) out(`The ${FLAVOR.app} plugin in Codex is up to date, at version ${version}.`);
  else if (version) out(`The ${FLAVOR.app} plugin in Codex is now version ${version}.`);
  else out(`Codex installed the ${FLAVOR.app} plugin again, from where it gets it.`);
  details([
    !before?.enabled ? `It gives Codex the ${FLAVOR.app} skills and hooks for new messages.` : "",
    hooks ? `Removed the ${FLAVOR.app} hooks from ${hooks}, because the plugin has the same hooks.` : "",
  ]);
  if (!before?.enabled || hooks || changed) {
    if (!before?.enabled || hooks) out("\nNew Codex sessions get the plugin.");
    out(`\n${CODEX_HOOK_REVIEW_CLI}`);
    writeAtomic(reviewNote(), `${CODEX_HOOK_REVIEW}\n`);
  }
  return true;
}
