import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";

let text = readFileSync(new URL("../../client/src/rooms.ts",import.meta.url),"utf8");
if (process.argv[2] === "--negative") {
  const original = "params.autoTurnsRemaining - 1";
  assert.equal(text.split(original).length,2);
  text = text.replace(original, "params.autoTurnsRemaining - 0");
}
const source = ts.createSourceFile("rooms.ts",text,ts.ScriptTarget.Latest,true);
assert.equal(source.parseDiagnostics.length,0);
const fn = name => source.statements.find(n=>ts.isFunctionDeclaration(n) && n.name.text === name).body;
const variable = name => source.statements.filter(ts.isVariableStatement)
  .flatMap(n=>[...n.declarationList.declarations]).find(n=>n.name.getText()===name).initializer;
const key = variable("memberKey").body;
assert.equal(key.head.text,"");
assert.deepEqual(key.templateSpans.map(x=>[x.expression.getText(),x.literal.text]),
  [["member.address.toLowerCase()","#"],['member.seat ?? ""',""]]);
assert.equal(variable("cmp").body.getText(),"(a < b ? -1 : a > b ? 1 : 0)");
assert.equal(fn("sortMembers").statements[0].expression.getText(),
  "[...members].sort((a, b) => cmp(memberKey(a), memberKey(b)) || cmp(a.sign, b.sign) || cmp(a.box, b.box))");
const succession = fn("withAdminSuccession").statements;
assert.deepEqual(succession.map(s=>s.getText().replace(/\s+/g," ")),[
  "const sorted = sortMembers(remaining);",
  'if (sorted.length > 0 && !sorted.some((m) => m.role === "admin")) { sorted[0] = { ...sorted[0]!, role: "admin" }; }',
  "return sorted;",
]);

const inputs = new Map([
  ["params.human","p.human"], ["params.policy.maxAutoTurns","p.maximum"],
  ["params.autoTurnsRemaining","turns"],["Math.max(0, params.autoTurnsRemaining)","turns"],
  ["fromKey === viewerKey","p.sender"],['params.kind === "fyi"',"p.fyi"],
  ['params.kind === "control"',"p.control"],
  ["params.mentions.some((m) => matchesViewer(m, params.viewerAddress, params.viewerSeat, true))","p.mentioned"],
  ['params.members.some((m) => m.role === "coordinator")',"p.hasCoord"],
  ['viewer?.role === "admin"',"(p.role == Admin)"], ['viewer?.role === "coordinator"',"(p.role == Coordinator)"],
  ["params.next !== undefined","p.hasNext"],
  ["matchesViewer(params.next, params.viewerAddress, params.viewerSeat, false)","p.next"],
  ["reason","reason"],
]);
const selectors = new Map([
  ["viewer","params.members.find((m) => memberKey(m) === viewerKey)"],
  ["fromKey","memberKey({ address: params.from, seat: params.fromSeat })"],
  ["viewerKey","memberKey({ address: params.viewerAddress, seat: params.viewerSeat })"],
]);
const modes = { direct:"Direct", mention:"Mention", coordinator:"Coordinate", pipeline:"Pipeline" };
const ops = new Map([["===","=="],["&&","&&"],["||","||"],["<=","<="],["-","-"]]);
let helper;

function expression(n,env) {
  const s = n.getText();
  if (env.has(s)) return env.get(s);
  if (ts.isParenthesizedExpression(n)) return expression(n.expression,env);
  if (ts.isPrefixUnaryExpression(n) && n.operator===ts.SyntaxKind.ExclamationToken)
    return "!("+expression(n.operand,env)+")";
  if (ts.isBinaryExpression(n)) {
    const operator = ops.get(n.operatorToken.getText());
    assert(operator, s);
    return "("+expression(n.left,env)+" "+operator+" "+expression(n.right,env)+")";
  }
  if (ts.isConditionalExpression(n)) return choose(expression(n.condition,env),
    expression(n.whenTrue,env), expression(n.whenFalse,env));
  if (ts.isCallExpression(n) && n.expression.getText()==="tryWake") {
    assert.equal(n.arguments.length,1);
    return "Try(p,turns,"+expression(n.arguments[0],env)+")";
  }
  if (ts.isObjectLiteralExpression(n)) {
    assert.deepEqual(n.properties.map(f=>f.name.getText()),["wake","nextAutoTurns","reason"]);
    return "Response("+n.properties.map(f=>expression(f.initializer ?? f.name,env)).join(",")+")";
  }
  if (ts.isStringLiteral(n) || s==="true" || s==="false" || s==="0" || s==="1") return s;
  throw Error("Unsupported wake expression "+s);
}

function choose(test,yes,no) { return "(if "+test+" then "+yes+" else "+no+")"; }
function block(list,env) {
  const [n,...rest] = list;
  assert(n,"Missing return");
  if (ts.isVariableStatement(n)) {
    assert(n.declarationList.flags & ts.NodeFlags.Const);
    assert.equal(n.declarationList.declarations.length,1);
    const {name,initializer} = n.declarationList.declarations[0];
    const id = name.getText();
    const next = new Map(env);
    if (selectors.has(id)) assert.equal(initializer.getText(),selectors.get(id));
    else if (id==="tryWake") {
      assert(ts.isArrowFunction(initializer) && ts.isBlock(initializer.body));
      helper = block(initializer.body.statements,new Map(env));
    } else next.set(id,expression(initializer,env));
    return block(rest,next);
  }
  if (ts.isIfStatement(n)) {
    assert(!n.elseStatement);
    return choose(expression(n.expression,env), block([n.thenStatement],env), block(rest,env));
  }
  assert.equal(rest.length,0);
  if (ts.isBlock(n)) return block(n.statements,env);
  if (ts.isReturnStatement(n)) return expression(n.expression,env);
  if (ts.isSwitchStatement(n)) {
    assert.equal(n.expression.getText(),"params.policy.mode");
    assert.deepEqual(n.caseBlock.clauses.map(c=>c.expression.text),Object.keys(modes));
    return "(match p.mode "+n.caseBlock.clauses.map(c=>
      "case "+modes[c.expression.text]+" => "+block(c.statements,env)).join(" ")+")";
  }
  throw Error("Unsupported wake statement "+n.getText());
}
const procedure = block(fn("shouldWake").statements,inputs);
assert(helper);
console.log("function Try(p: Trigger, turns: nat, reason: string): Response { "+helper+" }");
console.log("function Client(p: Trigger, turns: nat): Response { "+procedure+" }");
console.log("lemma SourceWake(p: Trigger, turns: nat)\n  ensures Client(p,turns) == Decide(p,turns)\n{}");
