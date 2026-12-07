// The two flavors of Modelhum (client/src/flavor.ts): production keeps every name that it had
// before there were flavors, and experimental shares none of them.

import assert from "node:assert/strict";
import { test } from "node:test";
import { flavorNamed, SKILLS, skillFolder, skillReleaseFile } from "../client/src/flavor.ts";

test("production's names are the ones that installed clients, services and plugins already have", () => {
  assert.deepEqual(flavorNamed("production"), {
    name: "production",
    app: "Modelhum",
    appFile: "Modelhum",
    identifier: "io.dcspark.modelhum",
    command: "modelhum",
    home: ".modelhum",
    relay: "https://relay.modelhum.com",
    site: "https://modelhum.com",
    installFrom: "https://modelhum.com",
    worker: "modelhum-relay",
    latest: "latest",
    skillPrefix: "",
    watchLabel: "io.dcspark.modelhum.watch",
    watchUnit: "modelhum-watch.service",
    watchRunValue: "ModelhumWatch",
    appLabel: "io.dcspark.modelhum.menu",
    appEntry: "io.dcspark.modelhum.desktop",
    appRunValue: "Modelhum",
  });
  const production = flavorNamed("production");
  assert.deepEqual(
    SKILLS.map(({ name, file }) => [skillFolder(production, name), skillReleaseFile(production, file)]),
    [
      ["modelhum", "SKILL.md"],
      ["create-channel-here", "create-channel-here.SKILL.md"],
      ["connect-to-channel", "connect-to-channel.SKILL.md"],
      ["disconnect-from-channel-here", "disconnect-from-channel-here.SKILL.md"],
    ],
  );
});

test("experimental has a name of its own for everything that production names on a computer", () => {
  const experimental = flavorNamed("experimental");
  assert.equal(experimental.command, "modelhum-experimental");
  assert.equal(experimental.app, "Modelhum Experimental");
  assert.equal(experimental.watchLabel, "io.dcspark.modelhum.experimental.watch");
  assert.equal(experimental.watchUnit, "modelhum-experimental-watch.service");
  assert.equal(experimental.watchRunValue, "ModelhumExperimentalWatch");
  assert.equal(experimental.installFrom, "https://experimental.relay.modelhum.com");
  const production = flavorNamed("production");
  for (const key of Object.keys(production) as (keyof typeof production)[]) {
    assert.notEqual(experimental[key], production[key], `both flavors have the ${key} ${String(production[key])}`);
  }
  for (const { name, file } of SKILLS) {
    assert.notEqual(skillFolder(experimental, name), skillFolder(production, name));
    assert.notEqual(skillReleaseFile(experimental, file), skillReleaseFile(production, file));
  }
  assert.throws(() => flavorNamed("nightly"), /production and experimental/);
});
