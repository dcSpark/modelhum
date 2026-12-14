import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function source(name) {
  let text = readFileSync(new URL("../../relay/src/" + name + ".ts",import.meta.url),"utf8");
  if (name === "directory" && process.argv[2] === "--negative") {
    const original = "recent >= LIMITS.contactRequestsPerMinute";
    assert.equal(text.split(original).length,2);
    text = text.replace(original,"recent > LIMITS.contactRequestsPerMinute");
  }
  const tree = ts.createSourceFile(name+".ts",text,ts.ScriptTarget.Latest,true);
  assert.equal(tree.parseDiagnostics.length,0);
  return tree;
}

function find(node,predicate) {
  const found = [];
  function walk(x) {
    if (predicate(x)) found.push(x);
    ts.forEachChild(x,walk);
  }
  walk(node);
  assert.equal(found.length,1,predicate.toString());
  return found[0];
}

const fn = (tree,id) => find(tree,n=>ts.isFunctionDeclaration(n) && n.name.text === id).body;
const core = source("core");
const directory = source("directory");
const ask = fn(directory,"requestContact");
const checks = ask.statements.filter(ts.isIfStatement);
const limit = find(core,n=>ts.isPropertyAssignment(n) && n.name.getText() === "contactRequestsPerMinute").initializer;
assert(ts.isNumericLiteral(limit));

const predicates = new Map([
  ["email === me.email","self"],
  ["peer && contactSince(me.id, peer.id) !== null","peer && existing"],
  ["peer && reverse","peer && reverse"],
  ["pending","repeat"],
  ["recent >= LIMITS.contactRequestsPerMinute","recent >= "+limit.text],
  ["recent > LIMITS.contactRequestsPerMinute","recent > "+limit.text],
]);
const results = new Map([
  ['return json(200, { state: "connected" });',"Existing"],
  ['return json(202, { state: "pending" });',"Duplicate"],
]);
function outcome(branch) {
  const node = branch.thenStatement;
  if (ts.isThrowStatement(node)) {
    const error = node.expression;
    assert(ts.isNewExpression(error) && error.expression.getText() === "HttpError");
    const [status,code] = error.arguments;
    if (status.text === "400" && code.text === "self") return "Self";
    assert(status.text === "429" && code.text === "rate_limited");
    return "Limited";
  }
  if (!ts.isBlock(node)) {
    assert(results.has(node.getText()));
    return results.get(node.getText());
  }
  assert.equal(node.statements.at(-1).getText(),'return json(200, { state: "connected" });');
  assert.equal(find(node,n=>ts.isCallExpression(n) && n.expression.getText()==="connect").getText(),"connect(me.id, peer.id)");
  return "Mutual";
}
assert.equal(ask.statements.at(-1).getText(),'return json(202, { state: "pending" });');
assert.equal(checks.length,5);
const decision = checks.map(branch=>{
  assert(!branch.elseStatement);
  const condition = predicates.get(branch.expression.getText());
  assert(condition,branch.expression.getText());
  return "if "+condition+" then "+outcome(branch)+" else ";
}).join("")+"Pending";

const answer = fn(directory,"answerContact");
assert.equal(find(answer,n=>ts.isIfStatement(n) && n.expression.getText() === "accept").thenStatement.getText(),"connect(me.id, peer.id);");
const connection = fn(directory,"connect").statements.slice(1);
assert.deepEqual(connection.map(call=>call.expression.arguments.slice(1).map(a=>a.getText())),[["a","b","t"],["b","a","t"]]);
assert.equal(fn(directory,"deleteAccount").statements[0].getText(),"personOnly(call);");

console.log("lemma SourceContactDecision(self: bool, peer: bool, existing: bool, reverse: bool, repeat: bool, recent: nat)");
console.log("  ensures ("+decision+") == ContactDecision(self,peer,existing,reverse,repeat,recent)\n{}");
