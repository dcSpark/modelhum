import { existsSync, rmSync } from "node:fs";
import { forCodex, reviewNote } from "../../plugins/chatgpt/desktop/install.ts";
import { forClaude } from "../../plugins/claude-code/install.ts";
import { claudeDir } from "../../plugins/claude-code/profile.ts";
import { pluginCopy, TAKERS, type Taker } from "../../plugins/install.ts";
import { codexHome } from "../../plugins/chatgpt/desktop/profile.ts";
import { findCommand } from "../../plugins/commands.ts";
import { LOCAL_PROGRAMS } from "../../relay/src/programs.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";
import { Exit, EXIT, flag, harness, only, out, PROGRAMS, type Args } from "./lib.ts";

const isHere = (program: Taker) => existsSync(program === "claude" ? claudeDir() : codexHome()) || harness() === program;

/**
 * Looks for the command of each program here, which puts the folders of the person's shell on
 * PATH when a command is in none of this process's. `modelhum update` does it before the
 * installer runs, because the installer looks for the claude command on the PATH that it gets.
 */
export async function findPrograms(): Promise<void> {
  for (const program of TAKERS) {
    if (isHere(program)) await findCommand(program);
  }
}

export async function plugin(args: Args): Promise<void> {
  only(args, ["only"]);
  const [action, ...extra] = args.positional;
  const named = flag(args, "only")?.toLowerCase();
  if (extra.length > 0 || (action !== "install" && action !== "update" && action !== "dismiss") || (named !== undefined && !(TAKERS as readonly string[]).includes(named))) {
    throw new Exit(EXIT.usage, `usage: ${COMMAND} plugin install|update|dismiss [--only claude|codex]`);
  }
  if (action === "dismiss") return rmSync(reviewNote(), { force: true });
  const asked = action === "install";
  // From an AI, install changes the program it runs in and no other. update is the installers'
  // step, so it does each program here, as the installers give each program its skills.
  const running = harness();
  if (asked && named === undefined && running !== null && !(TAKERS as readonly string[]).includes(running)) {
    const getsNothing = LOCAL_PROGRAMS.some(({ id, gets }) => id === running && gets === "nothing");
    const skills = getsNothing
      ? `${FLAVOR.app} has no skills for it.\nIt can still run ${COMMAND} commands.\n\nTo see the commands, run:\n  ${COMMAND} help`
      : `It has the ${FLAVOR.app} skills as files.`;
    return out(`${PROGRAMS[running] ?? running} takes no plugin, so nothing changed.\n\n${skills}`);
  }
  const one = (named ?? (asked && running !== null ? running : undefined)) as Taker | undefined;
  const programs = TAKERS.filter((program) => (one === undefined || program === one) && isHere(program));
  if (programs.length === 0) {
    if (asked) out(one ? `${PROGRAMS[one]} is not on this machine, so there is nothing to change.` : "Found neither Claude Code nor Codex on this machine, so there is nothing to change.");
    return;
  }
  for (const [at, program] of programs.entries()) {
    const said = await (program === "claude" ? forClaude : forCodex)(asked, pluginCopy());
    if (said && at < programs.length - 1) out("");
  }
}
