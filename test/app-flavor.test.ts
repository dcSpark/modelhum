// The names that Tauri gives the app of each flavor: production's in app/src-tauri/tauri.conf.json,
// and another flavor's in tauri.<flavor>.conf.json, which build-app.sh merges over it. They must be
// the names that the client and the installer look for (client/src/flavor.ts).

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FLAVOR_NAMES, flavorNamed } from "../client/src/flavor.ts";
import { namedRelays } from "../app/src/model.ts";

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
    const icons = (built.bundle as { icon: string[] }).icon;
    assert.ok(icons.every((icon) => icon.startsWith(`${flavor.icons}/`)), `${name}'s icons are in ${flavor.icons}: ${icons.join(", ")}`);
    for (const file of [...icons, `${flavor.icons}/tray.png`, `${flavor.icons}/64x64.png`]) assert.ok(existsSync(join(TAURI, file)), `${file} is there`);
  });
}

test("another flavor's config changes only the app's names and icons", () => {
  for (const name of FLAVOR_NAMES.filter((name) => name !== "production")) {
    const own = config(`tauri.${name}.conf.json`);
    assert.deepEqual(Object.keys(own).sort(), ["$schema", "bundle", "identifier", "mainBinaryName", "productName"], name);
    assert.deepEqual(Object.keys(own.bundle as object), ["icon"], name);
  }
});

test("the app's relay choices: production has its default relay and a self-hosted one, and Modelhum Dev adds production's relay as the default one", () => {
  const production = flavorNamed("production");
  const dev = flavorNamed("dev");
  assert.deepEqual(namedRelays(production, production.relay), [{ label: "Default relay", pill: "Default", address: production.relay }]);
  assert.deepEqual(namedRelays(dev, dev.relay), [
    { label: "Dev relay", pill: "Dev", address: dev.relay },
    { label: "Default relay", pill: "Default", address: production.relay },
  ]);
  assert.deepEqual(namedRelays(dev, production.relay), [{ label: "Dev relay", pill: "Dev", address: production.relay }], "a build with production's relay built in names it once");
});
