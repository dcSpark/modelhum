// Prints the names of a flavor (client/src/flavor.ts) as sh assignments, for the build scripts and
// the workflows:
//
//   eval "$(node client/names.ts experimental)"
//
// sets FLAVOR_COMMAND=modelhum-experimental, FLAVOR_APP_FILE=Modelhum-Experimental, and the others.

import { flavorNamed, type Flavor } from "./src/flavor.ts";

const [name = "production", ...extra] = process.argv.slice(2);
if (extra.length > 0) {
  process.stderr.write("usage: node client/names.ts [<flavor>]\n");
  process.exit(1);
}
let flavor: Flavor;
try {
  flavor = flavorNamed(name);
} catch (problem) {
  process.stderr.write(`${(problem as Error).message}\n`);
  process.exit(1);
}
const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
const snake = (key: string) => key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase();
for (const [key, value] of Object.entries(flavor)) process.stdout.write(`FLAVOR_${snake(key)}=${quoted(value ?? "")}\n`);
