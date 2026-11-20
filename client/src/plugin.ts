// handoff plugin install|update [--only claude|codex]: Handoff as a plugin of Claude Code and of
// Codex. The plugin gives each program the Handoff skills and the hooks that tell a session about
// new messages, as one piece that the program lists among its plugins, as Codex lists Impeccable.
// Each program has its plugin in a folder of its own: plugins/handoff for Codex, and
// plugins/claude-code for Claude Code, both with the same skills. Codex takes every file in its
// plugin's folder into the trust of the plugin's hooks, so a file of Claude Code's there would make
// Codex ask for a new review whenever that file changes.
//
// The installers unpack the release's copy of the plugin into ~/.handoff/plugin, which is a
// marketplace named handoff with the one plugin handoff, for both programs, and then run
// `handoff plugin update`.
//
// - install adds that marketplace to the program and installs the plugin from it, or brings the
//   plugin up to the version of the copy. Run from an AI, it changes only the program it runs in.
// - update, which the installers run, does the same for each program on this machine, except that
//   it leaves alone a plugin that the person removed or turned off there.
//
// Both use each program's own command, claude plugin and codex plugin, and change the program's
// settings only through it. When the plugin is on, the program no longer needs what Handoff gave it
// before the plugin: the hooks in Claude Code's settings.json or Codex's hooks.json, and the skills
// in ~/.claude/skills, or in ~/.agents/skills when no other program reads them there.

import { existsSync, readFileSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import { claudeDir, claudeMarketplace, claudePlugin, runsShHooks, tidyClaudeSkills } from "./claude.ts";
import { codexHome, codexMarketplace, codexPlugin, MARKETPLACE, onPath, PLUGIN_KEY, runCodex as runProgram, sameFolder } from "./codex.ts";
import { Exit, EXIT, flag, harness, home, only, out, PROGRAMS, putSkills, tidyCodexSkills, type Args } from "./lib.ts";
import { dropHooksOf } from "./notices.ts";

/** The copy of the plugin that the installers keep, as a marketplace that both programs can add. */
export const pluginCopy = () => join(home(), "plugin");

/** The programs that take the plugin, in the order that they are done. */
const TAKERS = ["claude", "codex"] as const;
type Taker = (typeof TAKERS)[number];

/** The version in the copy's manifest for one program, such as handoff/.codex-plugin, or "" when it has none. */
function versionOf(folder: string, manifest: string): string {
  try {
    const parsed = JSON.parse(readFileSync(join(folder, "plugins", manifest, "plugin.json"), "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && /^[0-9A-Za-z.-]{1,40}$/.test(parsed.version) ? parsed.version : "";
  } catch {
    return "";
  }
}

/** A path as a person types it into a shell. */
const typed = (path: string) => (/^[A-Za-z0-9_.:/\\-]+$/.test(path) ? path : platform() === "win32" ? `"${path}"` : `'${path.replaceAll("'", `'\\''`)}'`);

/** The first line that a program printed, to say why it failed. */
const firstLine = (output: string) => output.split(/\r?\n/).find((line) => line.trim() !== "")?.trim().slice(0, 300) ?? "nothing";

/** Whether the program is on this machine, or the command runs in it. */
const isHere = (program: Taker) => existsSync(program === "claude" ? claudeDir() : codexHome()) || harness() === program;

export async function plugin(args: Args): Promise<void> {
  only(args, ["only"]);
  const [action, ...extra] = args.positional;
  const named = flag(args, "only")?.toLowerCase();
  if (extra.length > 0 || (action !== "install" && action !== "update") || (named !== undefined && !(TAKERS as readonly string[]).includes(named))) {
    throw new Exit(EXIT.usage, "usage: handoff plugin install|update [--only claude|codex]");
  }
  const asked = action === "install";
  // From an AI, install changes the program it runs in and no other. update is the installers'
  // step, so it does each program here, as the installers give each program its skills.
  const running = harness();
  if (asked && named === undefined && running !== null && !(TAKERS as readonly string[]).includes(running)) {
    return out(`${PROGRAMS[running] ?? running} takes no plugin, so nothing changed.\nIt has the Handoff skills as files.`);
  }
  const one = (named ?? (asked && running !== null ? running : undefined)) as Taker | undefined;
  const programs = TAKERS.filter((program) => (one === undefined || program === one) && isHere(program));
  if (programs.length === 0) {
    if (asked) out(one ? `${PROGRAMS[one]} is not on this machine, so there is nothing to change.` : "Found neither Claude Code nor Codex on this machine, so there is nothing to change.");
    return;
  }
  for (const [at, program] of programs.entries()) {
    const said = await (program === "claude" ? forClaude : forCodex)(asked, pluginCopy());
    // A blank line between the two programs' parts.
    if (said && at < programs.length - 1) out("");
  }
}

/**
 * Says a problem: install, which a person runs, stops on it. update, which the installers run,
 * says it and goes on.
 */
const problemFor = (asked: boolean) => (text: string) => {
  if (asked) throw new Exit(EXIT.refused, text);
  out(text.charAt(0).toUpperCase() + text.slice(1));
};

const noCopy = (folder: string, name: string) => `this machine has no copy of the Handoff plugin for ${name}.\nThe installer of a newer Handoff puts one in ${folder}.\n\nTo get it, run:\n  handoff update`;

/** Codex's part. Returns whether it printed anything. */
async function forCodex(asked: boolean, folder: string): Promise<boolean> {
  const problem = problemFor(asked);
  if (!existsSync(join(folder, ".agents", "plugins", "marketplace.json"))) {
    if (!asked) return false;
    throw new Exit(EXIT.refused, noCopy(folder, "Codex"));
  }
  let version = versionOf(folder, "handoff/.codex-plugin");
  const before = codexPlugin();
  const registered = codexMarketplace();
  // A plugin that the person removed or turned off stays so, until they ask for it.
  if (!asked && ((before === null && registered !== null) || before?.enabled === false)) return false;

  const codex = onPath("codex");
  if (!codex) {
    if (before?.enabled) out(`The Handoff plugin in Codex stays at its old version, because the codex command is not on PATH.\n\nTo update it, run:\n  codex plugin add ${PLUGIN_KEY}`);
    else out(`Did not add the Handoff plugin to Codex, because the codex command is not on PATH.\n\nTo add it, run:\n  codex plugin marketplace add ${typed(folder)}\n  codex plugin add ${PLUGIN_KEY}`);
    return true;
  }
  if (registered === null) {
    const added = runProgram(codex, ["plugin", "marketplace", "add", folder]);
    if (!added.ok) {
      problem(`Codex did not add the Handoff marketplace in ${folder}.\nIt said: ${firstLine(added.output)}`);
      return true;
    }
  } else if (!sameFolder(registered, folder)) {
    // As when the person added the repository as the marketplace. The installers keep to it.
    out(`Codex gets the Handoff plugin from ${registered || "another marketplace"}, so ${folder} was not added.`);
    if (!asked) return true;
    version = "";
  }
  const installed = runProgram(codex, ["plugin", "add", PLUGIN_KEY]);
  if (!installed.ok || codexPlugin()?.enabled !== true) {
    if (registered === null) forgetMarketplace(codex);
    problem(`Codex did not install the Handoff plugin.\nIt said: ${firstLine(installed.output)}`);
    return true;
  }

  const hooks = dropSettingsHooks("codex");
  const skills = tidyCodexSkills();
  const numbered = version ? ` ${version}` : "";
  if (before?.enabled) {
    out(`The Handoff plugin in Codex is now version${numbered || " of this release"}.`);
  } else {
    out(`Added the Handoff plugin${numbered} to Codex.`);
    out("It gives Codex the Handoff skills, and two hooks that tell a session about new messages when it starts and at each prompt.");
  }
  if (hooks) out(`Removed the Handoff hooks from ${hooks}, because the plugin has the same hooks.`);
  if (skills) out(`Removed the Handoff skills from ${skills}, because the plugin has them.`);
  if (!before?.enabled || hooks) {
    out("\nCodex runs the plugin's hooks only after you review them.\nOpen Codex, run /hooks, and trust the two Handoff hooks.");
    out("New Codex sessions get the plugin.");
  }
  return true;
}

/**
 * Claude Code's part. Returns whether it printed anything. Claude Code runs a plugin's hooks as
 * soon as the plugin is on, with no review, and the plugin's waiter wakes an idle session.
 *
 * Where the installer finds Claude Code's claude command, it leaves the skills out of
 * ~/.claude/skills, because the plugin has them. So when the plugin cannot be on here after all,
 * this puts the skills there from the copies that the installer kept, as before the plugin.
 */
async function forClaude(asked: boolean, folder: string): Promise<boolean> {
  const problem = problemFor(asked);
  if (!existsSync(join(folder, ".claude-plugin", "marketplace.json"))) {
    if (!asked) return false;
    throw new Exit(EXIT.refused, noCopy(folder, "Claude Code"));
  }
  let version = versionOf(folder, "claude-code/.claude-plugin");
  const before = claudePlugin();
  const registered = claudeMarketplace();
  // A plugin that the person removed or turned off stays so, until they ask for it.
  if (!asked && ((before === null && registered !== null) || before?.enabled === false)) return false;

  /** Puts the skills where Claude Code reads them without the plugin, and says so. */
  const asFiles = () => {
    const skills = putSkills("claude");
    if (skills) out(`Put the Handoff skills in ${skills}, because Claude Code does not have them from the plugin.`);
  };
  const claude = onPath("claude");
  if (!claude) {
    if (before?.enabled) {
      out(`The Handoff plugin in Claude Code stays at its old version, because the claude command is not on PATH.\n\nTo update it, run:\n  claude plugin update ${PLUGIN_KEY}`);
    } else {
      out(`Did not add the Handoff plugin to Claude Code, because the claude command is not on PATH.\n\nTo add it, run:\n  claude plugin marketplace add ${typed(folder)}\n  claude plugin install ${PLUGIN_KEY}`);
      asFiles();
    }
    return true;
  }
  if (!runsShHooks()) {
    // Without Git Bash, Claude Code on Windows runs hooks with PowerShell, which cannot run the plugin's.
    out("Did not add the Handoff plugin to Claude Code, because Claude Code runs the plugin's hooks with Git Bash, which this computer does not have.\nTo add it, install Git for Windows, then run:\n  handoff plugin install --only claude");
    if (!before?.enabled) asFiles();
    return true;
  }
  if (registered === null) {
    const added = runProgram(claude, ["plugin", "marketplace", "add", folder]);
    if (!added.ok) {
      asFiles();
      problem(`Claude Code did not add the Handoff marketplace in ${folder}.\nIt said: ${firstLine(added.output)}`);
      return true;
    }
  } else if (!sameFolder(registered, folder)) {
    // As when the person added the repository as the marketplace. The installers keep to it.
    out(`Claude Code gets the Handoff plugin from ${registered || "another marketplace"}, so ${folder} was not added.`);
    if (!asked) return true;
    version = "";
  }
  // install adds a plugin, and turns on one that is off. update brings one that is on to the
  // version that its marketplace has, which for this copy is the release's.
  const step = before?.enabled ? ["plugin", "update", PLUGIN_KEY] : ["plugin", "install", PLUGIN_KEY];
  const done = runProgram(claude, step);
  if (!done.ok || claudePlugin()?.enabled !== true) {
    if (registered === null) forgetMarketplace(claude);
    if (!before?.enabled) asFiles();
    problem(`Claude Code did not ${before?.enabled ? "update" : "install"} the Handoff plugin.\nIt said: ${firstLine(done.output)}`);
    return true;
  }

  const hooks = dropSettingsHooks("claude");
  const skills = tidyClaudeSkills();
  const numbered = version ? ` ${version}` : "";
  if (before?.enabled) {
    out(`The Handoff plugin in Claude Code is now version${numbered || " of this release"}.`);
  } else {
    out(`Added the Handoff plugin${numbered} to Claude Code.`);
    out("It gives Claude Code the Handoff skills, and hooks that tell a session about new messages when it starts and at each prompt, and wake an idle session when one arrives.");
  }
  if (hooks) out(`Removed the Handoff hooks from ${hooks}, because the plugin has the same hooks.`);
  if (skills) out(`Removed the Handoff skills from ${skills}, because the plugin has them.`);
  if (!before?.enabled) out("\nNew Claude Code sessions get the plugin.\nIn a session that is open now, run /reload-plugins.\nIts skills are /handoff:handoff, /handoff:create-channel-here and /handoff:connect-to-channel.");
  return true;
}

/**
 * Takes out the marketplace that this run added, after the plugin did not install from it. A
 * marketplace without the plugin is what a plugin that the person removed leaves, and update leaves
 * that as it is. So without this, no later update would try again. Both programs' commands have
 * plugin marketplace remove.
 */
function forgetMarketplace(program: string): void {
  runProgram(program, ["plugin", "marketplace", "remove", MARKETPLACE]);
}

/** Takes the Handoff hooks out of the program's settings. A file that is not valid JSON stays as it is, as notices on says too. */
function dropSettingsHooks(program: Taker): string | null {
  try {
    return dropHooksOf(program);
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    return null;
  }
}
