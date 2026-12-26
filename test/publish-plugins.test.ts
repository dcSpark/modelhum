import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const SCRIPT = new URL("../.github/scripts/publish-plugins.sh", import.meta.url).pathname;

const catalogBranch = (catalog: string): string => JSON.parse(readFileSync(new URL(`../${catalog}`, import.meta.url), "utf8")).plugins[0].source.ref;

test("a release puts its plugins on the branch that both catalogs name, and a release with the same or older plugins changes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "modelhum-publish-plugins-"));
  try {
    const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]) => execFileSync("git", args, { env, encoding: "utf8" }).trim();
    const branch = catalogBranch(".claude-plugin/marketplace.json");
    assert.equal(catalogBranch(".agents/plugins/marketplace.json"), branch, "both catalogs name the same branch");

    const placePlugins = (folder: string, version: string, hook: string) => {
      const manifest = join(folder, "plugins/claude-code/.claude-plugin/plugin.json");
      const script = join(folder, "plugins/modelhum/hooks", hook);
      for (const file of [manifest, script]) mkdirSync(dirname(file), { recursive: true });
      writeFileSync(manifest, JSON.stringify({ name: "modelhum", version }));
      writeFileSync(script, "#!/bin/sh\n");
      chmodSync(script, 0o755);
    };
    const github = join(dir, "github.git");
    const first = join(dir, "first");
    git("init", "-q", "--bare", github);
    git("init", "-q", "-b", branch, first);
    placePlugins(first, "0.1.9", "old.sh");
    git("-C", first, "add", "--all");
    git("-C", first, "-c", "user.name=test", "-c", "user.email=test@localhost", "commit", "-q", "-m", "the plugins before");
    git("-C", first, "push", "-q", github, branch);

    const publish = (tag: string, version: string, hook: string) => {
      const files = mkdtempSync(join(dir, "files-"));
      placePlugins(files, version, hook);
      const archive = `${files}.tar.gz`;
      execFileSync("tar", ["-czf", archive, "-C", files, "."]);
      const clone = mkdtempSync(join(dir, "clone-"));
      git("clone", "-q", "--depth=1", "--branch", branch, `file://${github}`, clone);
      const run = spawnSync("sh", [SCRIPT, tag, archive, clone], { env, encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      return run.stdout;
    };
    const commits = () => git("-C", github, "log", "--format=%s", branch).split("\n");
    const published = ["The desktop plugins of Modelhum v0.2.0", "the plugins before"];

    assert.equal(publish("v0.2.0", "0.1.10", "new.sh"), "::notice::The branch desktop-plugins has the plugins 0.1.10 of v0.2.0.\n");
    assert.deepEqual(commits(), published);
    assert.deepEqual(
      git("-C", github, "ls-tree", "-r", branch).split("\n").map((line) => line.replace(/ blob \w+\t/, " ")),
      ["100644 plugins/claude-code/.claude-plugin/plugin.json", "100755 plugins/modelhum/hooks/new.sh"],
      "the branch has the files of the release and no others",
    );

    assert.equal(publish("v0.2.1", "0.1.10", "new.sh"), "::notice::The branch desktop-plugins already has the plugins 0.1.10 of v0.2.1.\n");
    assert.equal(publish("v0.1.0", "0.1.9", "old.sh"), "::notice::The branch desktop-plugins has the plugins 0.1.10. v0.1.0 has the older plugins 0.1.9, so the branch was left as it is.\n");
    assert.deepEqual(commits(), published);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
