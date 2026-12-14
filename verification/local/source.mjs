import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { INVISIBLE } from "../../client/src/scan.ts";
import { SKILLS, FLAVOR_NAMES, flavorNamed, skillFolder } from "../../client/src/flavor.ts";

const client = name => readFileSync(new URL("../../client/src/" + name + ".ts", import.meta.url), "utf8");
assert.equal(INVISIBLE.flags, "gu");
const suffix = "]|\\r(?!\\n|$)";
assert(INVISIBLE.source.startsWith("[") && INVISIBLE.source.endsWith(suffix));
assert.match(client("conversations"), /const plain = \(text: string\) => text\.replace\(INVISIBLE, ""\)\.replaceAll\("\\r", ""\);/);
const atoms = INVISIBLE.source.slice(1, -suffix.length);
const token = /\\u(?:\{[A-Fa-f0-9]+\}|[A-Fa-f0-9]{4})|-/g;
const items = [...atoms.matchAll(token)].map(m => m[0]);
assert.equal(items.join(""), atoms);
const code = s => parseInt(s.slice(2).replace(/[{}]/g,""),16);
const ranges = ["c == 13"];
for (let i = 0; i < items.length; i++) {
  const low = code(items[i]);
  const high = items[i+1] === "-" ? code(items[i+=2]) : low;
  assert(0 <= low && low <= high && high <= 0x10ffff);
  ranges.push(low === high ? "c == " + low : low + " <= c <= " + high);
}
console.log("predicate Removed(c: nat) {\n  " + ranges.join(" ||\n  ") + "\n}");
const lib = client("lib");
const text = lib.slice(lib.indexOf("export function fitDeviceName"), lib.indexOf("export function deviceName"));
assert.deepEqual(text.split("\n").map(l=>l.trim()).filter(l=>l.startsWith(".")), [
  '.normalize("NFKD")', '.replace(/\\p{M}/gu, "")', '.toLowerCase()', ".replace(/['\\u2019]/g, \"\")",
  '.replace(/[^a-z0-9]+/g, "-")', '.replace(/^-+/, "")', '.slice(0, 24)', '.replace(/-+$/, "");',
]);
assert(text.includes('return word || "computer";'));
assert(lib.includes('export const AGENT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/;'));
assert(lib.includes('return name.slice(0, 24 - suffix.length).replace(/-+$/, "") + suffix;'));
assert(lib.includes('const suffix = "-" + n;'));
assert(lib.includes("if (chosen) return [own];"));
assert(lib.includes("return [...new Set(Array.from({ length: 11 }, (_, i) => numberedDevice(own, i + 1)))];"));
assert(client("invites").includes("const names = deviceNames(p.device, chosen);"));
assert.equal(FLAVOR_NAMES.length,2);
for (const f of FLAVOR_NAMES) {
  const flavor = flavorNamed(f);
  const names = SKILLS.map(s => skillFolder(flavor, s.name));
  const copies = SKILLS.map(s => s.file);
  const items = [...names,...copies];
  assert(items.every(s => /^[A-Za-z0-9.-]+$/.test(s) && ![".", ".."].includes(s)));
  assert.equal(new Set(copies).size, names.length);
  const out = f === "production" ? "ProductionSkills" : "DevSkills";
  console.log("function " + out + "(): set<string> { {" + names.map(n => JSON.stringify(n)).join(",") + "} }");
}
console.log("function ManifestCount(): nat { " + SKILLS.length + " }");
