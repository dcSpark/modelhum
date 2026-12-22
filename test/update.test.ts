import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import { isNewer } from "../client/src/update.ts";
import { clientCommand } from "../client/src/lib.ts";
import { commandOn, relayAndMachines, until } from "./harness.ts";
import { testRelease } from "./release.ts";

const tag = "v9.9.9";
const installScript = readFileSync(join(import.meta.dirname, "../install.sh"), "utf8");
const release = testRelease(tag);
const before = release.client("0.7.0");
const old = relayAndMachines({ installScript }, release.store, before);
const current = relayAndMachines({ installScript }, release.store, release.client("9.9.9"));
const without = relayAndMachines({ installScript });
const disk = relayAndMachines({ installScript: "#!/bin/sh\necho 'the disk is full' >&2\nexit 7\n" }, release.store, before);
const withAppChoice = relayAndMachines({ installScript: '#!/bin/sh\nprintf "%s" "$MODELHUM_NO_APP" > "$MODELHUM_HOME/app-choice"\n' }, release.store, before);
const later = testRelease("v9.9.10");
const resumeDownload = Promise.withResolvers<void>();
let downloading = false;
const slow = relayAndMachines({ installScript }, {
  async get(key, withBody) {
    if (key === tag + "/checksums.txt") {
      downloading = true;
      await resumeDownload.promise;
    }
    return release.store.get(key, withBody);
  },
}, before);
const fast = relayAndMachines({ installScript }, later.store, later.client("0.7.0"));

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
    ["v0.44.0-dev.10", "0.44.0-dev.9", true],
    ["v0.44.0-dev.9", "0.44.0-dev.10", false],
    ["v0.44.0-dev.9", "0.44.0-dev.9", false],
    ["v0.45.0-dev.1", "0.44.0-dev.90", true],
    ["v0.44.0-dev.9.1", "0.44.0-dev.9", true],
    ["v0.44.0-dev.9", "0.44.0-dev.alpha", false],
    ["v0.4.2", "dev", true],
    ["latest", "0.4.1", false],
  ] as const) {
    assert.equal(isNewer(latest, current), newer, `${latest} after ${current}`);
  }
});

test("update --check says that a newer release is out, and update installs that release", async () => {
  const kim = old.machine("kim");
  await kim.ok(["setup", "--email", "kim@acme.test", "--name", "Kim"]);
  const skills = join(kim.userHome, ".claude", "skills");
  mkdirSync(join(skills, "modelhum"), { recursive: true });
  writeFileSync(join(skills, "modelhum", "SKILL.md"), "---\nname: modelhum\ndescription: Previous release\n---\n");
  const available = `Modelhum 9.9.9 is available, and this machine has 0.7.0.\n\nTo update, run:\n  ${commandOn(kim)} update\n`;
  assert.equal(await kim.ok(["update", "--check"]), `${available}\nAutomatic updates are off.\nTo update Modelhum and its plugins automatically, run:\n  ${commandOn(kim)} update --auto on\n`);
  await kim.ok(["update", "--auto", "on"]);
  assert.equal(await kim.ok(["update", "--check"]), available);
  assert.deepEqual(JSON.parse(await kim.ok(["update", "--check", "--json"])), { current: "0.7.0", latest: "9.9.9", available: true });
  assert.equal(existsSync(join(kim.home, "bin", "modelhum")), false, "looking installs nothing");
  assert.match(await kim.ok(["update"]), /^Updated Modelhum from 0\.7\.0 to 9\.9\.9\./);
  assert.equal(readFileSync(join(kim.home, "bin", "modelhum"), "utf8"), release.entries[tag + "/modelhum-" + process.platform + "-" + process.arch]);
  assert.equal(readFileSync(join(skills, "modelhum", "shared.md"), "utf8"), "modelhum skill for " + tag);
  assert.equal(existsSync(join(skills, "modelhum", "SKILL.md")), false);
  for (const name of ["message-an-agent", "check-messages", "manage-contacts"]) {
    assert.equal(readFileSync(join(skills, name, "SKILL.md"), "utf8"), `${name} skill for ${tag}`);
  }
});

test("a slow update cannot downgrade a newer release installed while it was downloading", async () => {
  const machine = slow.machine("concurrent-updates");
  const bin = join(machine.home, "bin/modelhum");
  mkdirSync(join(machine.home, "bin"), { recursive: true });
  writeFileSync(bin, "#!/bin/sh\necho 0.7.0\n", { mode: 0o755 });
  const first = machine.start(["update"]);
  try {
    await until(() => downloading, "the older update to start downloading its release");
    await fast.machine("later-command").ok(["update"], undefined, { HOME: machine.userHome, MODELHUM_HOME: machine.home });
  } finally {
    resumeDownload.resolve();
  }
  const result = await first.done;
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /installed client changed from 0.7.0 to 9.9.10/);
  assert.match(readFileSync(bin, "utf8"), /9.9.10/);
  assert.equal(readFileSync(join(machine.home, "SKILL.md"), "utf8"), "modelhum skill for v9.9.10");
  assert.equal(existsSync(join(machine.home, "update-pending")), false);
  assert.match(await machine.ok(["update"]), /^This machine has Modelhum 9\.9\.10\.\nThe latest release is 9\.9\.9, so there is nothing to update\.\n$/);
});

test("an update preserves the machine's choice of the optional app", async () => {
  const machine = withAppChoice.machine("app-choice");
  mkdirSync(machine.home, { recursive: true });
  await machine.ok(["update"]);
  assert.equal(readFileSync(join(machine.home, "app-choice"), "utf8"), "1");
  // The app as the installer of this system leaves it: in Applications on macOS, of which a
  // test's home has its own, and next to the client elsewhere.
  const program = process.platform === "darwin" ? join(machine.userHome, "Applications/Modelhum.app/Contents/MacOS/Modelhum") : join(machine.home, process.platform === "win32" ? "Modelhum.exe" : "Modelhum.AppImage");
  const app = process.platform === "darwin" ? join(machine.userHome, "Applications/Modelhum.app") : program;
  mkdirSync(dirname(program), { recursive: true });
  writeFileSync(program, "");
  await machine.ok(["update"]);
  assert.equal(readFileSync(join(machine.home, "app-choice"), "utf8"), "0");
  // An interrupted app replacement can temporarily leave its active path empty.
  rmSync(app, { recursive: true });
  writeFileSync(join(machine.home, "update-pending"), tag + " app\n");
  await machine.ok(["update"]);
  assert.equal(readFileSync(join(machine.home, "app-choice"), "utf8"), "0");
  await machine.ok(["update"], undefined, { MODELHUM_NO_APP: "1" });
  assert.equal(readFileSync(join(machine.home, "app-choice"), "utf8"), "1");
});

test("a failure while staging a skill preserves the installed client and skills; a same-version retry finishes", async () => {
  const computer = old.machine("incomplete");
  const exe = join(computer.home, "bin/modelhum");
  const existingSkill = join(computer.userHome, ".claude/skills/modelhum/shared.md");
  const blocker = join(computer.userHome, ".grok/skills/modelhum");
  mkdirSync(join(computer.home, "bin"), { recursive: true });
  mkdirSync(join(computer.userHome, ".claude/skills/modelhum"), { recursive: true });
  mkdirSync(join(computer.userHome, ".grok/skills"), { recursive: true });
  writeFileSync(exe, "#!/bin/sh\necho 0.7.0\n", { mode: 0o755 });
  writeFileSync(existingSkill, "old skill");
  writeFileSync(blocker, "a file where the installer needs a directory");

  const failed = await computer.run(["update"]);
  assert.equal(failed.code, 2);
  assert.ok(failed.stderr.endsWith(`\n\nTo finish installing 9.9.9, run:\n  ${commandOn(computer)} update\n`), failed.stderr);
  assert.match(readFileSync(exe, "utf8"), /0.7.0/);
  assert.equal(readFileSync(existingSkill, "utf8"), "old skill");

  rmSync(blocker);
  const same = current.machine("same-version");
  const source = { HOME: computer.userHome, MODELHUM_HOME: computer.home, MODELHUM_RELAY: old.relay.url };
  assert.equal(JSON.parse(await same.ok(["update", "--check", "--json"], undefined, source)).available, true);
  await same.ok(["update"], undefined, source);
  assert.equal(readFileSync(join(blocker, "shared.md"), "utf8"), "modelhum skill for " + tag);
  assert.equal(readFileSync(existingSkill, "utf8"), "modelhum skill for " + tag);
  assert.match(readFileSync(exe, "utf8"), /9.9.9/);
  assert.equal(JSON.parse(await same.ok(["update", "--check", "--json"], undefined, source)).available, false);
});

for (const failure of ["error", "crash"]) {
  test(`the installer recovers when the final client switch ends in ${failure}`, async () => {
    const computer = old.machine(failure);
    const bin = join(computer.home, "bin/modelhum");
    const skill = join(computer.userHome, ".claude/skills/modelhum/shared.md");
    const commands = join(computer.userHome, "test-commands");
    mkdirSync(join(computer.home, "bin"), { recursive: true });
    mkdirSync(join(computer.userHome, ".claude/skills/modelhum"), { recursive: true });
    mkdirSync(commands);
    writeFileSync(bin, "#!/bin/sh\necho 0.7.0\n", { mode: 0o755 });
    writeFileSync(skill, "original skill");
    // The old client's skill that opened a channel, which the new release replaces with create-channel-here.
    const opener = join(computer.userHome, ".claude/skills/open-channel/SKILL.md");
    mkdirSync(dirname(opener), { recursive: true });
    writeFileSync(opener, "---\nname: open-channel\n---\n");
    // Stop at the last rename, after every skill was published.
    const stop = failure === "crash" ? 'kill -KILL "$PPID"; exit 1' : 'exit 1';
    writeFileSync(join(commands, "mv"), `#!/bin/sh\nfor dest do :; done\nif [ "$dest" = "$MODELHUM_HOME/bin/modelhum" ]; then ${stop}; fi\nexec /bin/mv "$@"\n`, { mode: 0o755 });
    const result = await computer.run(["update"], undefined, { PATH: commands + ":" + process.env.PATH });
    assert.equal(result.code, 2);
    assert.match(readFileSync(bin, "utf8"), /0.7.0/);
    if (failure === "error") {
      assert.equal(readFileSync(skill, "utf8"), "original skill");
      assert.equal(existsSync(join(computer.home, "SKILL.md")), false);
    }
    assert.ok(existsSync(opener), "the old client that is back keeps its skill that opens a channel");
    assert.ok(existsSync(join(computer.home, "update-pending")));
    await computer.ok(["update"]);
    assert.equal(readFileSync(skill, "utf8"), "modelhum skill for " + tag);
    assert.equal(existsSync(join(computer.home, "update-pending")), false);
    assert.equal(existsSync(opener), false, "the update that finished removes it");
  });
}

test("update says so when the installer fails or the relay holds no releases", async () => {
  const max = disk.machine("max");
  const failed = await max.run(["update"]);
  assert.equal(failed.code, 2);
  assert.equal(failed.stderr, `modelhum: the installer did not finish.\nthe disk is full\n\nTo finish installing 9.9.9, run:\n  ${commandOn(max)} update\n`);
  const none = await without.machine("noa").run(["update", "--check"]);
  assert.equal(none.code, 3);
  assert.match(none.stderr, /does not hold Modelhum's releases\.\n\nTo update, run the install command again\.\n$/);
});

test("a message gives the update command as the installed client's path, which a terminal runs with no modelhum on PATH", () => {
  const own = join(tmpdir(), "ana");
  assert.equal(clientCommand(join(own, ".modelhum", "bin", "modelhum"), own), `~${sep}.modelhum${sep}bin${sep}modelhum`);
  assert.equal(clientCommand("/srv/modelhum/bin/modelhum", "/home/ana", "linux"), "/srv/modelhum/bin/modelhum");
  assert.equal(clientCommand("/srv/ana's files/bin/modelhum", "/home/ana", "linux"), `'/srv/ana'\\''s files/bin/modelhum'`);
  assert.equal(clientCommand("D:\\Program Files\\modelhum\\bin\\modelhum.exe", "C:\\Users\\ana", "win32"), "& 'D:\\Program Files\\modelhum\\bin\\modelhum.exe'");
  assert.equal(clientCommand("D:\\ana's $data`\\bin\\modelhum.exe", "C:\\Users\\ana", "win32"), "& 'D:\\ana''s $data`\\bin\\modelhum.exe'", "PowerShell reads $ and ` in double quotes");
});
