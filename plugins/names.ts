import { FLAVOR, flavorNamed } from "../client/src/flavor.ts";

const production = flavorNamed("production");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const NAMES: [find: string, name: string][] = [
  [`${escape(production.installFrom)}(?=/install\\.)`, FLAVOR.installFrom],
  [`(?<="displayName": ")${escape(production.app)}(?=")`, FLAVOR.app],
  // Match ~/.modelhum but leave relay.modelhum.com intact.
  [`(?<![\\w.])${escape(production.home)}(?![\\w.-])`, FLAVOR.home],
  // The session's files in the temp folder, as in /tmp/modelhum-<channel-id>.log.
  [`(?<=/)${escape(production.command)}(?=-<)`, FLAVOR.command],
  // The plugin's skills, as in /modelhum:create-channel-here.
  [`(?<=/)${escape(production.command)}(?=:)`, FLAVOR.command],
  // Keep the repository URL, site and installer path plugins/modelhum unchanged.
  [`(?<=^|[\\s\`"'(]|bin[/\\\\])${escape(production.command)}(?![\\w@/-]|\\.(?!exe\\b)\\w)`, FLAVOR.command],
];
const pattern = new RegExp(NAMES.map(([find], at) => `(?<n${at}>${find})`).join("|"), "gm");

export const renamed = (text: string) =>
  text.replace(pattern, (...match) => {
    const groups = match.at(-1) as Record<string, string | undefined>;
    return NAMES[NAMES.findIndex((_, at) => groups[`n${at}`] !== undefined)]![1];
  });

export const label = (text: string) => text.replaceAll(production.app, FLAVOR.app);
export const named = (text: string) => label(renamed(text).replaceAll(production.installFrom, FLAVOR.installFrom));
