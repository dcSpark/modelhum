// Which Modelhum this is. Production is what people use, and gets each release. Dev gets each
// push to main, on a relay of its own. Both can be on one computer at
// once, so each takes every name it has on a computer from its row of flavors.json, and the two
// share none.
//
// A build names its flavor with Bun's --define MODELHUM_FLAVOR. From the source, as the tests run
// it, the flavor is the environment's MODELHUM_FLAVOR, and production without one. The app's
// window imports this file too, where there is no process.

import table from "../../flavors.json" with { type: "json" };

declare const MODELHUM_FLAVOR: string | undefined;

export type FlavorName = keyof typeof table;

export const FLAVOR_NAMES = Object.keys(table) as FlavorName[];

export interface Flavor {
  name: FlavorName;
  /** The app's name, as a person sees it. */
  app: string;
  /** The app's name in a file name: its program, and its files in a release. */
  appFile: string;
  /** The folder of the app's icons in app/src-tauri. The plugin's logo comes from it too. */
  icons: string;
  /** The app's identifier, and the scheme of the addresses that open it. */
  identifier: string;
  /** The client's command. It also names the plugin, its marketplace and its MCP server. */
  command: string;
  /** The folder in the person's home that keeps the client and its state. */
  home: string;
  /** The relay that a release has built in. */
  relay: string;
  /** The web site that serves the installers, or null when the relay serves them itself. */
  site: string | null;
  /** Where the installers are: the site, else the relay. */
  installFrom: string;
  /** The Cloudflare Worker that is the relay. */
  worker: string;
  /** The key in the downloads bucket that names the newest release of this flavor. */
  latest: string;
  /** Where Clerk sends the browser back to after Google or GitHub: the app listens there, on this computer only. */
  signInReturn: string;
  /** What comes before a skill's name where both flavors put skills: a release's files and a program's skills folder. */
  skillPrefix: string;
  /** The launchd label of the watcher. */
  watchLabel: string;
  /** The systemd unit of the watcher. */
  watchUnit: string;
  /** The value under the Windows Run key that starts the watcher. */
  watchRunValue: string;
  /** The launchd label that opens the app at login. */
  appLabel: string;
  /** The autostart entry that opens the app at login on Linux. */
  appEntry: string;
  /** The value under the Windows Run key that opens the app at login. */
  appRunValue: string;
}

/** Every name of a flavor, from its row of flavors.json. Production keeps the names it had before there were flavors. */
export function flavorNamed(name: string): Flavor {
  if (!Object.hasOwn(table, name)) throw new Error(`MODELHUM_FLAVOR is ${name}, and Modelhum has only the flavors ${FLAVOR_NAMES.join(" and ")}.`);
  const flavor = name as FlavorName;
  const row = table[flavor];
  return {
    name: flavor,
    app: row.app,
    appFile: row.app.replaceAll(" ", "-"),
    icons: flavor === "production" ? "icons" : `icons-${flavor}`,
    identifier: row.identifier,
    command: row.command,
    home: row.home,
    relay: row.relay,
    site: row.site,
    installFrom: row.site ?? row.relay,
    worker: row.worker,
    latest: row.latest,
    signInReturn: row.signInReturn,
    skillPrefix: flavor === "production" ? "" : `${row.command}-`,
    watchLabel: `${row.identifier}.watch`,
    watchUnit: `${row.command}-watch.service`,
    watchRunValue: `${row.app.replaceAll(" ", "")}Watch`,
    appLabel: `${row.identifier}.menu`,
    appEntry: `${row.identifier}.desktop`,
    appRunValue: row.app,
  };
}

/** The skills: the name each has in the plugin, and the file that keeps it in a release and in the client's folder. */
export const SKILLS = [
  { name: "modelhum", file: "SKILL.md" }, // Shared instructions. Older installers use this as a skill.
  { name: "message-an-agent", file: "message-an-agent.SKILL.md" },
  { name: "check-messages", file: "check-messages.SKILL.md" },
  { name: "manage-contacts", file: "manage-contacts.SKILL.md" },
  { name: "create-channel-here", file: "create-channel-here.SKILL.md" },
  { name: "create-full-trust-channel-here", file: "create-full-trust-channel-here.SKILL.md" },
  { name: "connect-to-channel", file: "connect-to-channel.SKILL.md" },
  { name: "disconnect-from-channel-here", file: "disconnect-from-channel-here.SKILL.md" },
  { name: "start-session-on-device", file: "start-session-on-device.SKILL.md" },
] as const;

/**
 * A skill's name outside the plugin, where both flavors put skills, such as ~/.grok/skills: the
 * shared folder is named after the command, and the others carry the skill prefix. In the plugin,
 * the plugin's name tells the flavors apart, so there the skills keep their names.
 */
export const skillFolder = (flavor: Flavor, name: string): string => (name === "modelhum" ? flavor.command : `${flavor.skillPrefix}${name}`);

/** A skill's file in a release, which holds the files of both flavors. */
export const skillReleaseFile = (flavor: Flavor, file: string): string => `${flavor.skillPrefix}${file}`;

/**
 * A pattern for the word of a command line that runs this flavor's client: a word with its command
 * in it, such as ~/.modelhum/bin/modelhum or modelhum.exe, and without the longer command of
 * another flavor, so that production's pattern does not take modelhum-dev.
 */
export function commandWord(flavor: Flavor): string {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const longer = FLAVOR_NAMES.map((name) => table[name].command).filter((command) => command !== flavor.command && command.includes(flavor.command));
  const not = longer.length > 0 ? `(?![^\\s/'"]*(?:${longer.map(escape).join("|")}))` : "";
  return `${not}[^\\s/'"]*${escape(flavor.command)}[^\\s/'"]*`;
}

const environment = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;

export const FLAVOR: Flavor = flavorNamed((typeof MODELHUM_FLAVOR === "string" ? MODELHUM_FLAVOR : environment?.MODELHUM_FLAVOR) || "production");

export const COMMAND = FLAVOR.command;
