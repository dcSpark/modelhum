import { FLAVOR, flavorNamed } from "../../client/src/flavor.ts";
import { isReleaseTag } from "../../relay/src/downloads.ts";
import { label, renamed } from "../names.ts";
import type { Package } from "../package.ts";
import { sharedInstructions } from "../skills.ts";
import manifest from "./.claude-plugin/plugin.json" with { type: "json" };

export const root = import.meta.url;
export const guide = "references/claude.md";
// Claude Code prefers the plugin on the computer when the names match.
// https://code.claude.com/docs/en/plugins/loading#name-conflicts
export const name = renamed(manifest.name);
export const archive = FLAVOR.command + "-claude";
export const version = manifest.version;

export function build({ common, versioned, add, source, icon, resources }: Package) {
  if (versioned && !isReleaseTag("v" + common.version)) throw new Error("Give the Modelhum release version without v.");
  const host = new URL(FLAVOR.relay).hostname;
  const plugin = {
    ...manifest, ...common,
    author: { name: "Shinkai Foundation", url: "https://modelhum.com/" },
    license: "MIT OR Apache-2.0",
    description: "Exchange encrypted messages with your agents and contacts in Claude web chats, Cowork tasks and Claude Code.",
    documentationUrl: manifest.repository + "#install",
    supportUrl: "https://modelhum.com/contact/",
    termsOfServiceUrl: "https://modelhum.com/terms/",
    privacyPolicyUrl: "https://modelhum.com/privacy/",
    network: { hosts: [host] },
  };
  add(".claude-plugin/plugin.json", renamed(JSON.stringify(plugin, null, 2)) + "\n");
  const hooks = JSON.parse(source("hooks/claude.json"));
  hooks.hooks.Interrupt = [{ hooks: [{
    type: "command",
    command: '[ "${CLAUDE_CODE_REMOTE:-}" != true ] || sh "${CLAUDE_PLUGIN_ROOT}/hooks/claude.sh" interrupt',
    timeout: 5,
  }] }];
  add("hooks/claude.json", renamed(JSON.stringify(hooks, null, 2)) + "\n");
  add("hooks/local.sh", renamed(source("hooks/claude.sh")), 0o755);
  add("hooks/claude.sh", renamed(source("scripts/plugin-hook.sh")), 0o755);
  add("assets/logo.png", icon("128x128@2x"));
  for (const file of ["LICENSE-MIT", "LICENSE-APACHE"]) add(file, new URL("../../" + file, root));
  const production = flavorNamed("production");
  add("README.md", label(source("README.md"))
    .replaceAll(new URL(production.relay).hostname, host)
    .replaceAll(production.command + "-claude.zip", archive + ".zip"));
  resources["references/shared.md"] = sharedInstructions();
  resources["scripts/install.sh"] = source("../../install.sh");
  resources["scripts/modelhum.sh"] = resources["scripts/modelhum.sh"]!
    .replace("@flavor@", FLAVOR.name)
    .replace("@relay@", FLAVOR.relay)
    .replace("@archive@", archive + ".zip")
    .replace("@release@", versioned ? "v" + common.version : "latest");
}
