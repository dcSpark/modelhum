import { FLAVOR } from "../../../client/src/flavor.ts";
import { label } from "../../names.ts";
import type { Package } from "../../package.ts";
import manifest from "./plugin.json" with { type: "json" };
import listing from "./submission.json" with { type: "json" };

export const root = import.meta.url;
export const guide = "references/chatgpt.md";
export const name = FLAVOR.command + "-web";
export const archive = name;
export const version = manifest.version;

export function build({ common, submission, add, icon, source, resources }: Package) {
  const openai = { ...manifest.extensions["com.openai"], ...(submission && listing) };
  const plugin = { ...manifest, ...common, extensions: { "com.openai": openai } };
  add("plugin.json", label(JSON.stringify(plugin, null, 2)) + "\n");
  add(openai.interface.logo, icon("128x128@2x"));
  add(openai.interface.composerIcon, icon("64x64"));
  if (submission) {
    resources["scripts/work.sh"] = source("scripts/work.sh");
    add("mcp.json", new URL("mcp.json", root));
  }
}
