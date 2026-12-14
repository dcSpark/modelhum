import ts from "typescript";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function module(name) {
  let text = readFileSync(new URL("../../client/src/"+name+".ts",import.meta.url),"utf8");
  if (name === "start-session" && process.argv[2] === "--negative") {
    const guard = " || reservation.launchingPid !== process.pid";
    assert.equal(text.split(guard).length,2);
    text = text.replace(guard,"");
  }
  const ast = ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true);
  assert.equal(ast.parseDiagnostics.length,0);
  return ast;
}
function find(root,is) {
  const matches=[];
  function visit(n) {
    if (is(n)) matches.push(n);
    ts.forEachChild(n,visit);
  }
  visit(root);
  assert.equal(matches.length,1,is.toString());
  return matches[0];
}
const fn = (scope,name) => find(scope,n=>ts.isFunctionDeclaration(n)&&n.name.text===name).body;
const variable = (scope,name) => find(scope,n=>ts.isVariableDeclaration(n)&&n.name.getText()===name).initializer;
const call = (scope,name) => find(scope,n=>ts.isCallExpression(n)&&n.expression.getText()===name);
const tight = n => n.getText().replace(/\s+/g," ");
const source = module("start-session");
const lib = module("lib");
const launch = fn(source,"startHere");
const lock = call(launch,"withLaunchPolicy");
assert.equal(lock.arguments[0].getText(),"remote.config");
const region = lock.arguments[1].body;
const transaction = call(region,"changeSessions");
assert(ts.isAwaitExpression(transaction.parent));
const commit = transaction.arguments[0].body;
const permit = call(region,"gate.end");
assert(permit.pos > transaction.end && permit.parent.parent === region);
assert.equal(permit.arguments[0].text,"go\n");
assert.equal(call(launch,"gate.end"),permit);
assert.equal(variable(commit,"now").getText(),"Date.now()");
assert.equal(variable(commit,"reservation").getText(),"file.answered.find(a => a.id === remote.id)");
assert.equal(variable(commit,"decision").getText(),"authorize(file, request, remote, now, reservation)");
const [missing,decision]=commit.statements.filter(ts.isIfStatement);
assert(ts.isThrowStatement(missing.thenStatement.statements[0]));
assert.equal(decision.expression.getText(),'decision.do !== "start"');
assert(ts.isThrowStatement(decision.thenStatement));
assert(missing.end < decision.pos && decision.end < call(commit,"file.started.push").end);
assert.equal(commit.statements.at(-1).getText(),"delete reservation.launchingPid;");
assert.equal(fn(source,"withLaunchPolicy").statements.length,1);
assert.deepEqual(call(fn(source,"withLaunchPolicy"),"locked").arguments[0].body.statements.map(tight),[
  "requireIdentity(loadStored(), config);",
  'return withLock(join(home(), "remote-sessions.lock"), work);',
]);
const persist = call(fn(source,"changeSessions"),"withLock");
assert.equal(persist.arguments[0].getText(),'join(home(), "started-sessions.lock")');
assert(call(persist,"change").end < call(persist,"writeAtomic").pos);
assert.equal(persist.arguments[1].body.statements.at(-1).getText(),"return result;");
const auth = fn(source,"authorize");
assert.equal(variable(auth,"policy").getText(),"remoteSessions()");
assert.equal(variable(auth,"remote").getText(),"file.started.filter(s => s.from !== null)");
assert.equal(variable(auth,"others").getText(),"file.answered.filter(a => a !== mine)");
assert.equal(variable(auth,"pending").getText(),"others.filter(a => a.launchingPid !== undefined && alive(a.launchingPid)).length");
const facts = Object.fromEntries(call(auth,"decideStart").arguments[0].properties.map(p=>[p.name.getText(),tight(p.initializer)]));
assert.deepEqual(facts,{
  on:"policy.on", modesAllowed:"policy.modes",
  samePerson:"emailOf(asked.from).toLowerCase() === asked.config.email.toLowerCase()",
  otherDevice:'asked.from.split("/")[1] !== asked.config.device && !Object.values(requireIdentity(loadStored(), asked.config).agents) .some(agent => agent.keys?.sign.public === asked.signer.sign)',
  compared:"isMatched(currentPins(), asked.config.email, asked.signer)",
  ageMs:"Number.isFinite(asked.at) ? Math.abs(now - asked.at) : Infinity",
  wantsMode:"request.mode !== null", answered:"others.some(a => a.id === asked.id)",
  running:"pending + remote.filter(s => alive(s.pid)).length",
  startsLastHour:"pending + remote.filter(s => s.at > now - HOUR).length",
});
const launchGuard = {
  "f.on":"s.policy.enabled","f.samePerson":"(q.source.account == s.here.account)",
  "f.otherDevice":"(q.source.machine != s.here.machine && q.source.sign !in s.policy.localSigners)",
  "f.compared":"(q.source in s.policy.compared)","f.ageMs":"Gap(q.stamp,s.log.now)",
  "f.wantsMode":"q.wide","f.modesAllowed":"s.policy.modes","f.answered":"seen",
  "f.running":"(others + |s.log.running|)","f.startsLastHour":"(others + |s.log.recent.Keys|)",
  "!reservation":"(q !in s.log.pending)","reservation.launchingPid":"s.log.pending[q]","process.pid":"pid",
};
const ops = new Map([["!==","!="],["*","*"],["<=","<="],[">=",">="],["&&","&&"],["||","||"]]);
function read(n) {
  const s=n.getText();
  if (Object.hasOwn(launchGuard,s)) return launchGuard[s];
  if (ts.isParenthesizedExpression(n)) return read(n.expression);
  if (ts.isPrefixUnaryExpression(n)&&n.operator===ts.SyntaxKind.ExclamationToken) return "!("+read(n.operand)+")";
  if (ts.isNumericLiteral(n)) return n.text;
  if (ts.isBinaryExpression(n)&&ops.has(n.operatorToken.getText()))
    return "("+read(n.left)+" "+ops.get(n.operatorToken.getText())+" "+read(n.right)+")";
  throw Error("Unmapped launch expression "+s);
}
for (const id of ["REQUEST_FRESH_MS","MOST_RUNNING","MOST_STARTS_AN_HOUR"]) launchGuard[id]=read(variable(source,id));
const checks = [...fn(source,"decideStart").statements];
assert.equal(checks.pop().getText(),'return { do: "start" };');
const translated = checks.map(c=>{
  assert(ts.isIfStatement(c)&&!c.elseStatement&&ts.isReturnStatement(c.thenStatement));
  return "!("+read(c.expression)+")";
}).join(" && ");
console.log("predicate Decision(s: State, q: Request, others: nat, seen: bool) { "+translated+" }");
const intact = "q.destination == s.here && s.policy.intact && ";
console.log("lemma SourceReserve(s: State,q: Request)\n  requires Consistent(s)\n  ensures ("+intact+
  "Decision(s,q,|s.log.pending.Keys|,q in s.log.answered)) <==> Free(s,q)\n{}");
console.log("lemma SourceRelease(s: State,q: Request,pid: nat)\n  ensures ("+intact+"!("+
  read(missing.expression)+") && Decision(s,q,|s.log.pending.Keys-{q}|,false)) <==> CanRelease(s,q,pid)\n{}");

const setup = fn(lib,"withCurrentSetup");
assert.deepEqual(call(setup,"withSetupState").arguments[0].body.statements.map(tight),[
  "requireIdentity(loadStored(), config);","return work();",
]);
assert.equal(call(fn(lib,"withSetupState"),"withLock").arguments[0].getText(),'join(home(), "setup-state.lock")');
assert.equal(call(fn(module("reset"),"finishLocalReset"),"withSetupState").arguments[0].getText(),"forgetSetup");
assert.equal(call(fn(lib,"updateSetupFile"),"withLock").arguments[1].body.getText(),"withCurrentSetup(config, work)");
for (const [file,names] of [["channels",["updateEnds","noteOpened"]],["room-client",["fetchVerifiedRoom","recordRoomWatermark"]],["notices",["updateSession"]]]) {
  const ast = module(file);
  for (const name of names) assert.equal(call(fn(ast,name),"updateSetupFile").arguments[0].getText(),"config");
}
