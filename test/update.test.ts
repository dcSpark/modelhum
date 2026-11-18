// `handoff update`: the client asks its relay for the latest release and runs the relay's
// installer for it. The relays here hold a release that is newer than any client, and their
// installer only notes which release it was asked to install, and whether to leave the app out.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isNewer } from "../client/src/update.ts";
import { memoryStore } from "../relay/src/downloads.ts";
import { relayAndMachines } from "./harness.ts";

const release = () => memoryStore({ latest: "v9.9.9\n" });
const installScript = '#!/bin/sh\nprintf \'%s\' "$HANDOFF_VERSION" > "$HANDOFF_HOME/installed-release"\nprintf \'%s\' "${HANDOFF_NO_APP:-}" > "$HANDOFF_HOME/no-app"\necho "installed $HANDOFF_VERSION"\n';
const { machine } = relayAndMachines({ installScript }, release());
const broken = relayAndMachines({ installScript: "#!/bin/sh\necho 'the disk is full' >&2\nexit 7\n" }, release());
const without = relayAndMachines({ installScript });

test("a release is newer by its numbers, and a finished one is newer than a build on the way to it", () => {
  for (const [latest, current, newer] of [
    ["v0.4.2", "0.4.1", true],
    ["v0.4.2", "0.4.2", false],
    ["v0.4.2", "0.4.3", false],
    ["v0.10.0", "0.9.9", true],
    ["v1.0.0", "0.99.99", true],
    ["v0.4.2", "0.4.2-dev", true],
    ["v0.4.1", "0.4.2-dev", false],
    ["v0.4.2-rc.1", "0.4.2", false],
    // A build from the source has no number.
    ["v0.4.2", "dev", true],
    ["latest", "0.4.1", false],
  ] as const) {
    assert.equal(isNewer(latest, current), newer, `${latest} after ${current}`);
  }
});

test("update --check says that a newer release is out, and update installs that release", async () => {
  const kim = machine("kim");
  await kim.ok(["setup", "--email", "kim@acme.test", "--name", "Kim"]);
  assert.match(await kim.ok(["update", "--check"]), /^Handoff 9\.9\.9 is out, and this machine has \S+\. Update with: handoff update\n$/);
  const found = JSON.parse(await kim.ok(["update", "--check", "--json"])) as { current: string; latest: string; available: boolean };
  assert.deepEqual([found.latest, found.available], ["9.9.9", true]);
  assert.equal(existsSync(join(kim.home, "installed-release")), false, "looking installs nothing");

  assert.match(await kim.ok(["update"]), /^Updated Handoff from \S+ to 9\.9\.9\.\n$/);
  assert.equal(readFileSync(join(kim.home, "installed-release"), "utf8"), "v9.9.9", "the installer was told which release");
});

test("update works on a machine that is not set up yet, and says so when the installer fails or the relay holds no releases", async () => {
  const lea = machine("lea");
  assert.match(await lea.ok(["update"]), /^Updated Handoff from \S+ to 9\.9\.9\./);

  const failed = await broken.machine("max").run(["update"]);
  assert.equal(failed.code, 2);
  assert.match(failed.stderr, /the installer did not finish, so this machine still has Handoff \S+\.\nthe disk is full/);

  const none = await without.machine("noa").run(["update", "--check"]);
  assert.equal(none.code, 3);
  assert.match(none.stderr, /does not hold Handoff's releases.* run the install command again/);
});

test("update leaves the Handoff app out on a machine that has none, and updates it where there is one", async () => {
  const cli = machine("cli");
  mkdirSync(cli.home, { recursive: true });
  await cli.ok(["update"], undefined, { HANDOFF_APP: join(cli.userHome, "no-such.app") });
  assert.equal(readFileSync(join(cli.home, "no-app"), "utf8"), "1");

  const mac = machine("mac");
  mkdirSync(mac.home, { recursive: true });
  const app = join(mac.userHome, "Handoff.app");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents", "MacOS", "Handoff"), "");
  await mac.ok(["update"], undefined, { HANDOFF_APP: app });
  assert.equal(readFileSync(join(mac.home, "no-app"), "utf8"), "");
});
