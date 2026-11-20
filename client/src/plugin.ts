// handoff plugin install|update: Handoff as a plugin of Codex. The plugin gives Codex the Handoff
// skills and the two hooks that tell a session about new messages, as one piece that Codex lists
// among its plugins, as it lists Impeccable. Its files are in plugins/handoff of the repository.
//
// The installers unpack the release's copy of the plugin into ~/.handoff/plugin, which is a
// marketplace named handoff with the one plugin handoff, and then run `handoff plugin update`.
//
// - install adds that marketplace to Codex and installs the plugin from it, or brings the plugin
//   up to the version of the copy.
// - update, which the installers run, does the same, except that it leaves alone a plugin that
//   the person removed or turned off in Codex. On a machine without Codex it does nothing.
//
// Both use Codex's own command, codex plugin, and change Codex's settings only through it. When
// the plugin is on, Codex no longer needs what Handoff gave it before the plugin: the hooks in
// hooks.json, and the skills in ~/.agents/skills when no other program reads them there.

import { existsSync, readFileSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { cachedVersions, codexHome, codexMarketplace, codexPlugin, onPath, PLUGIN_KEY, runCodex, sameFolder } from "./codex.ts";
import { Exit, EXIT, harness, home, only, out, tidyCodexSkills, type Args } from "./lib.ts";
import { dropCodexHooks } from "./notices.ts";

/** The copy of the plugin that the installers keep, as a marketplace that Codex can add. */
export const pluginCopy = () => join(home(), "plugin");

/** The version in the copy's manifest, or "" when it has none. */
function versionOf(folder: string): string {
  try {
    const manifest = JSON.parse(readFileSync(join(folder, "plugins", "handoff", ".codex-plugin", "plugin.json"), "utf8")) as { version?: unknown };
    return typeof manifest.version === "string" && /^[0-9A-Za-z.-]{1,40}$/.test(manifest.version) ? manifest.version : "";
  } catch {
    return "";
  }
}

/** A path as a person types it into a shell. */
const typed = (path: string) => (/^[A-Za-z0-9_.:/\\-]+$/.test(path) ? path : platform() === "win32" ? `"${path}"` : `'${path.replaceAll("'", `'\\''`)}'`);

/** The first line that Codex printed, to say why it failed. */
const firstLine = (output: string) => output.split(/\r?\n/).find((line) => line.trim() !== "")?.trim().slice(0, 300) ?? "nothing";

export async function plugin(args: Args): Promise<void> {
  only(args, []);
  const [action, ...extra] = args.positional;
  if (extra.length > 0 || (action !== "install" && action !== "update")) throw new Exit(EXIT.usage, "usage: handoff plugin install|update");
  const asked = action === "install";
  /** A problem stops install, which a person runs. update, which the installers run, says it and ends. */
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
  // A plugin that the person removed or turned off stays so, until they ask for it.
  if (!asked && ((before === null && registered !== null) || before?.enabled === false)) return;

  const codex = onPath("codex");
  if (!codex) {
    if (before?.enabled) return out(`The Handoff plugin in Codex stays at its old version, because the codex command is not on PATH.\n\nTo update it, run:\n  codex plugin add ${PLUGIN_KEY}`);
    return out(`Did not add the Handoff plugin to Codex, because the codex command is not on PATH.\n\nTo add it, run:\n  codex plugin marketplace add ${typed(folder)}\n  codex plugin add ${PLUGIN_KEY}`);
  }
  if (registered === null) {
    const added = runCodex(codex, ["plugin", "marketplace", "add", folder]);
    if (!added.ok) return problem(`Codex did not add the Handoff marketplace in ${folder}.\nIt said: ${firstLine(added.output)}`);
  } else if (!sameFolder(registered, folder)) {
    // As when the person added the repository as the marketplace. The installers keep to it.
    out(`Codex gets the Handoff plugin from ${registered || "another marketplace"}, so ${folder} was not added.`);
    if (!asked) return;
    version = "";
  }
  // Codex asks for a new review of the hooks after any change to the plugin's files. Its version
  // changes only with them, so a version that Codex does not have yet asks for one.
  const known = before?.enabled === true && version !== "" && cachedVersions(before.key).includes(version);
  const installed = runCodex(codex, ["plugin", "add", PLUGIN_KEY]);
  if (!installed.ok || codexPlugin()?.enabled !== true) return problem(`Codex did not install the Handoff plugin.\nIt said: ${firstLine(installed.output)}`);

  let hooks: string | null = null;
  try {
    hooks = dropCodexHooks();
  } catch (e) {
    // A hooks.json that is not valid JSON stays as it is. notices on says so too.
    if (!(e instanceof Exit)) throw e;
  }
  const skills = tidyCodexSkills();
  const numbered = version ? ` ${version}` : "";
  // From another marketplace the version is not known here, so nothing is said of a review.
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
  if (skills) out(`Removed the Handoff skills from ${skills}, because the plugin has them.`);
  if (!before?.enabled || hooks) {
    out("\nCodex runs the plugin's hooks only after you review them.\nOpen Codex, run /hooks, and trust the two Handoff hooks.");
    out("New Codex sessions get the plugin.");
  } else if (changed) {
    out("\nCodex asks for a new review of the plugin's hooks after each change to the plugin.\nOpen Codex, run /hooks, and trust the two Handoff hooks again.");
  }
}
