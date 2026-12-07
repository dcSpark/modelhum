// The names that Tauri gives the app of each flavor: production's in app/src-tauri/tauri.conf.json,
// and another flavor's in tauri.<flavor>.conf.json, which build-app.sh merges over it. They must be
// the names that the client and the installer look for (client/src/flavor.ts).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FLAVOR_NAMES, flavorNamed } from "../client/src/flavor.ts";

const TAURI = join(import.meta.dirname, "..", "app", "src-tauri");
const config = (file: string): Record<string, unknown> => JSON.parse(readFileSync(join(TAURI, file), "utf8"));

for (const name of FLAVOR_NAMES) {
  test(`the app of ${name} has the names that the client looks for`, () => {
    const flavor = flavorNamed(name);
    const built = name === "production" ? config("tauri.conf.json") : { ...config("tauri.conf.json"), ...config(`tauri.${name}.conf.json`) };
    assert.deepEqual(
      { productName: built.productName, mainBinaryName: built.mainBinaryName, identifier: built.identifier },
      { productName: flavor.app, mainBinaryName: flavor.appFile, identifier: flavor.identifier },
    );
  });
}

test("another flavor's config changes only the app's names", () => {
  for (const name of FLAVOR_NAMES.filter((name) => name !== "production")) {
    assert.deepEqual(Object.keys(config(`tauri.${name}.conf.json`)).sort(), ["$schema", "identifier", "mainBinaryName", "productName"], name);
  }
});
