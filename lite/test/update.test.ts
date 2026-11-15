// `handoff update`: the client asks its relay for the latest release and runs the relay's
// installer for it. The relays here hold a release that is newer than any client, and their
// installer only notes which release it was asked to install.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { isNewer } from "../client/src/update.ts";
import { memoryStore } from "../relay/src/downloads.ts";
import { folderStore } from "../relay/src/node.ts";
import { newPrivateKey, publicKeyOf, signRelease } from "../sign-release.ts";
import { relayAndMachines } from "./harness.ts";

const release = () => memoryStore({ latest: "v9.9.9\n" });
const installScript = '#!/bin/sh\nprintf \'%s\' "$HANDOFF_VERSION" > "$HANDOFF_HOME/installed-release"\necho "installed $HANDOFF_VERSION"\n';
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

// A relay that holds one signed release, and clients that were given the key that signed it.
// The release's installer notes what it was told. The relay's own installer must not run.
const releaseKey = newPrivateKey();
const releaseInstaller = [
  "#!/bin/sh",
  'mkdir -p "$HANDOFF_HOME"',
  'printf \'%s\' "$HANDOFF_VERSION" > "$HANDOFF_HOME/installed-release"',
  'cp "$HANDOFF_CHECKSUMS" "$HANDOFF_HOME/checksums-given"',
  'printf \'%s\' "$HANDOFF_DOWNLOADS" > "$HANDOFF_HOME/downloads-given"',
  "",
].join("\n");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const checksums = `${sha256("the client")}  handoff-linux-x64\n${sha256(releaseInstaller)}  install.sh\n`;
const signedRelease = (changes: Record<string, string> = {}) =>
  relayAndMachines(
    { installScript: '#!/bin/sh\necho "the relay\'s own installer ran" > "$HANDOFF_HOME/relay-installer-ran"\n' },
    memoryStore({
      latest: "v9.9.9\n",
      "v9.9.9/checksums.txt": checksums,
      "v9.9.9/checksums.txt.sig": `${signRelease("v9.9.9", Buffer.from(checksums), releaseKey)}\n`,
      "v9.9.9/install.sh": releaseInstaller,
      ...changes,
    }),
  );
const withKey = { HANDOFF_RELEASE_PUBLIC_KEY: publicKeyOf(releaseKey) };
const signed = signedRelease();
const otherInstaller = signedRelease({ "v9.9.9/install.sh": `${releaseInstaller}echo extra\n` });
const otherChecksums = signedRelease({ "v9.9.9/checksums.txt": checksums.replace(sha256(releaseInstaller), sha256(`${releaseInstaller}echo extra\n`)), "v9.9.9/install.sh": `${releaseInstaller}echo extra\n` });
const otherKey = signedRelease({ "v9.9.9/checksums.txt.sig": `${signRelease("v9.9.9", Buffer.from(checksums), newPrivateKey())}\n` });
const olderRelease = signedRelease({ "v9.9.9/checksums.txt.sig": `${signRelease("v9.9.8", Buffer.from(checksums), releaseKey)}\n` });

test("a client with the release key runs the installer of a release that the key signed, with the checksums it checked", async () => {
  const pia = signed.machine("pia");
  assert.match(await pia.ok(["update"], undefined, withKey), /^Updated Handoff from \S+ to 9\.9\.9\.\n$/);
  assert.equal(readFileSync(join(pia.home, "installed-release"), "utf8"), "v9.9.9");
  assert.equal(readFileSync(join(pia.home, "checksums-given"), "utf8"), checksums, "the installer checks the files against the checksums that were verified");
  assert.equal(readFileSync(join(pia.home, "downloads-given"), "utf8"), `${signed.relay.url}/download`);
  assert.equal(existsSync(join(pia.home, "relay-installer-ran")), false, "the installer that the relay serves is not the release's");
});

test("a client with the release key runs nothing from a release that the key did not sign", async () => {
  for (const [relay, why] of [
    [otherInstaller, /the installer of release v9\.9\.9 at \S+ does not match the release's signed checksums\. Nothing was installed\./],
    [otherChecksums, /are not signed with Handoff's release key/],
    [otherKey, /are not signed with Handoff's release key/],
    [olderRelease, /are not signed with Handoff's release key/],
    // A release from before releases were signed has no signature.
    [signedRelease({ "v9.9.9/checksums.txt.sig": undefined as unknown as string }), /did not give the signature of the release's checksums/],
  ] as const) {
    const rio = relay.machine("rio");
    const refused = await rio.run(["update"], undefined, withKey);
    assert.match(refused.stderr, why);
    assert.notEqual(refused.code, 0);
    assert.equal(existsSync(join(rio.home, "installed-release")), false, "nothing ran");
    assert.equal(existsSync(join(rio.home, "relay-installer-ran")), false, "nothing ran");
  }
});

// The whole way, with the installer as it is released: a signed release in a folder, with a
// stand-in for the client that says its version.
const os = process.platform === "darwin" ? "darwin" : "linux";
const arch = process.arch === "arm64" ? "arm64" : "x64";
const files = mkdtempSync(join(tmpdir(), "handoff-update-release-"));
after(() => rmSync(files, { recursive: true, force: true }));
const realInstaller = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
const standIn = "#!/bin/sh\necho 9.9.9\n";
const realChecksums = `${sha256(standIn)}  handoff-${os}-${arch}\n${sha256("# The skill\n")}  SKILL.md\n${sha256(realInstaller)}  install.sh\n`;
mkdirSync(join(files, "v9.9.9"));
for (const [name, content] of Object.entries({
  latest: "v9.9.9\n",
  [`v9.9.9/handoff-${os}-${arch}`]: standIn,
  "v9.9.9/SKILL.md": "# The skill\n",
  "v9.9.9/install.sh": realInstaller,
  "v9.9.9/checksums.txt": realChecksums,
  "v9.9.9/checksums.txt.sig": `${signRelease("v9.9.9", Buffer.from(realChecksums), releaseKey)}\n`,
})) {
  writeFileSync(join(files, name), content);
}
const real = relayAndMachines({ installScript: realInstaller }, folderStore(files));

test("a client with the release key installs a signed release with the released installer", async () => {
  const sol = real.machine("sol");
  assert.match(await sol.ok(["update"], undefined, withKey), /^Updated Handoff from \S+ to 9\.9\.9\.\n$/);
  assert.equal(readFileSync(join(sol.home, "bin", "handoff"), "utf8"), standIn);
});
