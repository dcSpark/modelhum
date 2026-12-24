import { existsSync, readdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { COMMAND, FLAVOR } from "../../client/src/flavor.ts";
import { home, out, writeAtomic } from "../../client/src/lib.ts";
import { syncedClaudePaths } from "./profile.ts";

const STEPS = "https://github.com/dcSpark/modelhum/blob/main/plugins/claude-code/README.md#claude-chats-and-cowork";
const told = () => join(home(), "claude-chats-told");
const started = () => join(home(), "claude-chats-started");

/** The folder that the Claude desktop app makes for its own files when it first opens. */
export function claudeDesktopHere(): boolean {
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

/** The systems on which the Claude desktop app takes extensions: https://claude.com/docs/connectors/building/mcpb */
export const takesExtensions = (): boolean => platform() === "darwin" || platform() === "win32";

/** The Claude desktop app says nothing about its extensions, so the server that the extension starts leaves this mark. */
export function rememberChatsStarted(): void {
  if (existsSync(home()) && !existsSync(started())) writeAtomic(started(), "");
}

/** Whether the chats of the Claude desktop app have this computer's client, or null where Modelhum does not offer it. */
export function claudeExtension(): "missing" | "added" | null {
  if (!takesExtensions() || !claudeDesktopHere() || accountHasPlugin()) return null;
  return existsSync(started()) ? "added" : "missing";
}

/**
 * The steps that add Modelhum to Claude chats, on a computer with the Claude desktop app, or null.
 * Without the extension, chats read plugins from the person's Claude account, and never from the
 * computer: https://claude.com/docs/plugins/platform-support
 */
export const claudeChatsSteps = (): string | null => (claudeDesktopHere() && !accountHasPlugin() && claudeExtension() !== "added" ? STEPS : null);

export function tellClaudeChatsOnce(): void {
  const steps = claudeChatsSteps();
  if (steps === null || existsSync(told())) return;
  out(
    claudeExtension() === "missing"
      ? `\nClaude chats do not have ${FLAVOR.app} yet.\nTo add it to the Claude app on this computer, run:\n  ${COMMAND} claude-chats add\n\nTo use Claude only on the web, follow these steps:\n  ${steps}`
      : `\nClaude chats do not get ${FLAVOR.app} from this computer.\nTo use it there, add the plugin to your Claude account:\n  ${steps}`,
  );
  writeAtomic(told(), "");
}
