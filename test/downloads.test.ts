import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createRelay, INSTALLER_DOWNLOADS_LINE, INSTALLER_SIGN_IN_LINE, type RelayOptions } from "../relay/src/core.ts";
import { memoryStore, serveDownload } from "../relay/src/downloads.ts";
import { folderStore, serve, sqliteSql } from "../relay/src/node.ts";
import { clerk } from "./fake-clerk.ts";

const INSTALLER = readFileSync(new URL("../install.sh", import.meta.url), "utf8");

const store = memoryStore({
  latest: "v1.2.3\n",
  "v1.2.3/checksums.txt": "abc  handoff-darwin-arm64\n",
  "v1.2.3/handoff-darwin-arm64": new Uint8Array([1, 2, 3, 4]),
  "v1.2.3/Handoff-darwin-arm64.zip": new Uint8Array([9]),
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
    [sums.status, await sums.text(), sums.headers.get("content-type"), sums.headers.get("x-handoff-release"), sums.headers.get("cache-control")],
    [200, "abc  handoff-darwin-arm64\n", "text/plain; charset=utf-8", "v1.2.3", "no-store"],
  );

  const client = (await ask("/download/v1.2.3/handoff-darwin-arm64"))!;
  assert.deepEqual([...new Uint8Array(await client.arrayBuffer())], [1, 2, 3, 4]);
  assert.deepEqual(
    ["content-type", "content-length", "content-disposition", "cache-control", "x-content-type-options"].map((name) => client.headers.get(name)),
    ["application/octet-stream", "4", 'attachment; filename="handoff-darwin-arm64"', "public, max-age=3600", "nosniff"],
  );
  assert.equal((await ask("/download/v1.2.3/Handoff-darwin-arm64.zip"))!.headers.get("content-type"), "application/zip");
  assert.equal(await (await ask("/download/v1.2.2/checksums.txt"))!.text(), "older\n");

  const head = (await ask("/download/v1.2.3/handoff-darwin-arm64", "HEAD"))!;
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
    const relay = createRelay({ sql: sqliteSql(":memory:"), installScript: INSTALLER, ...options });
    const get = (path: string) => relay.handle(new Request(`https://relay.test${path}`));
    return { script: await (await get("/install.sh")).text(), config: (await (await get("/v1/config")).json()) as { downloads: string | null } };
  };

  const withFiles = await served({ downloads: true, publicUrl: "https://relay.example.com/" });
  assert.ok(withFiles.script.includes('\nDOWNLOADS="${HANDOFF_DOWNLOADS:-https://relay.example.com/download}"\n'));
  assert.equal(withFiles.script.length, INSTALLER.length + "https://relay.example.com/download".length, "nothing else in it changes");
  assert.equal(withFiles.config.downloads, "https://relay.example.com/download");
  assert.equal((await served({ downloads: true })).config.downloads, "https://relay.test/download");

  const without = await served({ publicUrl: "https://relay.example.com" });
  assert.deepEqual([without.script, without.config.downloads], [INSTALLER, null]);

  assert.equal(INSTALLER.split(INSTALLER_SIGN_IN_LINE).length, 2, "the installer has the line for a sign-in relay, once");
  const signIn = await served({ clerk, publicUrl: "https://relay.example.com" });
  assert.ok(signIn.script.includes('\nSIGN_IN_RELAY="${HANDOFF_SIGN_IN_RELAY:-https://relay.example.com}"\n'));
  assert.ok(signIn.script.includes(`\n${INSTALLER_DOWNLOADS_LINE}\n`), "and it has no release files, so that line stays");
  const both = await served({ clerk, downloads: true, publicUrl: "https://relay.example.com" });
  assert.equal(both.script.length, INSTALLER.length + "https://relay.example.com/download".length + "https://relay.example.com".length);

  for (const publicUrl of ["https://relay.example.com/$(touch /tmp/x)", 'https://relay.example.com/";id;"', "https://relay.example.com/`id`", "https://relay.example.com/a b"]) {
    assert.equal((await served({ clerk, downloads: true, publicUrl })).script, INSTALLER, publicUrl);
  }
});

const os = process.platform === "darwin" ? "darwin" : "linux";
const arch = process.arch === "arm64" ? "arm64" : "x64";
const asset = `handoff-${os}-${arch}`;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const root = mkdtempSync(join(tmpdir(), "handoff-downloads-"));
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
      { env: { PATH: process.env.PATH ?? "", HOME: join(root, home), HANDOFF_REPO: "handoff-test/none", ...env }, timeout: 60_000 },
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
  assert.match(done.out, /Installed handoff 9\.9\.9 at /);
  assert.equal(readFileSync(join(root, "home-latest", ".handoff", "bin", "handoff"), "utf8"), "#!/bin/sh\necho 9.9.9\n");
  assert.equal(readFileSync(join(root, "home-latest", ".claude", "skills", "handoff", "SKILL.md"), "utf8"), "# The skill of v9.9.9\n");
  assert.equal(readFileSync(join(root, "home-latest", ".handoff", "SKILL.md"), "utf8"), "# The skill of v9.9.9\n", "the installer keeps the skill it checked (rule A-20)");
  assert.match(done.out, /Next: \S+\/handoff setup --email <your email>\nThen: \S+\/handoff connect /);
});

test("downloads: the installer ends with the steps that work on the relay, and with none on a machine that is set up", async () => {
  const signIn = await install("home-sign-in", { HANDOFF_SIGN_IN_RELAY: "https://relay.example.com" });
  assert.equal(signIn.code, 0, signIn.out);
  assert.match(signIn.out, /Next: \S+\/handoff setup\n {6}It opens the relay's page in this machine's browser, where you sign in and approve an agent for each AI program here\.\n {6}Over SSH it shows an address and a code instead\. Open the address in a browser on any device, sign in, and enter the code\.\nThen: /);
  assert.doesNotMatch(signIn.out, /setup --email <your email>\n/, "the step that this relay refuses is not offered");

  mkdirSync(join(root, "home-update", ".handoff"), { recursive: true });
  writeFileSync(join(root, "home-update", ".handoff", "config.json"), "{}");
  const update = await install("home-update", { HANDOFF_SIGN_IN_RELAY: "https://relay.example.com" });
  assert.equal(update.code, 0, update.out);
  assert.match(update.out, /Installed handoff 9\.9\.9 at [\s\S]*This machine is already set up/);
  assert.doesNotMatch(update.out, /Next:|Then:/);
});

test("downloads: a named release is installed, and one the relay does not have is not", async () => {
  const older = await install("home-older", { HANDOFF_VERSION: "v9.9.8" });
  assert.equal(older.code, 0, older.out);
  assert.match(older.out, /Installed handoff 9\.9\.8 at /);

  const missing = await install("home-missing", { HANDOFF_VERSION: "v1.0.0" });
  assert.notEqual(missing.code, 0);
  assert.match(missing.out, new RegExp(`could not find the release's files[\\s\\S]*looked at ${url}/download`));
  assert.equal(existsSync(join(root, "home-missing", ".handoff")), false, "nothing was installed");
});

test("downloads: a file that does not match the release's checksums is not installed", async () => {
  publish("v9.9.7");
  writeFileSync(join(root, "files", "v9.9.7", asset), "#!/bin/sh\necho something else\n");
  chmodSync(join(root, "files", "v9.9.7", asset), 0o755);
  const done = await install("home-tampered", { HANDOFF_VERSION: "v9.9.7" });
  assert.notEqual(done.code, 0);
  assert.match(done.out, /does not match the release's checksum\. Nothing was installed\./);
  assert.equal(existsSync(join(root, "home-tampered", ".handoff")), false);
});
