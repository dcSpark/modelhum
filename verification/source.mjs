// A small, fail-closed TypeScript expression translator. Each dictionary binds
// a particular source expression to one abstract input. No evaluation of JS.
import ts from "typescript";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const negativeTests = new Map([
  ["trust", ["a.sign === b.sign && a.box === b.box", "a.sign === b.sign"]],
  ["start-session", ["if (!f.compared)", "if (false)"]],
]);

function file(name) {
  const path = new URL("../client/src/" + name + ".ts", import.meta.url);
  let code = readFileSync(path, "utf8");
  if (process.argv[2] === "--negative" && negativeTests.has(name)) {
    const [oldText, newText] = negativeTests.get(name);
    assert.equal(code.split(oldText).length, 2, oldText);
    code = code.replace(oldText, newText);
  }
  const ast = ts.createSourceFile(name + ".ts", code, ts.ScriptTarget.Latest, true);
  assert.equal(ast.parseDiagnostics.length, 0);
  return ast;
}

function only(values, label) {
  assert.equal(values.length, 1, label);
  return values[0];
}

function fn(module, name) {
  return only(module.statements.filter(n => ts.isFunctionDeclaration(n) && n.name.text === name), name).body;
}

function variable(scope, name) {
  const defs = scope.statements.filter(ts.isVariableStatement).flatMap(n => [...n.declarationList.declarations]);
  return only(defs.filter(d => d.name.getText() === name), name).initializer;
}

const ops = new Map([["===", "=="], ["!==", "!="], ...["&&","||","<","<=",">=",">","*"].map(s => [s,s])]);

function lower(n, inputs) {
  const text = n.getText();
  if (Object.hasOwn(inputs, text)) return inputs[text];
  if (ts.isParenthesizedExpression(n)) return lower(n.expression, inputs);
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken)
    return "!(" + lower(n.operand, inputs) + ")";
  if (ts.isBinaryExpression(n)) {
    const op = ops.get(n.operatorToken.getText());
    if (op) return "(" + lower(n.left, inputs) + " " + op + " " + lower(n.right, inputs) + ")";
  }
  if (ts.isNumericLiteral(n) && /^[0-9_]+$/.test(text) && Number.isSafeInteger(Number(n.text))) return n.text;
  if (text === "false" || text === "true") return text;
  throw Error("Unmodeled expression in " + n.getSourceFile().fileName + "  " + text);
}

function prove(name, params, actual, spec) {
  console.log("lemma Source" + name + "(" + params + ")\n  ensures (" + actual + ") <==> (" + spec + ")\n{}\n");
}

function boolCheck(name, expression, bindings, spec) {
  const inputs = Object.fromEntries(Object.entries(bindings).map(([name, expr]) => [expr, name]));
  prove(name, Object.keys(bindings).map(s => s + ": bool").join(", "), lower(expression, inputs), spec);
}

const start = file("start-session");
const gates = [...fn(start, "decideStart").statements];
assert.equal(gates.pop().getText(), 'return { do: "start" };');
const facts = {
  "f.on": "on", "f.samePerson": "same", "f.otherDevice": "other", "f.compared": "compared",
  "f.ageMs": "age", "f.wantsMode": "wants", "f.modesAllowed": "modes", "f.answered": "seen",
  "f.running": "running", "f.startsLastHour": "hourly",
};
for (const key of ["REQUEST_FRESH_MS", "MOST_RUNNING", "MOST_STARTS_AN_HOUR"])
  facts[key] = lower(variable(start, key), {});
const startCondition = gates.map(g => {
  assert(ts.isIfStatement(g) && !g.elseStatement && ts.isReturnStatement(g.thenStatement));
  assert.match(g.thenStatement.getText(), /^return \{ do: "(ignore|refuse)"(, why: "[a-z ]+")? \};$/);
  return "!(" + lower(g.expression, facts) + ")";
}).join(" && ");
prove("Start", "on: bool, modes: bool, same: bool, other: bool, compared: bool, age: nat, wants: bool, seen: bool, running: nat, hourly: nat",
  startCondition, "CanStart(on,modes,same,other,compared,age,wants,seen,running,hourly)");

const trust = file("trust");
const join = file("join");
const invites = file("invites");
const rooms = file("room-client");

prove("KeyMatch", "a: Pair, b: Pair", lower(variable(trust, "sameKeys").body, {
  "a.sign": "a.sign", "b.sign": "b.sign", "a.box": "a.box", "b.box": "b.box",
}), "AcceptKeys(a,b)");

const envelope = {};
for (const [field, key] of [["id", "mid"], ["thread", "thread"], ["re", "reply"]]) {
  envelope["says." + field] = "claimed." + key;
  envelope["e." + field] = "signed." + key;
}
for (const [field, key] of [["from", "source"], ["to", "target"]]) {
  envelope["emailOf(says." + field + ")"] = "claimed." + key;
  envelope["emailOf(e." + field + ")"] = "signed." + key;
}
prove("Relabelling", "claimed: Envelope, signed: Envelope",
  lower(variable(fn(trust,"decideOpen"),"relabelled"),envelope), "claimed != signed");

const close = fn(rooms, "assertNotClosedRoom").statements;
assert.equal(close.length, 1);
assert(ts.isIfStatement(close[0]) && !close[0].elseStatement &&
  close[0].thenStatement.statements.length === 1 && ts.isThrowStatement(close[0].thenStatement.statements[0]));
prove("Deadline", "d: Deadline, now: nat", lower(close[0].expression, {
  "current.closesAt !== undefined": "d.AtTime?", "current.closesAt !== null": "d.AtTime?",
  "current.closesAt": "d.at", "Date.now()": "(now as real)",
}), "!CanPost(d,now)");

boolCheck("Link", variable(fn(file("link"), "settleLink"), "fits").body, {
  relayOK: "stored.relay === link.relay", accountOK: "stored.email === answer.email",
  unnamed: "stored.device === undefined", deviceOK: "stored.device === answer.device",
}, "relayOK && accountOK && (unnamed || deviceOK)");

boolCheck("Resume", variable(fn(invites,"joinWithLine"),"same"), {
  pending: "p !== null", relayOK: "p.relay === relay", ticket: "p.invite === line.invite",
  fingerprint: "p.fingerprint === line.fingerprint", agent: "p.agent === asked.agent",
  program: "p.program === asked.program", chosen: "asked.chosen", device: "p.device === asked.device",
}, "pending && relayOK && ticket && fingerprint && agent && program && (chosen ==> device)");

boolCheck("Legacy", variable(fn(invites,"waitingOf"),"legacy"), {
  preUpgrade: "invite.fingerprint === undefined", absent: "j.sealed === undefined",
}, "preUpgrade && absent");

boolCheck("ApprovalBody", variable(fn(join,"checkApproval"),"fits"), {
  objectOK: 'typeof s === "object"', present: "s !== null", kind: 's.kind === "join-approval"',
  version: "s.v === 1", joinId: "s.join === expected.join", ticket: "s.invite === r.invite",
  keyObject: 'typeof s.keys === "object"', keyPresent: "s.keys !== null", pair: "sameKeys(s.keys, r.keys)",
  device: "s.device === r.device", agent: "s.agent === r.agent", email: "text(s.email)",
  address: 'FULL.test(`${s.email}/${s.device}/${s.agent}`)', arrayOK: "Array.isArray(s.agents)",
  entries: "s.agents.every(known)", owner: 's.agents.every((k) => k.address.split("/")[0] === s.email)',
}, "objectOK && present && kind && version && joinId && ticket && keyObject && keyPresent && pair && device && agent && email && address && arrayOK && entries && owner");

const rejects = fn(join,"checkApproval").statements.filter(ts.isIfStatement);
assert.equal(rejects.length, 6);
for (const item of rejects) {
  const branch = ts.isBlock(item.thenStatement) ? only(item.thenStatement.statements, "reject") : item.thenStatement;
  assert(!item.elseStatement && ts.isReturnStatement(branch));
  assert.match(branch.getText(), /^return refuse\("[a-z]+"\);$/);
}
assert.equal(rejects[4].expression.getText(), "!fits");
boolCheck("Fingerprint", rejects[2].expression, { wrong: "fingerprint(maker) !== expected.fingerprint" }, "wrong");
boolCheck("Signature", rejects[3].expression, {
  valid: 'signatureHolds(keys.sign, Buffer.from(statement, "utf8"), signature)',
}, "!valid");
boolCheck("ApprovalList", rejects[5].expression, {
  signer: "agents.some((agent) => sameKeys(agent, maker))",
  duplicateAddress: "new Set(agents.map((a) => a.address)).size !== agents.length",
  duplicateSign: "new Set(agents.map((a) => a.sign)).size !== agents.length",
  duplicateBox: "new Set(agents.map((a) => a.box)).size !== agents.length",
  overlap: 'agents.some((a) => a.address.split("/")[1] === r.device || a.sign === r.keys.sign || a.box === r.keys.box)',
}, "!signer || duplicateAddress || duplicateSign || duplicateBox || overlap");

const seal = file("seal");
for (const [name, domain, layout] of [
  ["envelopeBytes", "modelhum message v4", ["id", "thread", "from", "to", "toBox", 're ?? ""', "at"]],
  ["roomEnvelopeBytes", "modelhum message v5", ["id", "room", "epoch", "membersHash", "from", "fromSign", 're ?? ""', "at"]],
]) {
  const call = variable(seal, name).body;
  assert.equal(call.expression.getText(), "Buffer.from");
  const template = only(call.arguments, name);
  assert.equal(template.head.text, domain + "\n");
  assert.deepEqual(template.templateSpans.map(x => x.literal.text), layout.map(() => "\n"));
  assert.deepEqual(template.templateSpans.map(x => x.expression.getText()), layout.map(key => "e." + key));
}
for (const [name, condition, binding, spec] of [
  ["openMessage", "DirectOpen", {valid: "signedBy(sealed, envelope, senderSign)"}, "!valid"],
  ["openRoomMessage", "RoomOpen", {wrong: "envelope.fromSign !== keyHash(senderSign)", valid: "roomSignedBy(sealed, envelope, senderSign)"}, "wrong || !valid"],
]) {
  const check = fn(seal,name).statements[0];
  assert(ts.isIfStatement(check) && ts.isThrowStatement(check.thenStatement));
  boolCheck(condition, check.expression, binding, spec);
}

// Verify the order of successful writes and the await boundaries that make
// them visible before the next operation. The callees have separate contracts.
function ordered(scope, names) {
  const wanted = names.map(n => n.replace(/^await /, ""));
  const seen = [];
  for (const s of scope.statements) {
    let expr = ts.isExpressionStatement(s) ? s.expression :
      ts.isVariableStatement(s) ? s.declarationList.declarations[0].initializer : undefined;
    if (!expr) continue;
    const waits = ts.isAwaitExpression(expr);
    if (waits) expr = expr.expression;
    if (ts.isCallExpression(expr) && wanted.includes(expr.expression.getText()))
      seen.push((waits ? "await " : "") + expr.expression.getText());
  }
  assert.deepEqual(seen,names);
}
const approve = fn(invites, "approveJoin");
ordered(approve, ["await changeInvites","await noteAnswered","await updatePins","signApproval","await api"]);
const finish = fn(invites, "finish");
ordered(finish, ["forgetPending","checkApproval","await locked"]);
const critical = only(finish.statements.filter(n => ts.isExpressionStatement(n) &&
  ts.isAwaitExpression(n.expression)), "finish lock").expression.expression.arguments[0].body;
ordered(critical, ["updatePinsLocked","await enrollLocked"]);
ordered(fn(file("lib"), "enrollLocked"), ["saveStored"]);

const legacyChoice = variable(fn(invites,"waitingOf"),"inner").expression.expression;
assert(ts.isConditionalExpression(legacyChoice));
assert.deepEqual([legacyChoice.condition.getText(),legacyChoice.whenTrue.getText(),legacyChoice.whenFalse.getText()],
  ["legacy","raw","openJoin(maker.keys, route, j.sealed)"]);
const link = fn(invites, "joinWithLine");
const retry = only(link.statements.filter(n => ts.isIfStatement(n) &&
  n.expression.getText().includes("first.state")), "retry");
boolCheck("Retry", retry.expression, { noPoll: "first === null", lost: 'first.state === "gone"' }, "lost || noPoll");
ordered(retry.thenStatement, ["await fetchInviter","keepPending"]);
assert.equal(retry.thenStatement.statements.at(-1).getText(), "p = await ask(p, line, asked.chosen, maker);");

const place = fn(trust,"place");
const move = only(place.statements.filter(n => ts.isIfStatement(n) && n.expression.getText() === "holder"), "holder");
boolCheck("AddressMove",variable(move.thenStatement,"left"),{
  existsOK: "incumbent !== null", same: "sameKeys(incumbent.keys, holder.keys)",
  owner: "emailOf(incumbent.address) === holder.email", moved: "incumbent.address !== address",
  signed: "statementHolds(incumbent.statement, incumbent.address, holder.keys)",
  currentTime: "incumbent.statement.at >= holder.statedAt",
  conflict: "pins.some((pin) => pin.address === incumbent.address && pin !== holder && pin !== self)",
}, "existsOK && same && owner && moved && signed && currentTime && !conflict");

const compare = only(fn(trust,"decideCompared").statements.filter(ts.isIfStatement), "comparison check");
assert.equal(compare.thenStatement.getText(), "return null;");
boolCheck("RejectChangedComparison", compare.expression, {
  present: "current", supplied: "expected", same: "sameKeys(current.keys, expected)",
}, "!present || (supplied && !same)");

const approvePins = only(fn(join,"pinsOf").statements.filter(ts.isForOfStatement),"signed list");
const push = approvePins.statement.statements.at(-1).expression;
assert.equal(push.expression.getText(), "next.push");
const status = only(push.arguments[0].properties.filter(n => n.name.getText() === "comparison"), "standing").initializer;
assert.equal(status.whenTrue.getText(), '"mismatched"');
assert.equal(status.whenFalse.getText(), '"matched"');
boolCheck("KeepMismatch", status.condition, {blocked: 'had?.comparison === "mismatched"'}, "blocked");

function nested(parent, predicate, name) {
  const matches = [];
  function visit(n) {
    if (predicate(n)) matches.push(n);
    ts.forEachChild(n, visit);
  }
  visit(parent);
  return only(matches, name);
}
const lib = file("lib");
const binding = nested(fn(lib,"settleLocked"), n => ts.isIfStatement(n) &&
  n.expression.getText().includes("me.email !== stored.email"), "bound registration");
assert(ts.isThrowStatement(binding.thenStatement.statements[0]));
boolCheck("Registration", binding.expression, {
  configured: "stored.device", identified: "stored.machine", keyPresent: "agent.keys",
  accountChange: "me.email !== stored.email", deviceChange: "me.device !== stored.device",
  agentChange: "me.agent !== name", machineChange: "me.machine !== stored.machine", legacy: "me.old",
}, "configured && identified && keyPresent && (accountChange || deviceChange || agentChange || machineChange || legacy)");

const app = file("../../app/src/model");
const method = name => nested(app, n => ts.isMethodDeclaration(n) && n.name.getText() === name, name).body;
const changing = method("setUpForSignedIn");
const confirmation = nested(changing,n => ts.isIfStatement(n) && n.expression.getText().includes("checkAccounts"),"confirmation");
const switching = nested(changing,n => ts.isIfStatement(n) && n.expression.getText().includes("forgetThisComputer"),"switch");
assert(ts.isReturnStatement(confirmation.thenStatement) && ts.isReturnStatement(switching.thenStatement));
assert(confirmation.pos < switching.pos);
boolCheck("Confirmation", confirmation.expression, {
  valid: "await this.checkAccounts(expected)", changed: "this.setupConfirmation !== expected",
}, "changed || !valid");
boolCheck("AccountSwitch",switching.expression,{
  completed: 'await this.forgetThisComputer(null, "switch")', changed: "session !== this.session",
}, "changed || !completed");
const remove = method("removeKeptDevices").statements[0];
assert(ts.isReturnStatement(remove.thenStatement));
boolCheck("KeepRemote",remove.expression,{
  other: 'reset.relay !== "kept"', missing: "owner === null",
}, "other || missing");
const reset = file("reset");
const files = variable(reset,"SETUP_STATE").elements.map(n => {
  assert(ts.isStringLiteral(n) && /^[a-z.-]+$/.test(n.text));
  return n.text;
});
const stateFiles = ["config.json","keys.json","invites.json","answered.json","join.json",
  "link.json","room-watermarks.json","channels.json","opened.json","watch.json","active-session","sessions","deleted.json"];
const deletion = nested(fn(reset,"reset"), n => ts.isForOfStatement(n) && n.expression.getText() === "forgot","reset");
assert.equal(deletion.statement.getText(),"rmSync(join(home(), name), { recursive: true, force: true });");
console.log("lemma SourceReset(files: Files, path: string)");
console.log("  requires path in {" + stateFiles.map(f => JSON.stringify(f)).join(",") + "}");
console.log("  ensures path !in AfterReset(files," + JSON.stringify(files) + "," + files.length + ")");
console.log("{ var order := " + JSON.stringify(files) + ";");
for (const f of stateFiles) {
  const index = files.indexOf(f);
  assert.notEqual(index, -1, f);
  console.log("  if path == " + JSON.stringify(f) + " { assert order[" + index + "] == path; assert path in order; }");
}
console.log("  assert path in order; assert order[..|order|] == order; ResetPrefix(files,order,|order|,path); }");

const locks = file("state-lock");
const exited = fn(locks, "ownerExited");
const probe = nested(exited, n => ts.isTryStatement(n), "owner liveness");
assert.equal(probe.tryBlock.statements[0].getText(), "process.kill(pid, 0);");
assert.equal(probe.tryBlock.statements[1].getText(), "return false;");
const gone = only(probe.catchClause.block.statements,"dead owner decision").expression;
prove("OwnerExited","gone: bool",lower(gone,{
  '(error as NodeJS.ErrnoException).code === "ESRCH"':"gone",
}), "CanRecover(gone)");
const recovery = fn(locks,"recover");
const guard = only(recovery.statements.filter(n => ts.isIfStatement(n) &&
  n.thenStatement.getText() === "removeMarker(lock, marker);"),"reclaim");
boolCheck("Reclaim",guard.expression,{
  single: "files.length === 1", tagged: "owner", dead: "ownerExited(Number(owner[1]))",
}, "single && tagged && CanRecover(dead)");
const cleanup = fn(locks,"removeMarker");
assert.equal(cleanup.statements[0].tryBlock.statements[0].getText(),"unlinkSync(join(lock, marker));");
assert.equal(cleanup.statements[1].tryBlock.statements[0].getText(),"rmdirSync(lock);");
const acquire = fn(locks,"acquire");
const publish = nested(acquire,n => ts.isCallExpression(n) && n.expression.getText() === "renameSync","publish");
const stage = nested(acquire,n => ts.isCallExpression(n) && n.expression.getText() === "writeFileSync","stage");
assert(stage.pos < publish.pos && publish.getText() === "renameSync(stage, lock)");
assert.equal(stage.arguments[0].getText(),"join(stage, marker)");
assert(!locks.getText().includes("rmSync("));
for (const name of ["locked","withLock"]) {
  const body = fn(lib,name);
  const release = variable(body,"release");
  assert(ts.isAwaitExpression(release) && release.expression.expression.getText() === "acquire");
  const run = only(body.statements.filter(ts.isTryStatement),name);
  assert(run.pos > release.pos && run.finallyBlock.statements[0].getText() === "release();");
  assert(ts.isAwaitExpression(run.tryBlock.statements.at(-1).expression));
}
assert(!files.some(f => f.endsWith(".lock") || f === "session-locks"));

const sessions = fn(start,"changeSessions");
const cutoff = nested(sessions, n => ts.isVariableDeclaration(n) && n.name.getText() === "kept","retention").initializer;
assert(ts.isBinaryExpression(cutoff) && cutoff.left.getText() === "Date.now()" && cutoff.operatorToken.getText() === "-");
const retention = lower(cutoff.right, {HOUR:lower(variable(start,"HOUR"),{})});
const pruning = nested(sessions,n => ts.isBinaryExpression(n) && n.left.getText() === "file.answered","pruning");
assert.equal(pruning.right.getText(), "file.answered.filter((a) => a.at > kept)");
console.log("lemma SourceRetention() ensures " + retention + " > 600000 {}");

function extractFields(object) {
  if (ts.isParenthesizedExpression(object)) return extractFields(object.expression);
  assert(ts.isObjectLiteralExpression(object));
  const fields = {};
  for (const item of object.properties) {
    assert(ts.isPropertyAssignment(item));
    const name = item.name.getText();
    assert(!Object.hasOwn(fields,name));
    fields[name] = ts.isObjectLiteralExpression(item.initializer)
      ? extractFields(item.initializer) : item.initializer.getText();
  }
  return fields;
}
const route = { invite: "r.invite", machine: "r.machine", device: "r.device", agent: "r.agent" };
assert.deepEqual(extractFields(variable(join,"routeOf").body),route);
assert.deepEqual(extractFields(variable(join,"requestPart").body),{
  ...route, program: "r.program", keys: {sign: "r.keys.sign",box: "r.keys.box"},
});
assert.deepEqual(extractFields(variable(join,"requestOf").body),{
  invite:"line.invite", machine:"ask.machine", device:"ask.device", agent:"ask.agent",
  program:"ask.program", keys:{sign:"mine.sign",box:"mine.box"},
});
assert.equal(variable(join,"proofOf").body.getText(),
  'createHmac("sha256", raw(secret)).update(canonical(requestPart(request))).digest("base64url")');
assert.equal(variable(fn(join,"sealJoin"),"sealed").getText(),
  "hpkeSeal(raw(maker.box), JOIN_INFO, Buffer.from(canonical(route)), padded)");
assert.equal(nested(fn(join,"openJoin"), n => ts.isCallExpression(n) && n.expression.getText() === "hpkeOpen",
  "join decryption").getText(), "hpkeOpen(keys.box, JOIN_INFO, Buffer.from(canonical(routeOf(route))), bytes)");
const checkRoute = nested(fn(invites,"waitingOf"), n => ts.isIfStatement(n) &&
  n.expression.getText().includes("inner.invite"), "join fields");
boolCheck("RequestBody", checkRoute.expression, {
  present: "inner", ticket: "inner.invite !== j.invite", machine: "inner.machine !== j.machine",
  device: "inner.device !== j.device", agent: "inner.agent !== j.agent",
  none: "inner.program === null", word: "word(inner.program)", validKeys: "isPublicKeys(inner.keys)",
  badType: 'typeof inner.proof !== "string"', proof: "/^[A-Za-z0-9_-]{43}$/.test(inner.proof)",
}, "!(present && !ticket && !machine && !device && !agent && (none || word) && validKeys && !badType && proof)");
