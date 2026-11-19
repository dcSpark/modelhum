import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createPrivateKey, generateKeyPairSync, verify } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { isNewer } from "../client/src/update.ts";
import { memoryStore } from "../relay/src/downloads.ts";
import { relayAndMachines, until } from "./harness.ts";
import { testRelease } from "./publisher.ts";

const tag = "v9.9.9";
const ciSigner = process.env.HANDOFF_BIN && process.env.HANDOFF_TEST_PUBLISHER_FILE;
const release = testRelease(undefined, tag, ciSigner ? createPrivateKey({ key: readFileSync(ciSigner), type: "pkcs8", format: "der" }) : undefined);
const before = release.client("0.7.0");
const old = relayAndMachines({}, release.store, before);
const current = relayAndMachines({}, release.store, release.client("9.9.9"));
const without = relayAndMachines();
const unsigned = relayAndMachines({}, memoryStore({ latest: tag }), before);
const another = testRelease();
const untrusted = relayAndMachines({}, another.store, before);
const changed = { ...release.entries, [tag + "/install.sh"]: "#!/bin/sh\nexit 0\n" };
const replaced = relayAndMachines({}, memoryStore(changed), before);
const broken = testRelease("#!/bin/sh\necho 'the disk is full' >&2\nexit 7\n");
const disk = relayAndMachines({}, broken.store, broken.client("0.7.0"));
let checksumReads = 0;
const changingMirror = relayAndMachines({}, {
  async get(key, withBody) {
    if (key === tag + "/checksums.txt" && ++checksumReads > 1) return null;
    return release.store.get(key, withBody);
  },
}, before);
const bytesChanged = { ...release.entries, [tag + "/handoff-" + process.platform + "-" + process.arch]: "different client bytes" };
const assetChanged = relayAndMachines({}, memoryStore(bytesChanged), before);
const preferences = testRelease('#!/bin/sh\nprintf "%s" "$HANDOFF_NO_APP" > "$HANDOFF_HOME/app-choice"\n');
const withAppChoice = relayAndMachines({}, preferences.store, preferences.client("0.7.0"));
const scratch = mkdtempSync(join(tmpdir(), "handoff-release-tools-"));
const compiled = ciSigner ? process.env.HANDOFF_BIN! : join(scratch, "handoff");
const built = relayAndMachines({}, release.store, [compiled, []]);
const raceKey = generateKeyPairSync("ed25519").privateKey;
const earlier = testRelease(undefined, tag, raceKey);
const later = testRelease(undefined, "v9.9.10", raceKey);
const resumeDownload = Promise.withResolvers<void>();
let waitingForInstaller = false;
const slow = relayAndMachines({}, {
  async get(key, withBody) {
    if (key === tag + "/install.sh") {
      waitingForInstaller = true;
      await resumeDownload.promise;
    }
    return earlier.store.get(key, withBody);
  },
}, earlier.client("0.7.0"));
const fast = relayAndMachines({}, later.store, later.client("0.7.0"));
after(() => rmSync(scratch, { recursive: true, force: true }));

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

test("update installs a publisher-signed release from a release-only relay", async () => {
  const kim = old.machine("kim");
  await kim.ok(["setup", "--email", "kim@acme.test", "--name", "Kim"]);
  mkdirSync(join(kim.userHome, ".claude"));
  assert.deepEqual(JSON.parse(await kim.ok(["update", "--check", "--json"])), { current: "0.7.0", latest: "9.9.9", available: true });
  assert.equal(existsSync(join(kim.home, "bin", "handoff")), false);
  assert.match(await kim.ok(["update"]), /^Updated Handoff from 0.7.0 to 9.9.9/);
  assert.equal(readFileSync(join(kim.home, "bin", "handoff"), "utf8"), release.entries[tag + "/handoff-" + process.platform + "-" + process.arch]);
  assert.equal(readFileSync(join(kim.userHome, ".claude/skills/handoff/SKILL.md"), "utf8"), "Handoff skill for " + tag);
});

test("an unsigned release, another publisher, and an installer with a different digest are refused when installing, not when checking", async () => {
  for (const [source, complaint] of [[unsigned, /checksums/], [untrusted, /signature/], [replaced, /installer.*checksum/]] as const) {
    const computer = source.machine("refused");
    assert.equal(JSON.parse(await computer.ok(["update", "--check", "--json"])).available, true);
    const result = await computer.run(["update"], undefined, { HANDOFF_RELEASE_PUBLIC_KEY: another.publisher });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, complaint);
    assert.equal(existsSync(join(computer.home, "bin")), false);
  }
});

test("a signature for a different tag cannot authorize the same files under a new version", async () => {
  const name = "v9.9.10";
  release.entries.latest = name;
  for (const file of ["checksums.txt", "checksums.sig", "install.sh"]) release.entries[name + "/" + file] = release.entries[tag + "/" + file]!;
  try {
    const result = await old.machine("different-tag").run(["update"]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /signature/);
  } finally {
    release.entries.latest = tag;
  }
});

test("the signed installer checks downloaded asset bytes against the authenticated checksums", async () => {
  const machine = assetChanged.machine("changed-client");
  const result = await machine.run(["update"]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /does not match the release's checksum/);
  assert.equal(existsSync(join(machine.home, "bin/handoff")), false);
});

test("a slow signed update cannot downgrade a newer release installed while it was downloading", async () => {
  const machine = slow.machine("concurrent-updates");
  const bin = join(machine.home, "bin/handoff");
  mkdirSync(join(machine.home, "bin"), { recursive: true });
  writeFileSync(bin, "#!/bin/sh\necho 0.7.0\n", { mode: 0o755 });
  const first = machine.start(["update"]);
  try {
    await until(() => waitingForInstaller, "older update to start its installer download");
    await fast.machine("later-command").ok(["update"], undefined, { HOME: machine.userHome, HANDOFF_HOME: machine.home });
  } finally {
    resumeDownload.resolve();
  }
  const result = await first.done;
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /installed client changed from 0.7.0 to 9.9.10/);
  assert.match(readFileSync(bin, "utf8"), /9.9.10/);
  assert.equal(readFileSync(join(machine.home, "SKILL.md"), "utf8"), "Handoff skill for v9.9.10");
  assert.equal(existsSync(join(machine.home, "update-pending")), false);
  assert.match(await machine.ok(["update"]), /This machine has Handoff 9.9.10.*nothing to update/);
});

test("the installer uses the exact checksums the client verified even if the mirror no longer serves them", async () => {
  const machine = changingMirror.machine("one-manifest");
  await machine.ok(["update"]);
  assert.equal(checksumReads, 1);
  assert.equal(readFileSync(join(machine.home, "SKILL.md"), "utf8"), "Handoff skill for " + tag);
});

test("an update preserves the machine's choice of the optional app", async () => {
  const machine = withAppChoice.machine("app-choice");
  mkdirSync(machine.home, { recursive: true });
  const other = join(machine.userHome, ".handoff/Handoff.app/Contents/MacOS");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "Handoff"), "the default installation's app");
  await machine.ok(["update"]);
  assert.equal(readFileSync(join(machine.home, "app-choice"), "utf8"), "1");
  const app = join(machine.home, "Handoff.app");
  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents/MacOS/Handoff"), "");
  await machine.ok(["update"]);
  assert.equal(readFileSync(join(machine.home, "app-choice"), "utf8"), "0");
  // An interrupted app replacement can temporarily leave its active path empty.
  rmSync(app, { recursive: true });
  writeFileSync(join(machine.home, "update-pending"), tag + " app\n");
  await machine.ok(["update"]);
  assert.equal(readFileSync(join(machine.home, "app-choice"), "utf8"), "0");
  await machine.ok(["update"], undefined, { HANDOFF_NO_APP: "1" });
  assert.equal(readFileSync(join(machine.home, "app-choice"), "utf8"), "1");
  assert.equal(readFileSync(join(other, "Handoff"), "utf8"), "the default installation's app");
});

test("an app install stays intact when the signed release lacks its Mac archive", { skip: process.platform !== "darwin" }, async () => {
  const machine = old.machine("missing-app-archive");
  const app = join(machine.home, "Handoff.app/Contents/MacOS");
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "Handoff"), "previous app");
  const result = await machine.run(["update"]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /no app for this Mac/);
  assert.equal(readFileSync(join(app, "Handoff"), "utf8"), "previous app");
  assert.equal(existsSync(join(machine.home, "bin/handoff")), false);
});

test("the release signer requires the key that was configured for the client", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const signer = join(import.meta.dirname, "../.github/scripts/sign-release.mjs");
  const checksums = release.entries[tag + "/checksums.txt"] as string;
  writeFileSync(join(scratch, "checksums.txt"), checksums);
  const env = { PATH: process.env.PATH, HOME: scratch, HANDOFF_HOME: join(scratch, "state"), HANDOFF_RELEASE_SIGNING_KEY: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64") };
  const bad = spawnSync(process.execPath, [signer, tag, scratch], { env: { ...env, HANDOFF_RELEASE_PUBLIC_KEY: another.publisher }, encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /does not match/);
  assert.equal(existsSync(join(scratch, "checksums.sig")), false);
  execFileSync(process.execPath, [signer, tag, scratch], { env: { ...env, HANDOFF_RELEASE_PUBLIC_KEY: key } });
  assert.equal(verify(null, Buffer.from(`Handoff release ${tag}\n${checksums}`), publicKey, readFileSync(join(scratch, "checksums.sig"))), true);
});

test("a compiled client uses the publisher key fixed at build time", { skip: !ciSigner && spawnSync("bun", ["--version"]).status !== 0 && "needs Bun to build the client" }, async () => {
  const machine = built.machine("compiled");
  if (!ciSigner) {
    const script = join(import.meta.dirname, "../build-client.sh");
    execFileSync("sh", [script, "", compiled], { env: machine.env({ HANDOFF_RELEASE_PUBLIC_KEY: release.publisher, HANDOFF_VERSION: "0.7.0" }) });
  }
  await machine.ok(["update"], undefined, { HANDOFF_RELEASE_PUBLIC_KEY: another.publisher });
  assert.equal(readFileSync(join(machine.home, "SKILL.md"), "utf8"), "Handoff skill for " + tag);
  const result = await built.machine("compiled-wrong-publisher").run(["update"], undefined, { HANDOFF_RELAY: untrusted.relay.url, HANDOFF_RELEASE_PUBLIC_KEY: another.publisher });
  assert.equal(result.code, 3);
  assert.match(result.stderr, /signature/);
});

test("a failure while staging a skill preserves the installed client and skills; a same-version retry finishes", async () => {
  const computer = old.machine("incomplete");
  const exe = join(computer.home, "bin/handoff");
  const existingSkill = join(computer.userHome, ".claude/skills/handoff/SKILL.md");
  const blocker = join(computer.userHome, ".agents/skills/handoff");
  mkdirSync(join(computer.home, "bin"), { recursive: true });
  mkdirSync(join(computer.userHome, ".claude/skills/handoff"), { recursive: true });
  mkdirSync(join(computer.userHome, ".agents/skills"), { recursive: true });
  writeFileSync(exe, "#!/bin/sh\necho 0.7.0\n", { mode: 0o755 });
  writeFileSync(existingSkill, "old skill");
  writeFileSync(blocker, "a file where the installer needs a directory");

  const failed = await computer.run(["update"]);
  assert.equal(failed.code, 2);
  assert.match(failed.stderr, /run handoff update again/i);
  assert.match(readFileSync(exe, "utf8"), /0.7.0/);
  assert.equal(readFileSync(existingSkill, "utf8"), "old skill");

  rmSync(blocker);
  const same = current.machine("same-version");
  const source = { HOME: computer.userHome, HANDOFF_HOME: computer.home, HANDOFF_RELAY: old.relay.url };
  assert.equal(JSON.parse(await same.ok(["update", "--check", "--json"], undefined, source)).available, true);
  await same.ok(["update"], undefined, source);
  assert.equal(readFileSync(join(blocker, "SKILL.md"), "utf8"), "Handoff skill for " + tag);
  assert.equal(readFileSync(existingSkill, "utf8"), "Handoff skill for " + tag);
  assert.match(readFileSync(exe, "utf8"), /9.9.9/);
  assert.equal(JSON.parse(await same.ok(["update", "--check", "--json"], undefined, source)).available, false);
});

for (const failure of ["error", "crash"]) {
  test(`the installer recovers when the final client switch ends in ${failure}`, async () => {
    const computer = old.machine(failure);
    const bin = join(computer.home, "bin/handoff");
    const skill = join(computer.userHome, ".claude/skills/handoff/SKILL.md");
    const commands = join(computer.userHome, "test-commands");
    mkdirSync(join(computer.home, "bin"), { recursive: true });
    mkdirSync(join(computer.userHome, ".claude/skills/handoff"), { recursive: true });
    mkdirSync(commands);
    writeFileSync(bin, "#!/bin/sh\necho 0.7.0\n", { mode: 0o755 });
    writeFileSync(skill, "original skill");
    // Stop at the last rename, after every skill was published.
    const stop = failure === "crash" ? 'kill -KILL "$PPID"; exit 1' : 'exit 1';
    writeFileSync(join(commands, "mv"), `#!/bin/sh\nfor dest do :; done\nif [ "$dest" = "$HANDOFF_HOME/bin/handoff" ]; then ${stop}; fi\nexec /bin/mv "$@"\n`, { mode: 0o755 });
    const result = await computer.run(["update"], undefined, { PATH: commands + ":" + process.env.PATH });
    assert.equal(result.code, 2);
    assert.match(readFileSync(bin, "utf8"), /0.7.0/);
    if (failure === "error") {
      assert.equal(readFileSync(skill, "utf8"), "original skill");
      assert.equal(existsSync(join(computer.home, "SKILL.md")), false);
    }
    assert.ok(existsSync(join(computer.home, "update-pending")));
    await computer.ok(["update"]);
    assert.equal(readFileSync(skill, "utf8"), "Handoff skill for " + tag);
    assert.equal(existsSync(join(computer.home, "update-pending")), false);
  });
}

test("update explains installer failure and missing release hosting", async () => {
  const failed = await disk.machine("max").run(["update"]);
  assert.equal(failed.code, 2);
  assert.match(failed.stderr, /the disk is full/);
  const none = await without.machine("noa").run(["update", "--check"]);
  assert.equal(none.code, 3);
  assert.match(none.stderr, /does not hold Handoff's releases/);
});
