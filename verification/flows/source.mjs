import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function file(name) {
  let code = readFileSync(new URL("../../client/src/"+name+".ts",import.meta.url),"utf8");
  if (name === "join" && process.argv[2] === "--negative")
    code = code.replace("0123456789ABCDEFGHJKMNPQRSTVWXYZ","0123456789ABCDEFGHJKMNPQRSTVWXYY");
  const ast = ts.createSourceFile(name+".ts",code,ts.ScriptTarget.Latest,true);
  assert.equal(ast.parseDiagnostics.length,0);
  return ast;
}
function one(xs) { assert.equal(xs.length,1); return xs[0]; }
const body = (code,name) => one(code.statements.filter(n=>ts.isFunctionDeclaration(n) && n.name.text === name)).body;
const constant = (code,name) => one(code.statements.filter(ts.isVariableStatement)
  .flatMap(n=>[...n.declarationList.declarations]).filter(n=>n.name.getText()===name)).initializer;
const join = file("join");
const seal = file("seal");
const alphabet = constant(join,"CROCKFORD");
assert(ts.isStringLiteral(alphabet));
assert.match(alphabet.text,/^[0-9A-Z]{32}$/);
assert.equal(constant(join,"FINGERPRINT_BYTES").text,"20");
assert.equal(constant(join,"SECRET_BYTES").text,"32");
assert.equal(constant(join,"TOKEN").text,"/^hi_([A-Za-z0-9_-]{43})\\.([0-9A-HJKMNP-TV-Z]{32})$/");
const code = constant(seal,"KEY_CODE_GROUPS");
assert(ts.isNumericLiteral(code));
const fingerprint = body(join,"base32").statements;
assert.deepEqual(fingerprint.slice(0,3).map(x=>x.getText()),['let text = "";','let value = 0;','let bits = 0;']);
const loop = fingerprint[3];
assert(ts.isForOfStatement(loop) && loop.expression.getText()==="bytes");
const [shift,increment,emit] = loop.statement.statements;
assert.equal(shift.getText(),"value = ((value << 8) | byte) & 0xffff;");
assert.equal(increment.getText(),"bits += 8;");
assert(ts.isWhileStatement(emit) && emit.expression.getText()==="bits >= 5");
assert.deepEqual(emit.statement.statements.map(x=>x.getText()),[
  "text += CROCKFORD[(value >>> (bits - 5)) & 31];","bits -= 5;",
]);
assert.deepEqual(fingerprint.slice(4).map(x=>x.getText()),[
  "if (bits > 0) text += CROCKFORD[(value << (5 - bits)) & 31];","return text;",
]);
assert.deepEqual(body(seal,"keyCode").statements.map(s=>s.getText()),[
  'const digest = createHash("sha256").update("modelhum key code v2\\n").update(raw(keys.sign)).update(raw(keys.box)).digest();',
  "const groups: string[] = [];",
  'for (let i = 0; i < KEY_CODE_GROUPS; i++) groups.push(String(digest.readUInt16BE(i * 2) % 10000).padStart(4, "0"));',
  'return groups.join(" ");',
]);

const actual = [...Buffer.from(alphabet.text)];
assert(actual.every(x=>/^[0-9A-HJKMNP-TV-Z]$/.test(String.fromCharCode(x))));
console.log("function Alphabet(): Bytes { "+JSON.stringify(actual)+" }");
console.log("function Groups(): nat { "+code.text+" }");
console.log("function Inverse(c: nat): nat {");
for (const [i,c] of actual.entries()) console.log("  if c == "+c+" then "+i+" else");
console.log("  32\n}");
console.log("lemma SourceAlphabet(i: nat)\n  requires i < 32\n  ensures Inverse(Alphabet()[i]) == i\n{");
console.log("  assert " + actual.map((_,i)=>"i == "+i).join(" || ") + ";");
console.log("}");
