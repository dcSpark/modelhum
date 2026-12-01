import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { RelayOptions } from "../relay/src/core.ts";
import { INSTALLER_DOWNLOADS_LINE, INSTALLER_SIGN_IN_LINE, WINDOWS_INSTALLER_DOWNLOADS_LINE, WINDOWS_INSTALLER_RELAY_LINE, WINDOWS_INSTALLER_SIGN_IN_LINE } from "../relay/src/directory.ts";
import { memoryStore, serveDownload } from "../relay/src/downloads.ts";
import { folderStore, localRelay, serve, sqliteSql } from "../relay/src/node.ts";
import { clerk } from "./fake-clerk.ts";

const INSTALLER = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
const WINDOWS_INSTALLER = readFileSync(new URL("../install.ps1", import.meta.url), "utf8");

const store = memoryStore({
  latest: "v1.2.3\n",
  "v1.2.3/checksums.txt": "abc  modelhum-darwin-arm64\n",
  "v1.2.3/modelhum-darwin-arm64": new Uint8Array([1, 2, 3, 4]),
  "v1.2.3/Modelhum-darwin-arm64.zip": new Uint8Array([9]),
  "v1.2.2/checksums.txt": "older\n",
  "secret.txt": "not served",
  "v1.2.3/sub/deep.txt": "not served",
});
const ask = (path: string, method = "GET") => serveDownload(new Request(`https://relay.test${path}`, { method }), store);

test("downloads: the newest release and a named release are served, with what a download needs", async () => {
  const latest = (await ask("/download/latest"))!;
  assert.deepEqual([latest.status, await latest.text(), latest.headers.get("cache-control")], [200, "v1.2.3\n", "no-store"]);

  const sums = (await ask("/download/latest/checksums.txt"))!;
  assert.deepEqual(
    [sums.status, await sums.text(), sums.headers.get("content-type"), sums.headers.get("x-modelhum-release"), sums.headers.get("cache-control")],
    [200, "abc  modelhum-darwin-arm64\n", "text/plain; charset=utf-8", "v1.2.3", "no-store"],
  );

  const client = (await ask("/download/v1.2.3/modelhum-darwin-arm64"))!;
  assert.deepEqual([...new Uint8Array(await client.arrayBuffer())], [1, 2, 3, 4]);
  assert.deepEqual(
    ["content-type", "content-length", "content-disposition", "cache-control", "x-content-type-options"].map((name) => client.headers.get(name)),
    ["application/octet-stream", "4", 'attachment; filename="modelhum-darwin-arm64"', "public, max-age=3600", "nosniff"],
  );
  assert.equal((await ask("/download/v1.2.3/Modelhum-darwin-arm64.zip"))!.headers.get("content-type"), "application/zip");
  assert.equal(await (await ask("/download/v1.2.2/checksums.txt"))!.text(), "older\n");

  const head = (await ask("/download/v1.2.3/modelhum-darwin-arm64", "HEAD"))!;
  assert.deepEqual([head.status, head.headers.get("content-length"), await head.text()], [200, "4", ""]);
});

test("downloads: only a release's files are served, and only for reading", async () => {
  for (const path of [
    "/download",
    "/download/",
    "/download/v1.2.3",
    "/download/v1.2.3/",
    "/download/v1.2.3/missing",
    "/download/v9.9.9/checksums.txt",
    "/download/secret.txt",
    "/download/latest/../secret.txt",
    "/download/v1.2.3/sub/deep.txt",
    "/download/v1.2.3/..%2Fsecret.txt",
    "/download/main/checksums.txt",
    "/download/v1.2.3/.hidden",
  ]) {
    const answer = (await ask(path))!;
    assert.equal(answer.status, 404, path);
    assert.doesNotMatch(await answer.text(), /not served/, path);
  }
  assert.equal((await ask("/download/latest/checksums.txt", "POST"))!.status, 405);
  assert.equal((await ask("/download/latest/checksums.txt", "DELETE"))!.status, 405);

  assert.equal(await ask("/"), null);
  assert.equal(await ask("/downloads"), null);
  assert.equal(await ask("/v1/config"), null);

  const stores: Record<string, string>[] = [{}, { latest: "../secret.txt" }, { latest: "" }];
  for (const files of stores) {
    const empty = (path: string) => serveDownload(new Request(`https://relay.test${path}`), memoryStore(files));
    assert.deepEqual([(await empty("/download/latest"))!.status, (await empty("/download/latest/checksums.txt"))!.status], [404, 404]);
  }
});

test("downloads: a relay that has the release files points the installer it serves at itself", async () => {
  assert.equal(INSTALLER.split(INSTALLER_DOWNLOADS_LINE).length, 2, "the installer has the line that a relay rewrites, once");

  const served = async (options: Partial<RelayOptions>) => {
    const relay = localRelay({ sql: sqliteSql(":memory:"), installScript: INSTALLER, ...options });
    const get = (path: string) => relay.handle(new Request(`https://relay.test${path}`));
    return { script: await (await get("/install.sh")).text(), config: (await (await get("/v1/config")).json()) as { downloads: string | null } };
  };

  const withFiles = await served({ downloads: true, publicUrl: "https://relay.example.com/" });
  assert.ok(withFiles.script.includes('\nDOWNLOADS="${MODELHUM_DOWNLOADS:-https://relay.example.com/download}"\n'));
  assert.equal(withFiles.script.length, INSTALLER.length + "https://relay.example.com/download".length + "https://relay.example.com".length);
  assert.equal(withFiles.config.downloads, "https://relay.example.com/download");
  assert.equal((await served({ downloads: true })).config.downloads, "https://relay.test/download");

  const without = await served({ publicUrl: "https://relay.example.com" });
  assert.ok(without.script.includes('RELAY="${MODELHUM_RELAY:-https://relay.example.com}"'));
  assert.equal(without.config.downloads, null);

  assert.equal(INSTALLER.split(INSTALLER_SIGN_IN_LINE).length, 2, "the installer has the line for a sign-in relay, once");
  const signIn = await served({ clerk, publicUrl: "https://relay.example.com" });
  assert.ok(signIn.script.includes('\nSIGN_IN_RELAY="${MODELHUM_SIGN_IN_RELAY:-https://relay.example.com}"\n'));
  assert.ok(signIn.script.includes(`\n${INSTALLER_DOWNLOADS_LINE}\n`), "and it has no release files, so that line stays");
  const both = await served({ clerk, downloads: true, publicUrl: "https://relay.example.com" });
  assert.equal(both.script.length, INSTALLER.length + "https://relay.example.com/download".length + 2 * "https://relay.example.com".length);

  for (const publicUrl of ["https://relay.example.com/$(touch /tmp/x)", 'https://relay.example.com/";id;"', "https://relay.example.com/`id`", "https://relay.example.com/a b"]) {
    assert.equal((await served({ clerk, downloads: true, publicUrl })).script, INSTALLER, publicUrl);
  }
});

test("downloads: a relay with a web site names the site for the installers and the downloads, and itself for the client", async () => {
  const relay = localRelay({ sql: sqliteSql(":memory:"), installScript: INSTALLER, windowsInstallScript: WINDOWS_INSTALLER, clerk, downloads: true, publicUrl: "https://relay.example.com", siteUrl: "https://example.com/" });
  const get = (path: string) => relay.handle(new Request(`https://relay.test${path}`));
  const config = (await (await get("/v1/config")).json()) as { downloads: string; install: { command: string; windows: string; prompts: { prompt: string }[] } };
  assert.deepEqual([config.downloads, config.install.command, config.install.windows], ["https://example.com/download", "curl -fsSL https://example.com/install.sh | sh", "irm https://example.com/install.ps1 | iex"]);
  assert.ok(config.install.prompts.every((p) => p.prompt.includes("https://example.com/install.sh")));

  const script = await (await get("/install.sh")).text();
  assert.ok(script.includes('\nDOWNLOADS="${MODELHUM_DOWNLOADS:-https://example.com/download}"\n'));
  assert.ok(script.includes('\nRELAY="${MODELHUM_RELAY:-https://relay.example.com}"\n'));
  assert.ok(script.includes('\nSIGN_IN_RELAY="${MODELHUM_SIGN_IN_RELAY:-https://relay.example.com}"\n'));
  const windows = await (await get("/install.ps1")).text();
  assert.ok(windows.includes('else { "https://example.com/download" }'));
  assert.ok(windows.includes('$Relay = if ($env:MODELHUM_RELAY) { $env:MODELHUM_RELAY } else { "https://relay.example.com" }'));

  const text = await (await get("/")).text();
  assert.ok(text.includes("curl -fsSL https://example.com/install.sh | sh"));
  assert.ok(text.includes("setup --relay https://relay.example.com"));

  for (const siteUrl of ["https://example.com/$(touch /tmp/x)", 'https://example.com/";id;"']) {
    const unsafe = localRelay({ sql: sqliteSql(":memory:"), installScript: INSTALLER, downloads: true, publicUrl: "https://relay.example.com", siteUrl });
    assert.equal(await (await unsafe.handle(new Request("https://relay.test/install.sh"))).text(), INSTALLER, siteUrl);
  }
});

test("downloads: the installer for Windows gets the same addresses, and the relay says how to run it", async () => {
  assert.equal(WINDOWS_INSTALLER.split(WINDOWS_INSTALLER_DOWNLOADS_LINE).length, 2, "the installer for Windows has the line that a relay rewrites, once");
  assert.equal(WINDOWS_INSTALLER.split(WINDOWS_INSTALLER_RELAY_LINE).length, 2, "and the line for the relay's own address, once");
  assert.equal(WINDOWS_INSTALLER.split(WINDOWS_INSTALLER_SIGN_IN_LINE).length, 2, "and the line for a sign-in relay, once");

  const served = async (options: Partial<RelayOptions>) => {
    const relay = localRelay({ sql: sqliteSql(":memory:"), installScript: INSTALLER, windowsInstallScript: WINDOWS_INSTALLER, ...options });
    const get = (path: string) => relay.handle(new Request(`https://relay.test${path}`));
    const file = await get("/install.ps1");
    return { status: file.status, script: await file.text(), install: ((await (await get("/v1/config")).json()) as { install: { command: string; windows: string | null; prompts: { prompt: string }[] } }).install };
  };

  const both = await served({ clerk, downloads: true, publicUrl: "https://relay.example.com" });
  assert.ok(both.script.includes('\n  $Downloads = if ($env:MODELHUM_DOWNLOADS) { $env:MODELHUM_DOWNLOADS } else { "https://relay.example.com/download" }\n'));
  assert.ok(both.script.includes('\n  $Relay = if ($env:MODELHUM_RELAY) { $env:MODELHUM_RELAY } else { "https://relay.example.com" }\n'));
  assert.ok(both.script.includes('\n  $SignInRelay = if ($env:MODELHUM_SIGN_IN_RELAY) { $env:MODELHUM_SIGN_IN_RELAY } else { "https://relay.example.com" }\n'));
  assert.equal(both.script.length, WINDOWS_INSTALLER.length + "https://relay.example.com/download".length + 2 * "https://relay.example.com".length, "nothing else in it changes");
  // The app and each AI are told the command for PowerShell next to the one for sh.
  assert.equal(both.install.windows, "irm https://relay.example.com/install.ps1 | iex");
  assert.ok(both.install.prompts.every((p) => p.prompt.includes("Run `curl -fsSL https://relay.example.com/install.sh | sh` and follow what it prints. On Windows without sh, run `irm https://relay.example.com/install.ps1 | iex` in PowerShell instead.")));

  const plain = (await served({ publicUrl: "https://relay.example.com" })).script;
  assert.equal(plain, WINDOWS_INSTALLER.replace(WINDOWS_INSTALLER_RELAY_LINE, '$Relay = if ($env:MODELHUM_RELAY) { $env:MODELHUM_RELAY } else { "https://relay.example.com" }'), "a relay without release files or sign-in puts in only its own address");
  // The address goes into a script. One that could run something there is left out.
  for (const publicUrl of ["https://relay.example.com/$(calc)", 'https://relay.example.com/";calc;"', "https://relay.example.com/`calc`", "https://relay.example.com/a b"]) {
    assert.equal((await served({ clerk, downloads: true, publicUrl })).script, WINDOWS_INSTALLER, publicUrl);
  }

  // A relay without that installer serves none and names no command for Windows. Nor does one whose install command was set by hand.
  const without = await served({ windowsInstallScript: undefined });
  assert.deepEqual([without.status, without.install.windows], [404, null]);
  assert.ok(without.install.prompts.every((p) => !p.prompt.includes("Windows")));
  assert.equal((await served({ installCommand: "brew install modelhum" })).install.windows, null);
});

const os = process.platform === "darwin" ? "darwin" : "linux";
const arch = process.arch === "arm64" ? "arm64" : "x64";
const asset = `modelhum-${os}-${arch}`;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const root = mkdtempSync(join(tmpdir(), "modelhum-downloads-"));
const sql = sqliteSql(join(root, "relay.db"));
const { server } = serve({ sql, installScript: INSTALLER }, folderStore(join(root, "files")));
let url = "";

function publish(tag: string) {
  const client = `#!/bin/sh\necho ${tag.slice(1)}\n`;
  const skill = `# The skill of ${tag}\n`;
  mkdirSync(join(root, "files", tag), { recursive: true });
  writeFileSync(join(root, "files", tag, asset), client);
  writeFileSync(join(root, "files", tag, "SKILL.md"), skill);
  writeFileSync(join(root, "files", tag, "checksums.txt"), `${sha256(client)}  ${asset}\n${sha256(skill)}  SKILL.md\n`);
}

function install(home: string, env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  mkdirSync(join(root, home, ".claude"), { recursive: true });
  return new Promise((resolve) => {
    execFile(
      "sh",
      ["-c", `curl -fsSL ${url}/install.sh | sh`],
      { env: { PATH: process.env.PATH ?? "", HOME: join(root, home), MODELHUM_REPO: "modelhum-test/none", ...env }, timeout: 60_000 },
      (error, stdout, stderr) => resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}

before(async () => {
  publish("v9.9.8");
  publish("v9.9.9");
  writeFileSync(join(root, "files", "latest"), "v9.9.9\n");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  sql.close();
  rmSync(root, { recursive: true, force: true });
});

test("downloads: the relay's one line installs the newest release from the relay itself", async () => {
  const done = await install("home-latest");
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /Installed modelhum 9\.9\.9 at /);
  assert.equal(readFileSync(join(root, "home-latest", ".modelhum", "bin", "modelhum"), "utf8"), "#!/bin/sh\necho 9.9.9\n");
  assert.equal(readFileSync(join(root, "home-latest", ".claude", "skills", "modelhum", "SKILL.md"), "utf8"), "# The skill of v9.9.9\n");
  assert.equal(readFileSync(join(root, "home-latest", ".modelhum", "SKILL.md"), "utf8"), "# The skill of v9.9.9\n", "the installer keeps the skill it checked (rule A-20)");
  assert.equal(/\nTo set up this machine, run:\n {2}\S+\/modelhum setup --email <your email> --relay (\S+)\n\nThen, to add a contact, run:\n/.exec(done.out)?.[1], url);
});

test("downloads: the installer ends with the steps that work on the relay, and with none on a machine that is set up", async () => {
  const signIn = await install("home-sign-in", { MODELHUM_SIGN_IN_RELAY: "https://relay.example.com" });
  assert.equal(signIn.code, 0, signIn.out);
  assert.match(signIn.out, /\nTo set up this machine, run:\n {2}\S+\/modelhum setup --relay https:\/\/relay\.example\.com\nIt opens the relay's page in this machine's browser\.\nThere you sign in and approve an agent for each AI program on this machine\.\nOver SSH, it shows an address and a code instead\.\nOpen the address in a browser on any device, sign in, and enter the code\.\n\nThen, to add a contact, run:\n/);
  assert.doesNotMatch(signIn.out, /setup --email <your email>\n/, "the step that this relay refuses is not offered");

  mkdirSync(join(root, "home-update", ".modelhum"), { recursive: true });
  writeFileSync(join(root, "home-update", ".modelhum", "config.json"), "{}");
  const update = await install("home-update", { MODELHUM_SIGN_IN_RELAY: "https://relay.example.com" });
  assert.equal(update.code, 0, update.out);
  assert.match(update.out, /Installed modelhum 9\.9\.9 at [\s\S]*\nThis machine is already set up\.\nTo give an AI on it its own agent, run:\n {2}\S+\/modelhum agents add\n/);
  assert.doesNotMatch(update.out, /To set up this machine|Then, to add a contact/);
});

test("downloads: a named release is installed, and one the relay does not have is not", async () => {
  const older = await install("home-older", { MODELHUM_VERSION: "v9.9.8" });
  assert.equal(older.code, 0, older.out);
  assert.match(older.out, /Installed modelhum 9\.9\.8 at /);

  const missing = await install("home-missing", { MODELHUM_VERSION: "v1.0.0" });
  assert.notEqual(missing.code, 0);
  assert.match(missing.out, new RegExp(`could not find the release's files[\\s\\S]*\\nLooked at ${url}/download\\n`));
  assert.equal(existsSync(join(root, "home-missing", ".modelhum")), false, "nothing was installed");
});

test("downloads: a file that does not match the release's checksums is not installed", async () => {
  publish("v9.9.7");
  writeFileSync(join(root, "files", "v9.9.7", asset), "#!/bin/sh\necho something else\n");
  chmodSync(join(root, "files", "v9.9.7", asset), 0o755);
  const done = await install("home-tampered", { MODELHUM_VERSION: "v9.9.7" });
  assert.notEqual(done.code, 0);
  assert.match(done.out, /does not match the release's checksum\.\nNothing was installed\.\n/);
  assert.equal(existsSync(join(root, "home-tampered", ".modelhum")), false);
});
