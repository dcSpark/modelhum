import ts from "typescript";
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

const updateCode = client("update");
const changed = process.argv[2] === "--negative"
  ? updateCode.replace("if (!state.on || !due(state)) return false;", "if (!due(state)) return false;")
  : updateCode;
const update = ts.createSourceFile("update.ts", changed, ts.ScriptTarget.Latest, true);
assert.equal(update.parseDiagnostics.length,0);
function one(node, test) {
  const matches = [];
  function walk(n) {
    if (test(n)) matches.push(n);
    ts.forEachChild(n,walk);
  }
  walk(node);
  assert.equal(matches.length,1);
  return matches[0];
}
const variable = (body,name) => one(body, n => ts.isVariableDeclaration(n) && n.name.getText() === name).initializer;
const fn = name => one(update,n => ts.isFunctionDeclaration(n) && n.name.getText() === name).body;
for (const [name,field] of [["BetweenLooks","LOOK_EVERY_MS"],["AfterRefusal","LOOK_AGAIN_WHEN_REFUSED_MS"]]) {
  const expression = variable(update,field).getText().replaceAll("_","");
  assert.match(expression,/^[0-9]+(?: \* [0-9]+)*$/);
  console.log("function " + name + "(): nat { " + expression + " }");
}
const background = fn("updateItself");
assert.equal(variable(update,"autoOff").body.getText(),'!isRelease || process.env.MODELHUM_AUTO_UPDATE === "off"');
assert.equal(variable(background,"wait").getText(),'why === "refused" ? LOOK_AGAIN_WHEN_REFUSED_MS : LOOK_EVERY_MS');
assert.equal(variable(background,"due").body.getText(),'Date.now() - state.lookedAt >= wait');
const block = one(background,ts.isTryStatement).tryBlock;
const inside = one(block, n => ts.isCallExpression(n) && n.expression.getText() === "changeAuto").arguments[0].body;
assert.equal(inside.statements[2].getText(),"state.lookedAt = Date.now();");
assert.equal(inside.statements[3].getText(),"state.running = startInBackground();");
assert.equal(one(background,n=>ts.isCallExpression(n) && n.expression.getText() === "startInBackground").parent,
  inside.statements[3].expression);
const guards = [background.statements[0],block.statements[1],block.statements[2],inside.statements[0],inside.statements[1]];
const lookup = new Map([
  ["autoOff()", "(!p.release || p.disabled)"],["seen.on","before.enabled"],["due(seen)","Due(before,p)"],
  ["state.on","locked.enabled"],["due(state)","Due(locked,p)"],["updating(state)","locked.active"],
]);
function interpret(n) {
  if (lookup.has(n.getText())) return lookup.get(n.getText());
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken)
    return "!(" + interpret(n.operand) + ")";
  assert(ts.isBinaryExpression(n) && ["||","&&"].includes(n.operatorToken.getText()));
  return "(" + interpret(n.left) + n.operatorToken.getText() + interpret(n.right) + ")";
}
const permit = guards.map(n => {
  assert(ts.isIfStatement(n) && !n.elseStatement && ts.isReturnStatement(n.thenStatement));
  return "!(" + interpret(n.expression) + ")";
}).join(" && ");
console.log("lemma SourceAutoUpdate(p: Poll, before: Snapshot, locked: Snapshot)\n  ensures (" +
  permit + ") <==> CanSpawn(p,before,locked)\n{}");

function inOrder(file,lines) {
  const sequence = readFileSync(new URL("../../"+file,import.meta.url),"utf8").split(/\r?\n/).map(s=>s.trim());
  let last = -1;
  for (const line of lines) {
    const position = sequence.indexOf(line);
    assert(position > last && position === sequence.lastIndexOf(line),file+" "+line);
    last = position;
  }
}
inOrder("install.sh", [
  'verify "$asset"', 'verify "$' + '{FLAVOR_SKILL_PREFIX}SKILL.md"',
  'mv -f "$stage/pending" "$DIR/update-pending"', 'mv "$stage/$installed_app" "$place/$installed_app"',
  'mv -f "$candidate" "$client"', 'rm -f "$DIR/update-pending"',
]);
inOrder("install.ps1", [
  'Confirm-ReleaseFile $asset', 'Confirm-ReleaseFile "$' + '{FlavorSkillPrefix}SKILL.md"',
  'Move-Item -LiteralPath "$pending.new" -Destination $pending -Force',
  'Set-Program (Join-Path $tmp "app\\$FlavorAppFile.exe") $appFile',
  'Set-Program (Join-Path $tmp $asset) $client',
  'if ($updating) { Remove-Item -LiteralPath $pending -Force -ErrorAction SilentlyContinue }',
]);
