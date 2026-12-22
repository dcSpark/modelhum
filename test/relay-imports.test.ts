import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SPECIFIER = /\b(?:import|export)\s*(?:type\s+)?(?:[\w*{}\s,$]+?\s*from\s*)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

/** Each module that `entry` reaches through static imports of .ts files, with every import specifier that it names. */
function reached(entry: string): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    const specifiers = [...readFileSync(file, "utf8").matchAll(SPECIFIER)].map((found) => (found[1] ?? found[2])!);
    seen.set(file, specifiers);
    for (const specifier of specifiers) if (specifier.startsWith(".") && specifier.endsWith(".ts")) visit(resolve(dirname(file), specifier));
  };
  visit(resolve(ROOT, entry));
  return seen;
}

const packages = (modules: Map<string, string[]>) =>
  [...modules].flatMap(([file, specifiers]) => specifiers.filter((specifier) => !specifier.startsWith(".") && !specifier.startsWith("node:")).map((specifier) => `${relative(ROOT, file)}: ${specifier}`));

test("the self-hosted relay imports only its own files and Node's modules, so it runs with no npm install, as relay/Dockerfile runs it", () => {
  const modules = reached("relay/src/main.ts");
  for (const file of ["relay/src/node.ts", "relay/src/core.ts", "relay/src/directory.ts", "relay/src/mailbox.ts"]) assert.ok(modules.has(resolve(ROOT, file)), `${file} is not reached`);
  const source = resolve(ROOT, "relay/src") + sep;
  assert.deepEqual([...modules.keys()].filter((file) => !file.startsWith(source)), []);
  assert.deepEqual(packages(modules), []);
});

test("the walk finds an import that Node cannot load from relay/src alone: the Worker's cloudflare:workers", () => {
  assert.ok(packages(reached("relay/src/worker.ts")).includes("relay/src/worker.ts: cloudflare:workers"));
});
