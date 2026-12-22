import { FLAVOR } from "../../client/src/flavor.ts";
import { label, named } from "../names.ts";
import type { Package } from "../package.ts";
import manifest from "./plugin.json" with { type: "json" };

export const root = import.meta.url;
export const guide = "references/grok-bot.md";
export const name = FLAVOR.command + "-grok-bot";
export const archive = name;
export const version = manifest.version;

export function build({ common, add, source, icon }: Package) {
  add("plugin.json", label(JSON.stringify({ ...manifest, ...common }, null, 2)) + "\n");
  add("assets/icon.png", icon("icon"));
  add("README.md", named(source("README.md")));
}
