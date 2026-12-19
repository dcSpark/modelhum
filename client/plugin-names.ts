// Gives the plugin and the skills the names of the flavor that MODELHUM_FLAVOR names
// (client/src/flavor.ts). build-plugin.sh runs it:
//
//   node client/plugin-names.ts <folder>            the plugin that build-plugin.sh put in <folder>, in place
//   node client/plugin-names.ts --skills <folder>   the skills, into <folder> under their release names
//
// Each name of production becomes the flavor's, so production's files keep their text.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FLAVOR, flavorNamed, SKILLS, skillFolder, skillReleaseFile } from "./src/flavor.ts";

const production = flavorNamed("production");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where production's names are in the text of the plugin and the skills, and the flavor's name for each. */
const NAMES: [find: string, name: string][] = [
  [`${escape(production.installFrom)}(?=/install\\.)`, FLAVOR.installFrom],
  [`(?<="displayName": ")${escape(production.app)}(?=")`, FLAVOR.app],
  // The client's folder, as in ~/.modelhum/config.json and $HOME/.modelhum}, and not relay.modelhum.com.
  [`(?<![\\w.])${escape(production.home)}(?![\\w.-])`, FLAVOR.home],
  // The session's files in the temp folder, as in /tmp/modelhum-<channel-id>.log.
  [`(?<=/)${escape(production.command)}(?=-<)`, FLAVOR.command],
  // The plugin's skills, as in /modelhum:create-channel-here.
  [`(?<=/)${escape(production.command)}(?=:)`, FLAVOR.command],
  // The command as a word, which also names the plugin, the marketplace and the MCP server, and the
  // client's program in bin/. Not github.com/dcSpark/modelhum, modelhum.com or plugins/modelhum.
  [`(?<=^|[\\s\`"'(]|bin[/\\\\])${escape(production.command)}(?![\\w@/-]|\\.(?!exe\\b)\\w)`, FLAVOR.command],
];
const pattern = new RegExp(NAMES.map(([find], at) => `(?<n${at}>${find})`).join("|"), "gm");

export const renamed = (text: string) =>
  text.replace(pattern, (...match) => {
    const groups = match.at(-1) as Record<string, string | undefined>;
    return NAMES[NAMES.findIndex((_, at) => groups[`n${at}`] !== undefined)]![1];
  });

const intro = FLAVOR.name === production.name ? "" : `${FLAVOR.app}, the test version of ${production.app}. `;

/** A skill of the flavor. In the plugin it keeps its name, and the plugin's name tells the flavors apart. */
export function skill(text: string, name?: string): string {
  const head = /^---\nname: ([^\n]+)\ndescription: /.exec(text);
  if (!head) throw new Error("a skill starts with its name and its description");
  return `---\nname: ${name ?? head[1]}\ndescription: ${intro}${renamed(text.slice(head[0].length))}`;
}

function plugin(folder: string): void {
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith(".png")) continue;
    const file = join(entry.parentPath, entry.name);
    const text = readFileSync(file, "utf8");
    const changed = /[/\\]skills[/\\][^/\\]+[/\\](?:SKILL|shared)\.md$/.test(file) ? skill(text) : renamed(text);
    if (changed !== text) writeFileSync(file, changed);
  }
}

/** Outside the plugin, both flavors put their skills in one folder, so a skill there is named after its folder. */
function skills(folder: string): void {
  for (const { name, file } of SKILLS) {
    const text = readFileSync(join(import.meta.dirname, "..", "skill", file), "utf8");
    writeFileSync(join(folder, skillReleaseFile(FLAVOR, file)), skill(text, skillFolder(FLAVOR, name)).replaceAll("../modelhum/shared.md", `../${FLAVOR.command}/shared.md`));
  }
}

if (import.meta.main) {
  const [first, second, ...extra] = process.argv.slice(2);
  if (first === "--skills" && second !== undefined && extra.length === 0) skills(second);
  else if (first !== undefined && !first.startsWith("-") && second === undefined) plugin(first);
  else {
    process.stderr.write("usage: node client/plugin-names.ts <folder> | --skills <folder>\n");
    process.exit(1);
  }
}
