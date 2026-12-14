import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cwd = resolve(import.meta.dirname, "../../..");
const baseline = readFileSync(join(import.meta.dirname, "SKILL.md"), "utf8").match(/Sync commit .([0-9a-f]{40})/)?.[1];
const files = [
  ...["invites", "join", "lib", "keys", "seal", "trust", "pq", "modelhum"].map(name => `client/src/${name}.ts`),
  "relay/src/directory.ts", "test/relay.test.ts", "test/harness.ts", "test/lying-relay.ts",
  "spec/joining.qnt", "spec/keys.qnt", "spec/privacy.md", "spec/addresses.md",
  ...["client", "join", "join-replay", "trust-replay"].map(name => `test/${name}.test.ts`),
];
if (!baseline || spawnSync("git", ["diff", "--quiet", baseline, "--", ...files], { cwd }).status !== 0) {
  console.warn("Check coverage before relying on this result. The covered files changed or the sync commit is unavailable.");
}

const home = mkdtempSync(join(tmpdir(), "modelhum-pairing-"));
const env = { ...process.env, QUINT_HOME: process.env.QUINT_HOME || join(homedir(), ".quint"),
  HOME: home, MODELHUM_HOME: join(home, "modelhum"), HANDOFF_HOME: join(home, "handoff"),
  MODELHUM_SENTRY_DSN: "off", MODELHUM_AUTO_UPDATE: "off", JAVA_TOOL_OPTIONS: "-Djava.awt.headless=true",
  QUINT: process.env.QUINT || "quint", MODELHUM_MODEL_SEED: "0x6a6f696e", MODELHUM_MODEL_HISTORIES: "10000",
};
for (const key of ["MODELHUM_APP_TESTS", "HANDOFF_APP_TESTS", "MODELHUM_BIN", "MODELHUM_TEST_RELAY", "MODELHUM_RELAY", "MODELHUM_FLAVOR"]) delete env[key];
if (!env.JAVA_HOME && process.platform === "darwin") {
  env.JAVA_HOME = spawnSync("/usr/libexec/java_home", ["-v", "21"], { encoding: "utf8" }).stdout?.trim();
}
if (env.JAVA_HOME) env.PATH = join(env.JAVA_HOME, "bin") + ":" + env.PATH;
const [quint, ...args] = env.QUINT.split(" ");

function run(bin, command, required) {
  console.log("$", bin, ...command);
  const r = spawnSync(bin, command, { cwd, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw r.error;
  const output = r.stdout + r.stderr;
  if (r.status !== 0 || !required.test(output)) {
    console.error(output);
    throw new Error("Failed or incomplete check for " + command.join(" "));
  }
  console.log(output.split("\n").filter(line => /distinct states found|histories,|# pass |^0\.33\.1/.test(line)).join("\n"));
}

async function verify(spec, step, invariant) {
  const s = createServer();
  await new Promise((resolve, reject) => s.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = s.address().port;
  await new Promise(resolve => s.close(resolve));
  run(quint, [...args, "verify", "spec/" + spec + ".qnt", "--backend=tlc", "--step=" + step,
    "--invariant=" + invariant, "--server-endpoint=localhost:" + port], /distinct states found, 0 states left on queue/);
}

const test = (...args) => run(process.execPath, ["--test", "--test-reporter=tap", ...args], /^# pass [1-9]\d*$/m);
try {
  run(quint, [...args, "--version"], /^0\.33\.1$/m);
  test("test/join.test.ts");
  test("--test-name-pattern=P-24:|P-25:", "test/client.test.ts", "test/relay.test.ts");
  await verify("joining", "secureStep", "authenticatedPairs");
  await verify("joining", "step", "allRules");
  test("test/join-replay.test.ts");
  if (process.argv.includes("--trust")) {
    await verify("keys", "step", "allRules");
    env.MODELHUM_MODEL_HISTORIES = "400";
    test("test/trust-replay.test.ts");
  }
  console.log("All requested checks passed.");
} finally {
  rmSync(home, { recursive: true, force: true });
}
