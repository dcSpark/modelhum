import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { flavorNamed } from "../client/src/flavor.ts";

const skip = process.platform === "win32";
const builder = fileURLToPath(new URL("../web/package.ts", import.meta.url));
const production = flavorNamed("production");

function build(t: TestContext, { flavor = "production", version = "1.2.3", video = "", mode = "--submission" } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "modelhum-directory-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [builder, mode, folder, version], {
    env: { ...process.env, MODELHUM_FLAVOR: flavor, MODELHUM_REVIEW_VIDEO_URL: video }, encoding: "utf8",
  });
  const name = production.command + "-web";
  const zip = join(folder, name + (mode === "--submission" ? "-submission.zip" : ".zip"));
  const bytes = (path: string) => execFileSync("unzip", ["-p", zip, path]);
  const json = (path: string) => JSON.parse(bytes(path).toString());
  return { ...result, name, zip, bytes, json };
}

test("the public upload has one production MCP, the released skill, icons and complete review cases", { skip }, (t) => {
  const video = "https://video.example.test/modelhum";
  const submission = build(t, { video });
  const release = build(t, { mode: "--release", video });
  for (const result of [submission, release]) assert.equal(result.status, 0, result.stderr);
  const { name, zip, bytes, json } = submission;
  const skill = "skills/" + name + "/SKILL.md";
  const entries = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(entries.sort(), [skill, "mcp.json", "plugin.json", "assets/logo.png", "assets/composer-icon.png"].sort());
  for (const path of ["mcp.json", skill]) assert.deepEqual(bytes(path), release.bytes(path));
  const servers = json("mcp.json").mcpServers;
  assert.deepEqual(Object.keys(servers), [production.command]);
  assert.equal(servers[production.command].url, production.relay + "/mcp");
  const manifest = json("plugin.json");
  assert.equal(manifest.version, "1.2.3");
  assert.equal(manifest.name, name);
  assert.equal(manifest.apps, undefined);
  assert.equal(manifest.hooks, undefined);
  assert.equal(release.json("plugin.json").extensions, undefined);
  const openai = manifest.extensions["com.openai"];
  assert.equal(openai.apps, undefined);
  const { interface: info, review, publication } = openai;
  assert.equal(info.developerName, "Shinkai Foundation");
  assert.equal(manifest.author.name, info.developerName);
  assert.equal(info.displayName, production.app);
  assert.equal(info.category, "Communication");
  assert.ok(info.shortDescription.trim() && info.shortDescription.length <= 30);
  assert.ok(info.longDescription.trim() && info.longDescription.length <= 4000);
  assert.equal(new Set(info.defaultPrompt).size, info.defaultPrompt.length);
  assert.ok(info.defaultPrompt.length <= 3);
  for (const prompt of info.defaultPrompt) assert.ok(prompt.trim() && prompt.length <= 128 && !/[@\r\n]/.test(prompt));
  for (const [field, path] of Object.entries({ websiteURL: "/", privacyPolicyURL: "/privacy/", termsOfServiceURL: "/terms/", supportURL: "/contact/" })) {
    assert.equal(info[field], production.site + path);
  }
  for (const [icon, min] of [[info.logo, 256], [info.composerIcon, 48]] as const) {
    assert.match(icon, /^\.\/assets\/[a-z-]+\.png$/);
    const png = bytes(icon.slice(2));
    assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), png.readUInt32BE(20));
    assert.ok(png.readUInt32BE(16) >= min && png.length <= 5 * 1024 * 1024);
  }
  assert.equal(review.demo_recording_url, video);
  assert.equal(review.commerce, false);
  assert.deepEqual(publication.countries, []);
  assert.ok(publication.release_notes.trim());
  assert.equal(review.test_credentials, undefined);
  assert.equal(review.reviewer_instructions, undefined);
  const { positive, negative } = review.test_cases;
  assert.equal(positive.length, 5);
  assert.equal(negative.length, 3);
  const cases = [...positive, ...negative];
  assert.equal(new Set(cases.map(c => c.prompt.trim())).size, 8);
  for (const item of cases) assert.ok(item.description.trim() && item.prompt.trim());
  for (const item of positive) {
    assert.equal(item.tools_triggered, "open_modelhum");
    assert.match(item.expected_behavior, /open_modelhum with \{\}/);
  }
  for (const item of negative) assert.match(item.description, /Do not call open_modelhum/);
});

test("the directory build omits a missing video and rejects a Dev package or an unsafe URL", { skip }, (t) => {
  const draft = build(t);
  assert.equal(draft.status, 0, draft.stderr);
  assert.match(draft.stderr, /no demo video/);
  assert.equal(draft.json("plugin.json").extensions["com.openai"].review.demo_recording_url, undefined);
  for (const options of [{ flavor: "dev" }, { version: "1.2.3-dev.42" }, { video: "http://video.example.test" }, { video: "https://user@video.example.test" }]) {
    const rejected = build(t, options);
    assert.notEqual(rejected.status, 0);
    assert.equal(existsSync(rejected.zip), false);
  }
});
