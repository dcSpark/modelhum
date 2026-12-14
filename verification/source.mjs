// A small, fail-closed TypeScript expression translator. Each dictionary binds
// a particular source expression to one abstract input. No evaluation of JS.
import ts from "typescript";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function file(name) {
  const path = new URL("../client/src/" + name + ".ts", import.meta.url);
  const ast = ts.createSourceFile(name + ".ts", readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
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
