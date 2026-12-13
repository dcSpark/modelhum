import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const skill = import.meta.dirname;
const root = resolve(skill, "../../..");
const sha = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const fields = ["phase", "identity", "contacts", "shown", "expired", "reset", "removed"];

function tools() {
  const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "modelhum-checks");
  const jar = resolve(process.env.TLA2TOOLS || join(cache, "tla2tools-1.7.4.jar"));
  const cached = existsSync(jar);
  if (!cached && process.env.TLA2TOOLS) throw new Error("File not found: " + jar);
  const bytes = cached ? readFileSync(jar) : execFileSync("curl", [
    "-q", "-fsSL", "--max-time", "90", "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar",
  ], { maxBuffer: 8_000_000 });
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sha, "Unexpected TLA+ tools digest");
  if (!cached) {
    mkdirSync(cache, { recursive: true });
    writeFileSync(jar, bytes, { flag: "wx" });
  }
  return jar;
}

function key(values) {
  assert.deepEqual(Object.keys(values).sort(), [...fields].sort());
  return fields.map(f => values[f]).join(" ");
}

// TLC 1.7.4 writes Boolean and quoted string assignments in each DOT node label.
function readGraph(file) {
  const nodes = new Map();
  const edges = new Set();
  const dot = readFileSync(file, "utf8");
  for (const [, id, label] of dot.matchAll(/^(-?\d+) \[label=("(?:[^"\\]|\\.)*")/gm)) {
    const assignments = JSON.parse(label).split("\n").map(line => {
      const [, name, raw] = /^\/\\ (\w+) = (TRUE|FALSE|"[a-z]+")$/.exec(line);
      return [name, raw.startsWith('"') ? JSON.parse(raw) : raw === "TRUE"];
    });
    nodes.set(id, key(Object.fromEntries(assignments)));
  }
  for (const [, a, b, action] of dot.matchAll(/^(-?\d+) -> (-?\d+) \[label="(\w+)"/gm)) {
    assert.ok(nodes.has(a) && nodes.has(b));
    if (action === "Done") assert.equal(a, b);
    else edges.add(nodes.get(a) + " -> " + nodes.get(b));
  }
  assert.ok(nodes.size && edges.size);
  return { nodes: new Set(nodes.values()), edges };
}

function checkModel(work, jar) {
  copyFileSync(join(skill, "SignOut.tla"), join(work, "SignOut.tla"));
  const config = readFileSync(join(skill, "SignOut.cfg"), "utf8");
  const rules = [...config.matchAll(/^INVARIANT (\w+)$/gm)].map(m => m[1]);
  assert.deepEqual(rules, ["LiveConfirmation", "MatchingEmail", "MatchingRelay", "OtherDeviceIntact", "SignedOutEmailHidden"]);
  const core = config.replace(/^INVARIANT .*$/gm, "");
  const java = process.env.JAVA || "java";
  function run(cfg, extra = []) {
    writeFileSync(join(work, "Check.cfg"), cfg);
    const child = spawnSync(java, ["-XX:+UseParallelGC", "-Xmx512m", "-cp", jar, "tlc2.TLC",
      "-fp", "0", "-workers", "1", "-config", "Check.cfg", ...extra, "SignOut.tla"],
      { cwd: work, encoding: "utf8", timeout: 30_000 });
    if (child.error) throw child.error;
    if (child.status === 0 && child.stdout.includes("0 states left on queue.")) return null;
    if (child.status === 12 && child.stdout.includes("Error: Invariant ")) return child.stdout;
    throw new Error(child.stdout + child.stderr);
  }
  // First explore the entire graph, including successors of a violation.
  assert.equal(run(core, ["-dump", "dot,actionlabels", "graph.dot"]), null);
  const graph = readGraph(join(work, "graph.dot"));
  const broken = [];
  for (const rule of rules) {
    const out = run(core + "\nINVARIANT " + rule + "\n");
    if (!out) {
      console.log("PASS", rule);
      continue;
    }
    assert.ok(out.includes("Invariant " + rule + " is violated."));
    const actions = [...out.matchAll(/^State \d+: <(\w+) line /gm)].map(m => m[1]);
    console.log("FAIL", rule, "(" + actions.length + " steps)", actions.join(" -> "));
    writeFileSync(join(work, rule + ".out"), out);
    broken.push(rule);
  }
  return { graph, broken };
}

function compare(model, paths) {
  const nodes = new Set(), edges = new Set(), failures = new Set();
  for (const path of paths) {
    const states = path.map(key);
    for (const [i, state] of states.entries()) {
      nodes.add(state);
      if (i) edges.add(states[i-1] + " -> " + state);
    }
    for (const step of path) {
      if ((step.expired || ["local", "preserved", "finished"].includes(step.phase)) && step.shown !== "none") {
        failures.add("Email visible after sign-out at " + step.phase);
      }
    }
    const last = path.at(-1);
    if ((last.reset && (last.expired || last.identity !== "owner")) ||
        (last.removed && last.identity !== "owner")) {
      failures.add([last.identity, last.contacts, last.expired ? "expired" : "live",
        last.reset ? "reset" : "", last.removed ? "remove" : ""].join(" ").trim());
    }
  }
  let drift = false;
  for (const [field, actual] of [["nodes", nodes], ["edges", edges]]) {
    for (const [label, a, b] of [["App only", actual, model[field]], ["Model only", model[field], actual]]) {
      for (const item of a) if (!b.has(item)) {
        console.error(label, item);
        drift = true;
      }
    }
  }
  console.log(paths.length, "unique histories,", nodes.size, "states,", edges.size, "nonterminal transitions");
  console.log(drift ? "DRIFT: inspect the transition differences." : "MATCH: projected transitions agree.");
  for (const failure of failures) console.log("Unsafe history:", failure);
  return { drift, unsafe: failures.size };
}

async function main() {
  const jar = tools();
  const work = mkdtempSync(join(tmpdir(), "modelhum-sign-out-"));
  console.log("TLC evidence:", work);
  const { graph, broken } = checkModel(work, jar);
  const home = mkdtempSync(join(work, "home-"));
  Object.assign(process.env, { HOME: home, MODELHUM_HOME: join(home, "m"), HANDOFF_HOME: join(home, "h"), MODELHUM_SENTRY_DSN: "off" });
  for (const name of ["MODELHUM_APP_TESTS", "HANDOFF_APP_TESTS", "MODELHUM_TEST_RELAY", "MODELHUM_BIN", "MODELHUM_FLAVOR"]) delete process.env[name];
  const { histories } = await import("./replay.mjs");
  const { drift, unsafe } = compare(graph, await histories());
  const sync = /^Sync commit: \x60([a-f0-9]{40})\x60/m.exec(readFileSync(join(skill, "SKILL.md"), "utf8"))[1];
  const diff = spawnSync("git", ["diff", "--name-only", sync, "--", "app/src/model.ts", "app/src/views.tsx",
    "app/src/signin.ts", "client/src/reset.ts", "app/src/types.ts"], { cwd: root, encoding: "utf8" });
  if (diff.status !== 0 || diff.stdout.trim()) console.warn("Recheck coverage since " + sync + ":", diff.stdout.trim() || "sync commit unavailable");
  if (drift || Boolean(unsafe) !== Boolean(broken.length)) return 2;
  return broken.length ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error);
  process.exitCode = 2;
}
