import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SCRIPT = new URL("../.github/scripts/sentry-upload.sh", import.meta.url).pathname;

test("with no SENTRY_AUTH_TOKEN, the uploads to Sentry run nothing and say how to send", () => {
  const dir = mkdtempSync(join(tmpdir(), "modelhum-sentry-upload-"));
  try {
    const ran = join(dir, "ran");
    writeFileSync(join(dir, "npx"), `#!/bin/sh\necho "$@" >> '${ran}'\nexit 1\n`);
    chmodSync(join(dir, "npx"), 0o755);
    const env = { PATH: `${dir}:${process.env.PATH}`, HOME: dir, SENTRY_URL: "http://127.0.0.1:9" };
    const uploads = [
      ["sourcemaps", "modelhum-relay", "modelhum-relay@abc1234", "dist"],
      ["sourcemaps", "modelhum-app", "modelhum-app@1.2.3", "dist/sourcemaps"],
      ["debug-files", "modelhum-app", "dist/symbols"],
    ];
    for (const upload of uploads) {
      const run = spawnSync("sh", [SCRIPT, ...upload], { env, encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, `::notice::This job did not send the ${upload[0] === "debug-files" ? "debug files" : "source maps"} in ${upload.at(-1)} to Sentry. To send them, add the repository secret SENTRY_AUTH_TOKEN.\n`);
    }
    assert.equal(existsSync(ran), false, "no sentry-cli ran");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("build.yml runs a step with the script only for a commit that has the script, so a release of an older tag still builds", () => {
  const steps = readFileSync(new URL("../.github/workflows/build.yml", import.meta.url), "utf8").split(/\n(?= {6}- )/);
  const withScript = steps.filter((step) => step.includes("sentry-upload.sh"));
  assert.ok(withScript.length >= 2, `${withScript.length} steps run the script`);
  for (const step of withScript) assert.match(step, /\n {8}if: [^\n]*hashFiles\('\.github\/scripts\/sentry-upload\.sh'\) != ''/, step.trim().split("\n")[0]);
});
