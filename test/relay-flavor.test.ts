// A relay is for one flavor of Modelhum (relay/src/flavor.ts). It serves that flavor's newest
// release at /download/latest, and installers that install that flavor. A production relay serves
// what it served before there were flavors.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { FLAVOR_NAMES, flavorNamed, skillFolder } from "../client/src/flavor.ts";
import type { RelayOptions } from "../relay/src/core.ts";
import { INSTALLER_FLAVOR_LINE, INSTALLER_RELAY_LINE, WINDOWS_INSTALLER_FLAVOR_LINE, WINDOWS_INSTALLER_RELAY_LINE } from "../relay/src/directory.ts";
import { memoryStore } from "../relay/src/downloads.ts";
import { latestKey, parseFlavor } from "../relay/src/flavor.ts";
import { folderStore, localRelay, serve, sqliteSql } from "../relay/src/node.ts";
import { clerk } from "./fake-clerk.ts";

const INSTALLER = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
const WINDOWS_INSTALLER = readFileSync(new URL("../install.ps1", import.meta.url), "utf8");

test("MODELHUM_FLAVOR names a flavor of flavors.json, and each flavor has its own latest key", () => {
  assert.equal(parseFlavor(undefined), "production");
  for (const name of FLAVOR_NAMES) {
    assert.equal(parseFlavor(name), name);
    assert.equal(latestKey(name), flavorNamed(name).latest);
  }
  assert.equal(latestKey(), "latest");
  assert.equal(latestKey("experimental"), "experimental/latest");
  assert.throws(() => parseFlavor("nightly"), /MODELHUM_FLAVOR is nightly, and Modelhum has only the flavors production and experimental\./);
});

test("each installer has the flavor line that a relay rewrites, once", () => {
  assert.equal(INSTALLER.split(INSTALLER_FLAVOR_LINE).length, 2);
  assert.equal(WINDOWS_INSTALLER.split(WINDOWS_INSTALLER_FLAVOR_LINE).length, 2);
});

async function served(options: Partial<RelayOptions>) {
  const relay = localRelay({ sql: sqliteSql(":memory:"), installScript: INSTALLER, windowsInstallScript: WINDOWS_INSTALLER, ...options });
  const get = async (path: string) => (await relay.handle(new Request(`https://relay.test${path}`))).text();
  return { sh: await get("/install.sh"), ps1: await get("/install.ps1") };
}

const withRelay = (sh: string, base: string) => sh.replace(INSTALLER_RELAY_LINE, `RELAY="\${MODELHUM_RELAY:-${base}}"`);
const withWindowsRelay = (ps1: string, base: string) => ps1.replace(WINDOWS_INSTALLER_RELAY_LINE, WINDOWS_INSTALLER_RELAY_LINE.replace('else { "" }', `else { "${base}" }`));

test("a production relay serves the repository's installers, with only its address written in", async () => {
  for (const flavor of [undefined, "production" as const]) {
    const { sh, ps1 } = await served({ flavor, publicUrl: "https://relay.example.com" });
    assert.equal(sh, withRelay(INSTALLER, "https://relay.example.com"));
    assert.equal(ps1, withWindowsRelay(WINDOWS_INSTALLER, "https://relay.example.com"));
  }
});

test("an experimental relay serves installers whose flavor is experimental, also where it writes in no address", async () => {
  const shLine = 'FLAVOR="${MODELHUM_FLAVOR:-experimental}"';
  const ps1Line = '$Flavor = if ($env:MODELHUM_FLAVOR) { $env:MODELHUM_FLAVOR } else { "experimental" }';
  const { sh, ps1 } = await served({ flavor: "experimental", publicUrl: "https://experimental.relay.example.com" });
  assert.equal(sh, withRelay(INSTALLER, "https://experimental.relay.example.com").replace(INSTALLER_FLAVOR_LINE, shLine));
  assert.equal(ps1, withWindowsRelay(WINDOWS_INSTALLER, "https://experimental.relay.example.com").replace(WINDOWS_INSTALLER_FLAVOR_LINE, ps1Line));
  assert.ok(sh.includes(`\n${shLine}\n`));
  assert.ok(ps1.includes(`\n  ${ps1Line}\n`));

  // An address that could run something in a script is not written in. The flavor still is.
  const unsafe = await served({ flavor: "experimental", publicUrl: "https://relay.example.com/$(id)" });
  assert.equal(unsafe.sh, INSTALLER.replace(INSTALLER_FLAVOR_LINE, shLine));
  assert.equal(unsafe.ps1, WINDOWS_INSTALLER.replace(WINDOWS_INSTALLER_FLAVOR_LINE, ps1Line));
});

test("an experimental relay's pages give the steps with its own client, and never production's", async () => {
  for (const options of [{}, { clerk, downloads: true }] as Partial<RelayOptions>[]) {
    const relay = localRelay({ sql: sqliteSql(":memory:"), installScript: INSTALLER, windowsInstallScript: WINDOWS_INSTALLER, flavor: "experimental", publicUrl: "https://experimental.relay.example.com", ...options });
    const get = async (path: string, accept: string) => (await relay.handle(new Request(`https://relay.test${path}`, { headers: { accept } }))).text();
    const pages = [await get("/", "text/plain"), await get("/", "text/html"), await get("/v1/config", "application/json")];
    if (options.clerk) pages.push(await get("/link", "text/html"));
    for (const page of pages) {
      assert.doesNotMatch(page, /\/\.modelhum\/|\.modelhum\\|[^-]modelhum (setup|agents|contacts)|bin\/modelhum |modelhum\.exe/);
      assert.match(page, /modelhum-experimental setup/);
    }
    assert.match(pages[0]!, /^ {5}~\/\.modelhum-experimental\/bin\/modelhum-experimental contacts add <colleague's email>$/m);
  }
});

const os = process.platform === "darwin" ? "darwin" : "linux";
const arch = process.arch === "arm64" ? "arm64" : "x64";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const root = mkdtempSync(join(tmpdir(), "modelhum-relay-flavor-"));

// One tag holds the files of both flavors. Production's newest release is an older tag, which a
// promotion has not moved yet.
function publish(tag: string) {
  const lines: string[] = [];
  for (const name of FLAVOR_NAMES) {
    const flavor = flavorNamed(name);
    const client = `#!/bin/sh\necho ${tag.slice(1)}-${name}\n`;
    const skill = `---\nname: ${skillFolder(flavor, "modelhum")}\n---\n# The skill of ${tag} for ${name}\n`;
    mkdirSync(join(root, "files", tag), { recursive: true });
    writeFileSync(join(root, "files", tag, `${flavor.command}-${os}-${arch}`), client);
    writeFileSync(join(root, "files", tag, `${flavor.skillPrefix}SKILL.md`), skill);
    lines.push(`${sha256(client)}  ${flavor.command}-${os}-${arch}\n`, `${sha256(skill)}  ${flavor.skillPrefix}SKILL.md\n`);
  }
  writeFileSync(join(root, "files", tag, "checksums.txt"), lines.join(""));
}

const relays = FLAVOR_NAMES.map((flavor) => {
  const sql = sqliteSql(join(root, `${flavor}.db`));
  return { flavor, sql, url: "", ...serve({ sql, flavor, installScript: INSTALLER, windowsInstallScript: WINDOWS_INSTALLER }, folderStore(join(root, "files"))) };
});
const relayOf = (flavor: string) => relays.find((relay) => relay.flavor === flavor)!;

before(async () => {
  publish("v9.9.8");
  publish("v9.9.9");
  writeFileSync(join(root, "files", "latest"), "v9.9.8\n");
  mkdirSync(join(root, "files", "experimental"), { recursive: true });
  writeFileSync(join(root, "files", "experimental", "latest"), "v9.9.9\n");
  for (const relay of relays) {
    await new Promise<void>((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
    relay.url = `http://127.0.0.1:${(relay.server.address() as AddressInfo).port}`;
  }
});

after(async () => {
  for (const relay of relays) {
    relay.server.closeAllConnections();
    await new Promise((resolve) => relay.server.close(resolve));
    relay.sql.close();
  }
  rmSync(root, { recursive: true, force: true });
});

test("each relay serves its own flavor's newest release at /download/latest, and the files of that tag", async () => {
  for (const [flavor, tag] of [["production", "v9.9.8"], ["experimental", "v9.9.9"]] as const) {
    const { url } = relayOf(flavor);
    assert.equal(await (await fetch(`${url}/download/latest`)).text(), `${tag}\n`, flavor);
    const sums = await fetch(`${url}/download/latest/checksums.txt`);
    assert.equal(sums.headers.get("x-modelhum-release"), tag, flavor);
    const client = `${flavorNamed(flavor).command}-${os}-${arch}`;
    assert.equal(await (await fetch(`${url}/download/latest/${client}`)).text(), `#!/bin/sh\necho ${tag.slice(1)}-${flavor}\n`, flavor);
    assert.equal((await fetch(`${url}/download/v9.9.9/${client}`)).status, 200, "a named release is the same on both");
  }
});

test("an experimental relay does not fall back to production's latest", async () => {
  const relay = serve({ sql: sqliteSql(":memory:"), flavor: "experimental" }, memoryStore({ latest: "v9.9.8\n", "v9.9.8/checksums.txt": "sums\n" }));
  await new Promise<void>((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(relay.server.address() as AddressInfo).port}`;
    assert.equal((await fetch(`${url}/download/latest`)).status, 404);
    assert.equal((await fetch(`${url}/download/latest/checksums.txt`)).status, 404);
  } finally {
    relay.server.closeAllConnections();
    await new Promise((resolve) => relay.server.close(resolve));
  }
});

function install(flavor: string, home: string): Promise<{ code: number; out: string }> {
  mkdirSync(join(root, home, ".claude"), { recursive: true });
  return new Promise((resolve) => {
    execFile(
      "sh",
      ["-c", `curl -fsSL ${relayOf(flavor).url}/install.sh | sh`],
      { env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: join(root, home), MODELHUM_REPO: "modelhum-test/none" }, timeout: 60_000 },
      (error, stdout, stderr) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

test("each relay's one line installs its own flavor's newest release, from the relay itself", async () => {
  for (const [flavor, tag] of [["production", "v9.9.8"], ["experimental", "v9.9.9"]] as const) {
    const names = flavorNamed(flavor);
    const home = `home-${flavor}`;
    const done = await install(flavor, home);
    assert.equal(done.code, 0, done.out);
    const client = join(root, home, names.home, "bin", names.command);
    assert.equal(readFileSync(client, "utf8"), `#!/bin/sh\necho ${tag.slice(1)}-${flavor}\n`);
    assert.match(readFileSync(join(root, home, ".claude", "skills", skillFolder(names, "modelhum"), "SKILL.md"), "utf8"), new RegExp(`The skill of ${tag} for ${flavor}`));
    assert.ok(done.out.includes(`\nTo set up this machine, run:\n  ${client} setup --email <your email> --relay ${relayOf(flavor).url}\n`), done.out);
    const other = flavorNamed(flavor === "production" ? "experimental" : "production");
    assert.equal(existsSync(join(root, home, other.home)), false, `the ${flavor} relay's installer made ${other.home}`);
  }
});
