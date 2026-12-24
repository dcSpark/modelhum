import { existsSync, readdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { FLAVOR } from "../../client/src/flavor.ts";
import { home, out, writeAtomic } from "../../client/src/lib.ts";
import { syncedClaudePaths } from "./profile.ts";

const STEPS = "https://github.com/dcSpark/modelhum/blob/main/plugins/claude-code/README.md#claude-chats-and-cowork";
const told = () => join(home(), "claude-chats-told");

/** The folder that the Claude desktop app makes for its own files when it first opens. */
function claudeDesktopHere(): boolean {
  if (platform() === "darwin") return existsSync(join(homedir(), "Library", "Application Support", "Claude"));
  if (platform() !== "win32") return existsSync(join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "Claude"));
  const appData = join(homedir(), "AppData");
  if (existsSync(join(appData, "Roaming", "Claude"))) return true;
  // Windows keeps the files of an app from an MSIX package in a folder of that package.
  try {
    return readdirSync(join(appData, "Local", "Packages")).some((name) => name.startsWith("Claude_"));
  } catch {
    return false;
  }
}

function accountHasPlugin(): boolean {
  return Object.values(syncedClaudePaths(home()).paths).some((folder) => typeof folder === "string" && existsSync(folder));
}

/**
 * The steps that add Modelhum to Claude chats, on a computer with the Claude desktop app, or null.
 * Chats read plugins from the person's Claude account, and never from the computer:
 * https://claude.com/docs/plugins/platform-support
 */
export const claudeChatsSteps = (): string | null => (claudeDesktopHere() && !accountHasPlugin() ? STEPS : null);

export function tellClaudeChatsOnce(): void {
  const steps = claudeChatsSteps();
  if (steps === null || existsSync(told())) return;
  out(`\nClaude chats do not get ${FLAVOR.app} from this computer.\nTo use it there, add the plugin to your Claude account:\n  ${steps}`);
  writeAtomic(told(), "");
}
