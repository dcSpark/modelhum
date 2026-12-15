// The flavor of Modelhum that a relay is for: a row of flavors.json at the root of the repository.
// The relay serves that flavor's newest release and installers.

import table from "../../flavors.json" with { type: "json" };

export type FlavorName = keyof typeof table;

/** The flavor that MODELHUM_FLAVOR names, and production when it is not set. A name that flavors.json does not have stops the relay. */
export function parseFlavor(name: string | undefined): FlavorName {
  const flavor = name ?? "production";
  if (!Object.hasOwn(table, flavor)) throw new Error(`MODELHUM_FLAVOR is ${flavor}, and Modelhum has only the flavors ${Object.keys(table).join(" and ")}.`);
  return flavor as FlavorName;
}

export const appName = (flavor: FlavorName = "production"): string => table[flavor].app;

/** The key in the downloads that holds the tag of the flavor's newest release. */
export const latestKey = (flavor: FlavorName = "production"): string => table[flavor].latest;

/** The flavor's client: its command, and its folder in a person's home, which the relay's pages name in their steps. */
export const clientOf = (flavor: FlavorName = "production"): { command: string; home: string } => ({ command: table[flavor].command, home: table[flavor].home });
