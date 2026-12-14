// A small, fail-closed TypeScript expression translator. Each dictionary binds
// a particular source expression to one abstract input. No evaluation of JS.
import ts from "typescript";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const negativeTests = [
  ["modelhum", "sender.session !== session", "false"],
  ["modelhum", "picked?.session !== session", "true"],
  ["channels", "sameKeys(end.peerKeys, signer)", "true"],
  ["channels", "!matchedPeer(end, config, signer)", "false"],
  ["modelhum", "sameKeys(end.peerKeys, opened.signer)", "true"],
  ["modelhum", "verifiedRoomTrust(end?.trust, epochEntry.body, config.email, pins)", "true"],
  ["room-client", "req.room !== req.body.room", "false"],
  ["channels", 'return holder ? "held" : notHere;', 'return holder ? "held" : "held";'],
  ["trust", "a.sign === b.sign && a.box === b.box", "a.sign === b.sign"],
  ["start-session", "if (!f.compared)", "if (false)"],
];

function file(name) {
  const path = new URL("../client/src/" + name + ".ts", import.meta.url);
  let code = readFileSync(path, "utf8");
  if (process.argv[2] === "--negative") {
    for (const [target, oldText, newText] of negativeTests) {
      if (name !== target) continue;
      assert.equal(code.split(oldText).length, 2, oldText);
      code = code.replace(oldText, newText);
    }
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

const ops = new Map([["===", "=="], ["!==", "!="], ...["&&","||","<","<=",">=",">","*","+"].map(s => [s,s])]);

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

function decision(name, params, actual, spec) {
  const args = params.split(", ").map(s => s.split(":")[0]);
  console.log("predicate Client" + name + "(" + params + ") { " + actual + " }");
  prove(name, params, "Client" + name + "(" + args.join(", ") + ")", spec);
}

function boolCheck(name, expression, bindings, spec, emit = prove) {
  const inputs = Object.fromEntries(Object.entries(bindings).map(([name, expr]) => [expr, name]));
  emit(name, Object.keys(bindings).map(s => s + ": bool").join(", "), lower(expression, inputs), spec);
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
  machineOK: "stored.machine === machine", unnamed: "stored.device === undefined", deviceOK: "stored.device === answer.device",
}, "relayOK && accountOK && machineOK && (unnamed || deviceOK)");

boolCheck("Resume", variable(fn(invites,"beginJoinLocked"),"same"), {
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
ordered(approve, ["await locked", "await api"]);
const publication = nested(approve, n => ts.isCallExpression(n) && n.expression.getText() === "locked", "approval lock").arguments[0].body;
ordered(publication, ["requireIdentity","keptInvites","statementFor","saveInvitesLocked","noteAnsweredLocked","updatePinsLocked","signApproval"]);
const recheck = only(publication.statements.filter(ts.isIfStatement),"recheck");
assert(ts.isThrowStatement(recheck.thenStatement.statements[0]));
boolCheck("ClaimRefusal", recheck.expression, {
  live: "invite", changed: "invite.secret !== kept.secret", alias: "invite.agent !== kept.agent", keys: "invite.fingerprint !== kept.fingerprint",
  named: "invite.device !== undefined", other: "invite.device !== join.device", expired: "listed.expires < now", pending: "shows(answered(), id)"
}, "!(live && !changed && !alias && !keys && (named ==> !other) && !expired && pending)");
const deadline = fn(invites,"invitationDeadline");
const [never, duration, result] = deadline.statements;
assert.equal(deadline.statements.length,3);
assert(ts.isIfStatement(never) && !never.elseStatement && never.thenStatement.getText() === "return remote;");
assert(ts.isReturnStatement(result) && ts.isConditionalExpression(result.expression));
const args = {"minutes === null":"minutes.Infinite?", "minutes":"minutes.at", "start":"start",
  "remote === null":"remote.Infinite?", "remote":"remote.at", "local":"bound"};
const formula = "(if " + lower(never.expression,args) + " then remote else var bound := " +
  lower(variable(deadline,"local"),args) + "; if " + lower(result.expression.condition,args) + " then Until(bound) else remote)";
assert.equal(result.expression.whenTrue.getText(),"local");
assert.equal(result.expression.whenFalse.getText(),"remote");
console.log("lemma SourceInvitationDeadline(start: nat, minutes: Limit, remote: Limit)\n  ensures " + formula + " == Earlier(Duration(start,minutes),remote)\n{}");
const finish = fn(invites, "finish");
ordered(finish, ["checkApproval","await locked"]);
const critical = variable(finish,"accepted").expression.arguments[0].body;
ordered(critical, ["assertPending","forgetPending","updatePinsLocked","await enrollLocked"]);
const pendingGuard = fn(invites,"ownsPending").statements[0];
assert(ts.isReturnStatement(pendingGuard));
const checks = { present: "saved !== null" };
for (const field of ["relay","invite","fingerprint","machine","device","agent","program","join","keys.sign.public","keys.box.public"]) {
  checks["same" + field.replaceAll(".", "")] = "saved." + field + " === p." + field;
}
boolCheck("OwnPending", pendingGuard.expression, checks, Object.keys(checks).join(" && "));
const owns = fn(invites,"assertPending").statements[0];
assert(ts.isIfStatement(owns) && ts.isThrowStatement(owns.thenStatement.statements[0]));
boolCheck("StaleSetup", owns.expression, { configured:"loadStored()", mine:"ownsPending(pending(), p)" }, "!(mine && !configured)");
const startJoin = variable(fn(invites, "joinWithLine"),"started");
assert.equal(startJoin.getText(),"await locked(() => beginJoinLocked(relay, line, asked))");
ordered(fn(file("lib"), "enrollLocked"), ["saveStored"]);

const legacyChoice = variable(fn(invites,"waitingOf"),"inner").expression.expression;
assert(ts.isConditionalExpression(legacyChoice));
assert.deepEqual([legacyChoice.condition.getText(),legacyChoice.whenTrue.getText(),legacyChoice.whenFalse.getText()],
  ["legacy","raw","openJoin(maker.keys, route, j.sealed)"]);
const link = fn(invites, "beginJoinLocked");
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
const namesMatch = fn(lib,"addressMatches").statements[0];
assert(ts.isReturnStatement(namesMatch));
boolCheck("AddressComponents",namesMatch.expression,{
  account: "reply.email === email", device: "reply.device === device", agent: "reply.agent === agent",
  address: "reply.address === fullAddress({ email, device, agent })", syntax: "FULL_ADDRESS.test(reply.address)",
}, "account && device && agent && address && syntax");

const binding = nested(fn(lib,"settleLocked"), n => ts.isIfStatement(n) &&
  n.expression.getText().startsWith("!addressMatches(me, stored.email"), "bound registration");
assert(ts.isThrowStatement(binding.thenStatement.statements[0]));
boolCheck("Registration", binding.expression, {
  nameOK: "addressMatches(me, stored.email, me.device, name)",
  configured: "stored.device !== undefined", identified: "stored.machine !== undefined",
  keyPresent: "agent.keys !== undefined", hasMachine: "me.machine !== null", noMachine: "me.machine === null",
  notText: 'typeof me.machine !== "string"', wellFormed: "MACHINE_ID.test(me.machine)",
  deviceChange: "me.device !== stored.device", machineChange: "me.machine !== stored.machine", legacy: "me.old",
}, "!nameOK || (hasMachine && (notText || !wellFormed)) || (configured && !legacy && deviceChange) || (identified && hasMachine && machineChange) || (configured && identified && keyPresent && (legacy || noMachine))");
const localBinding = only(fn(lib,"requireIdentity").statements.filter(ts.isIfStatement),"owner guard");
assert(ts.isThrowStatement(localBinding.thenStatement.statements[0]));
boolCheck("LocalOwner",localBinding.expression,{
  present:"stored", otherRelay:"stored.relay !== config.relay", otherEmail:"stored.email !== config.email",
  otherDevice:"stored.device !== config.device", otherMachine:"stored.machine !== config.machine",
  enrolled:"local?.registered", keys:"local.keys", otherToken:"local.token !== config.token",
  matched:"sameRegisteredKeys(publicKeysOf(local.keys), publicKeysOf(config.keys))",
}, "!(present && !otherRelay && !otherEmail && !otherDevice && !otherMachine && enrolled && keys && !otherToken && matched)");
const who = fn(lib,"whoAmI");
const renameCheck = who.statements[1];
assert(ts.isIfStatement(renameCheck) && ts.isThrowStatement(renameCheck.thenStatement.statements[0]));
boolCheck("RemoteRename",renameCheck.expression,{
  local:"addressMatches(me, config.email, me.device, me.agent)", moved:"me.machine !== config.machine", legacy:"me.old",
}, "!(local && !moved && !legacy)");
const renameLock = nested(who,n => ts.isCallExpression(n) && n.expression.getText() === "locked","rename lock").arguments[0].body;
const register = nested(renameLock,n => ts.isCallExpression(n) && n.expression.getText() === "registration","address signer");
assert.deepEqual(register.arguments.map(n => n.getText()),["config.keys","me.address"]);
assert.equal(variable(renameLock,"stored").getText(),"requireIdentity(loadStored(), config)");
assert(register.pos > renameCheck.end && register.pos > variable(renameLock,"stored").end);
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
const stateFiles = ["started-sessions.json","config.json","keys.json","invites.json","answered.json","join.json",
  "link.json","room-watermarks.json","channels.json","opened.json","watch.json","relay-check.json","active-session","sessions","deleted.json"];
const deletion = nested(fn(reset,"forgetSetup"), n => ts.isForOfStatement(n) && n.expression.getText() === "forgot","reset");
const eraseBindings = fn(reset,"forgetSetup");
const intent = nested(eraseBindings,n=>ts.isCallExpression(n)&&n.getText()==="writeAtomic(configPath(), ERASING)","retire setup");
assert.equal(deletion.statement.statements[0].getText(),'if (name !== "config.json") rmSync(join(home(), name), { recursive: true, force: true });');
const finishReset = eraseBindings.statements.at(-2);
assert.equal(finishReset.getText(),"rmSync(configPath(), { force: true });");
assert(intent.end < deletion.pos && deletion.end < finishReset.end);
const resumeReset = fn(reset,"recoverReset");
assert.equal(resumeReset.statements[0].getText(),"if (!interrupted()) return;");
assert.equal(resumeReset.statements[1].expression.expression.arguments[0].body.statements[0].getText(),"if (interrupted()) await finishLocalReset();");
const commandList = fn(file("modelhum"),"main").statements;
assert.equal(commandList[commandList.findIndex(ts.isSwitchStatement)-1].getText(),"await recoverReset();");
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
    assert(ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item));
    const name = item.name.getText();
    assert(!Object.hasOwn(fields,name));
    if (ts.isShorthandPropertyAssignment(item)) {
      assert(!item.objectAssignmentInitializer);
      fields[name] = name;
      continue;
    }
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

// Compose the early exits of place and decideSend with the two successful
// switch arms. The facts describe normalized map lookups for one address.
const send = fn(trust,"decideSend");
const deny = send.statements.filter(ts.isIfStatement);
assert.equal(deny.length,3);
for (const stmt of deny) {
  assert(!stmt.elseStatement && ts.isReturnStatement(stmt.thenStatement));
  assert.equal(stmt.thenStatement.expression.expression.getText(), "refuse");
}
const sendSwitch = send.statements.at(-1);
assert(ts.isSwitchStatement(sendSwitch) && sendSwitch.expression.getText() === "placed.state");
assert.equal(variable(send,"placed").getText(),"place(pins, answer, opts.incumbent)");
assert.deepEqual(sendSwitch.caseBlock.clauses.map(c => c.expression.text),
  ["look up","older","changed","mismatched","first","known"]);
const arms = sendSwitch.caseBlock.clauses;
assert.equal(arms[2].statements.length,0);
for (const i of [0,1,3]) {
  const exit = only(arms[i].statements,"send refusal");
  assert(ts.isReturnStatement(exit) && /^(refuse\(|\{ do: "look up")/.test(exit.expression.getText()));
}
const first = only(arms[4].statements,"first send").expression;
assert(ts.isConditionalExpression(first) && first.whenFalse.expression.getText() === "refuse");
for (const obj of [first.whenTrue,only(arms[5].statements,"known send").expression]) {
  const fields = extractFields(obj);
  assert.equal(fields.do,'"send"');
  assert.equal(fields.to,"answer.address");
  assert.equal(fields.keys,"answer.keys");
}
const placedIfs = place.statements.filter(ts.isIfStatement);
assert.equal(placedIfs.length,4);
assert.equal(placedIfs[0].thenStatement.getText(),'return { state: "older" };');
assert.equal(placedIfs[1].thenStatement.getText(),'return { state: "mismatched" };');
assert.equal(placedIfs[2],move);
assert.equal(placedIfs[3].expression.getText(),"self");
assert(placedIfs[3].thenStatement.getText().startsWith('return { state: "known",'));
assert(place.statements.at(-1).getText().startsWith('return { state: "first",'));
const departure = move.thenStatement.statements.filter(ts.isIfStatement);
assert.equal(departure.length,2);
assert.equal(departure[0].thenStatement.getText(),'return { state: "look up", keys: holder.keys };');
assert.equal(departure[1].thenStatement.getText(),'return { state: "changed" };');
const sendFacts = {
  "reaches(asked, answer.address)": "scope",
  "statementHolds(answer.statement, answer.address, answer.keys)": "authentic",
  "opts.writer": "writer", "sameKeys(opts.writer, answer.keys)": "aligned",
  self: "known", "statement.at < self.statedAt": "older",
  'self?.comparison === "mismatched"': "(known && blocked)",
  holder: "occupied", "incumbent === undefined": "missing",
  left: "moved", "opts.newAgent": "optIn",
};
const fails = checks => checks.map(s => "(" + lower(s.expression,sendFacts) + ")").join(" || ");
const canPlace = "!(" + fails([...deny, ...placedIfs.slice(0,2)]) + ") && !(" +
  lower(move.expression,sendFacts) + " && (" + fails(departure) + ")) && (known || " +
  lower(first.condition,sendFacts) + ")";
prove("SendDecision","scope: bool, authentic: bool, writer: bool, aligned: bool, known: bool, older: bool, blocked: bool, occupied: bool, missing: bool, moved: bool, optIn: bool",
  canPlace, "MayPlace(scope,authentic,!writer || aligned,known,!older,blocked,occupied,!missing && moved,optIn)");

const keysFile = file("keys");
const envelopeOf = fn(keysFile,"envelopeOf");
boolCheck("DirectEnvelope",variable(envelopeOf,"fits"),{
  idText:'typeof e?.id === "string"', idOK:"MESSAGE_ID.test(e.id)",
  threadText:'typeof e.thread === "string"', threadOK:"THREAD_ID.test(e.thread)",
  fromText:'typeof e.from === "string"', fromOK:"FULL_ADDRESS.test(e.from)",
  toText:'typeof e.to === "string"', toOK:"FULL_ADDRESS.test(e.to)",
  box:"isDigest(e.toBox)", noReply:"e.re === null", replyText:'typeof e.re === "string"',
  replyOK:"MESSAGE_ID.test(e.re)", timeText:'typeof e.at === "string"', timeOK:"AT.test(e.at)",
},"idText && idOK && threadText && threadOK && fromText && fromOK && toText && toOK && box && (noReply || (replyText && replyOK)) && timeText && timeOK");
const delivery = fn(keysFile,"receivedOf");
const paths = delivery.statements.filter(ts.isIfStatement);
assert.equal(paths.length,2);
assert.equal(paths[0].expression.getText(), "m.sealed === null");
assert(paths[0].thenStatement.getText().startsWith('return { form: "plain"'));
assert(paths[1].thenStatement.getText().startsWith('return { form: "unknown"'));
assert(delivery.statements.at(-1).getText().startsWith('return { form: "sealed"'));
boolCheck("RejectIllFormed",paths[1].expression, { sealed:"isSealed(m.sealed)", envelope:"envelope" }, "!(sealed && envelope)");

const read = fn(trust,"decideOpen");
const [unknownForm, plainForm, relabel, sender, remembered, ...answerChecks] = read.statements.filter(ts.isIfStatement);
assert.equal(unknownForm.expression.getText(),'m.form === "unknown"');
assert.equal(plainForm.expression.getText(),'m.form === "plain"');
assert.equal(relabel.expression.getText(),"relabelled");
assert.equal(sender.expression.getText(),"!forMe");
assert.equal(remembered.expression.getText(),"pin");
assert.equal(answerChecks.length,4);
const plainChecks = plainForm.thenStatement.statements.filter(ts.isIfStatement);
const fromCheck = only(sender.thenStatement.statements.filter(ts.isIfStatement),"sender signature");
const rememberedCheck = only(remembered.thenStatement.statements.filter(ts.isIfStatement),"remembered status");
for (const check of [unknownForm, relabel, ...plainChecks, fromCheck, rememberedCheck, ...answerChecks]) {
  assert(!check.elseStatement && ts.isReturnStatement(check.thenStatement));
  assert.equal(check.thenStatement.expression.expression.getText(),"hold");
}
const plainFacts = {"opts.plainAllowed":"window", "pins.some((pin) => pin.email === email)":"known"};
prove("LegacyDisplay","window: bool, known: bool",
  plainChecks.map(c => "!(" + lower(c.expression,plainFacts) + ")").join(" && "), "LegacyDisplay(window,known)");

const readFacts = {
  "e.to === me.address":"f.sameAddress", "e.toBox === keyHash(me.keys.box.public)":"f.sameBox",
  "signedBy(sealed, e, mine.sign)":"f.mineSigned", 'pin.comparison === "mismatched"':"f.mismatch",
  answer:"f.hasAnswer", "emailOf(answer.address) !== email":"f.otherAccount",
  "statementHolds(answer.statement, answer.address, answer.keys)":"f.validStatement",
  "signedBy(sealed, e, answer.keys.sign)":"f.answerSigned",
};
assert.equal(variable(read,"pin").getText(),"remembered.find((candidate) => signedBy(sealed, e, candidate.keys.sign))");
assert.equal(variable(read,"placed").getText(),"place(pins, answer, opts.incumbent)");
const openCases = read.statements.at(-1).caseBlock.clauses;
assert.deepEqual(openCases.map(c => c.expression.text),arms.map(c => c.expression.text));
assert.equal(openCases[2].statements.length + openCases[4].statements.length,0);
for (const i of [0,1,3]) {
  const exit = only(openCases[i].statements,"read refusal");
  assert(ts.isReturnStatement(exit) && /^(hold\(|\{ do: "look up")/.test(exit.expression.getText()));
}
for (const [scope,role,key] of [[sender.thenStatement,'"from"',"mine"],[remembered.thenStatement,'"to"',"pin.keys"],[openCases[5],'"to"',"answer.keys"]]) {
  const call = scope.statements.at(-1).expression;
  assert.equal(call.expression.getText(),"open");
  assert.deepEqual(call.arguments.slice(0,2).map(a => a.getText()),[role,key]);
}
const target = lower(variable(read,"forMe"),readFacts);
const validAnswer = answerChecks.map(c => "!(" + lower(c.expression,readFacts) + ")").join(" && ");
prove("OpenDecision","f: ReadFacts",
  "!f.relabelled && f.decrypted && (if " + target + " then (if f.remembered then !(" +
  lower(rememberedCheck.expression,readFacts) + ") else " + validAnswer + " && f.acceptedPlacement) else !(" +
  lower(fromCheck.expression,readFacts) + "))", "ShowsSealed(f)");

const protection = fn(seal,"sealMessage");
const sealing = variable(protection,"unsigned");
const assignments = Object.fromEntries(sealing.properties.map(n => [n.name.getText(),n.initializer.getText()]));
assert.equal(assignments.keyTo, "b64(hpkeSeal(raw(recipientBox), KEY_INFO, aad, key))");
assert.equal(assignments.keyFrom, "b64(hpkeSeal(raw(sender.box.public), KEY_INFO, aad, key))");
assert.equal(variable(protection,"aad").getText(),"envelopeBytes(envelope)");
assert.equal(protection.statements.at(-1).expression.getText(),"{ ...unsigned, signature: signWith(sender, signedBytes(envelope, unsigned)) }");
assert.equal(variable(fn(seal,"sealRoomMessage"),"boxes").getText(),"[...new Set([...recipientBoxes, sender.box.public])]");

assert.deepEqual(files.slice(0,2),["config.json","started-sessions.json"]);
const settings = nested(fn(reset,"forgetSetup"), n => ts.isIfStatement(n) &&
  n.expression.getText() === "remoteSessions().on","reset remote policy");
assert.equal(settings.thenStatement.getText(),'forgot.unshift("remote-sessions.json");');
assert.equal(settings.elseStatement.getText(),"writeAtomic(settings, JSON.stringify({ off: true }));");
const readSetting = fn(start,"remoteSessions").statements.at(-1).expression;
assert.deepEqual(extractFields(readSetting),{on:"raw.off !== true", modes:"raw.modes === true"});
console.log("lemma SourcePolicy(on: bool) ensures (if on then RemotePolicy(true,false) else RemotePolicy(false,false)) == ResetPolicy(!on) {}");

const history = fn(file("conversations"), "conversations");
const historyGuards = history.statements.filter(ts.isIfStatement);
const restricted = historyGuards.find(n => n.expression.getText() === "action !== null");
const actionRejection = only(restricted.thenStatement.statements.filter(n =>
  ts.isIfStatement(n) && n.expression.getText().includes("markedBy()")), "person-only action");
const callerRejection = only(historyGuards.filter(n => n.expression.getText().includes("markedBy()")), "person-only history");
const pipeRejection = only(historyGuards.filter(n => n.expression.getText().includes("stdin.isTTY")), "history input");
const caller = {
  "markedBy() !== null":"marked", "harness() !== null":"harness",
  json:"json", "process.stdin.isTTY":"terminal",
};
for (const stmt of [actionRejection,callerRejection,pipeRejection]) {
  assert(!stmt.elseStatement && ts.isThrowStatement(stmt.thenStatement.statements[0]));
}
prove("HistoryAccess","marked: bool, harness: bool, json: bool, terminal: bool",
  "!(" + lower(callerRejection.expression,caller) + " || " + lower(pipeRejection.expression,caller) + ")",
  "PersonView(marked,harness,json,terminal)");
prove("PutAway","marked: bool, harness: bool",
  "!(" + lower(actionRejection.expression,caller) + ")", "CanPutAway(marked,harness)");
const program = fn(lib,"agentForProgram");
assert.equal(variable(program,"names").getText(),"Object.keys(stored.agents)");
assert.equal(variable(program,"bound").body.getText(),"stored.agents[name]!.for");
const choices = [];
function choiceArms(expr) {
  if (ts.isParenthesizedExpression(expr)) return choiceArms(expr.expression);
  if (ts.isBinaryExpression(expr) && expr.operatorToken.getText() === "??") {
    choiceArms(expr.left);
    choiceArms(expr.right);
  } else if (expr.kind !== ts.SyntaxKind.NullKeyword) {
    assert.equal(expr.expression.getText(),"names.find");
    choices.push(lower(expr.arguments[0].body, {
      "bound(name)":"a.program", "name":"a.name", "program":"p", undefined:"0", "Object.hasOwn(PROGRAMS, name)":"a.reserved",
    }));
  }
}
choiceArms(program.statements.at(-1).expression);
assert.equal(choices.length,3);
const priority = choices.reduceRight((rest, cond, i) => "(if " + cond + " then " + i + " else " + rest + ")", "3");
console.log("lemma SourceAgentPriority(a: LocalAgent, p: nat) requires p > 0 ensures " + priority + " == Rank(a,p) {}");

const requireCode = nested(file("modelhum"), n => ts.isIfStatement(n) &&
  n.expression.getText().includes('flag(args, "key-code") === undefined'),"approval code");
const compareCode = nested(approve, n => ts.isIfStatement(n) &&
  n.expression.getText().includes("digits(seen)"),"key comparison");
assert(ts.isThrowStatement(requireCode.thenStatement.statements[0]));
assert(ts.isThrowStatement(compareCode.thenStatement.statements[0]));
const keyFacts = {
  "atTerminal()":"human", 'flag(args, "key-code") === undefined':"(!supplied)",
  "seen !== undefined":"supplied", "digits(seen) !== digits(keyCode(join.keys))":"(!matches)",
};
prove("ApprovalCode","human: bool, supplied: bool, matches: bool",
  "!(" + lower(requireCode.expression,keyFacts) + " || " + lower(compareCode.expression,keyFacts) + ")",
  "(!supplied && human) || (supplied && matches)");

const links = file("link");
const selection = fn(links,"validSelection");
const [shape, candidates, device, beforeIndex, tokenSet, scan, accepted] = selection.statements;
assert.equal(selection.statements.length,7);
for (const rejection of [shape,device]) {
  assert(ts.isIfStatement(rejection) && !rejection.elseStatement && rejection.thenStatement.getText() === "return false;");
}
boolCheck("LinkShape",shape.expression,{
  other:'answer.state !== "approved"', noMail:'typeof answer.email !== "string"', noName:'typeof answer.name !== "string"',
  noDevice:'typeof answer.device !== "string"', syntax:"AGENT_NAME.test(answer.device)", list:"Array.isArray(answer.agents)",
  empty:"answer.agents.length === 0", extra:"answer.agents.length > link.agents.length",
}, "other || noMail || noName || noDevice || !syntax || !list || empty || extra");
assert.equal(variable(selection,"candidates").getText(),"deviceNames(link.device, link.chosen)");
assert.equal(device.expression.getText(),"!candidates.includes(answer.device)");
assert.equal(variable(selection,"previous").getText(),"-1");
assert.equal(variable(selection,"tokens").getText(),"new Set<string>()");
assert(ts.isForOfStatement(scan) && scan.expression.getText() === "answer.agents");
assert.deepEqual(scan.statement.statements.slice(1).map(n => n.getText()),[
  "const index = link.agents.findIndex(a => a.agent === item.agent);", "if (index <= previous) return false;",
  "previous = index;", "tokens.add(item.token);",
]);
assert.equal(accepted.getText(),"return true;");
const perAgent = scan.statement.statements[0];
assert(ts.isIfStatement(perAgent) && perAgent.thenStatement.getText() === "return false;");
boolCheck("LinkAgent",perAgent.expression,{
  noAgent:'typeof item?.agent !== "string"', syntax:"AGENT_NAME.test(item.agent)", noToken:'typeof item.token !== "string"',
  token:"/^hk_[A-Za-z0-9_-]{43}$/.test(item.token)", seen:"tokens.has(item.token)",
  inconsistent:"item.address !== fullAddress({ email: answer.email, device: answer.device, agent: item.agent })",
  address:"FULL_ADDRESS.test(item.address)",
}, "noAgent || !syntax || noToken || !token || seen || inconsistent || !address");
const checkedLink = fn(links,"settleLink");
const checkedReply = nested(checkedLink, n => ts.isIfStatement(n) && n.expression.getText().startsWith("!validSelection"),"link reply");
assert(ts.isThrowStatement(checkedReply.thenStatement.statements.at(-1)));
assert(checkedReply.end < variable(checkedLink,"joined").pos);
prove("LinkExpiry","valid: bool, now: nat, limit: nat", lower(checkedReply.expression,{
  "validSelection(link, answer)":"valid", "Date.now()":"now", "link.expires":"limit",
}), "!valid || now > limit + 600000");

const actAs = fn(lib,"actingAgent");
assert.equal(variable(actAs,"names").getText(),"Object.keys(stored.agents)");
assert.equal(variable(actAs,"asked").getText(),"process.env.MODELHUM_AGENT?.trim().toLowerCase()");
const named = only(actAs.statements.filter(n => ts.isIfStatement(n) && n.expression.getText() === "asked"),"explicit agent");
assert.equal(named.thenStatement.statements.length,2);
const presence = named.thenStatement.statements[0];
assert.equal(presence.expression.getText(),"!Object.hasOwn(stored.agents, asked)");
assert(ts.isThrowStatement(presence.thenStatement.statements[0]));
assert.equal(named.thenStatement.statements[1].getText(),"return asked;");
assert.deepEqual(actAs.statements.slice(-3).map(s=>s.getText()),[
  "const program = harness();","if (!program) return names.length === 1 ? names[0]! : null;", "return agentForProgram(stored, program);",
]);
assert.equal(variable(lib,"machineAgent").body.getText(),"actingAgent(stored) ?? Object.keys(stored.agents)[0]!");

const expiryGuard = nested(fn(file("channels"),"updateEnds"),n=>ts.isIfStatement(n) &&
  n.expression.getText().includes("end.peerKeys.sign"),"sender retention");
boolCheck("RetainOwn",expiryGuard.expression,{
  knownKey:"end.peerKeys", differentKey:"end.peerKeys.sign !== end.owner",
},"knownKey && differentKey");
assert.equal(expiryGuard.thenStatement.statements[0].getText(),"end.sent = end.sent.filter(id => idTime(id) > oldest);");

const roomShape = only(fn(seal,"isRoomEnvelope").statements.filter(ts.isReturnStatement),"room envelope");
boolCheck("RoomShape",roomShape.expression,{
  idText:'typeof e?.id === "string"', idOK:"MESSAGE_ID.test(e.id)",
  roomText:'typeof e.room === "string"', roomOK:"THREAD_ID.test(e.room)",
  isNumber:'typeof e.epoch === "number"', integral:"Number.isSafeInteger(e.epoch)", nonzero:"e.epoch > 0",
  members:"isDigest(e.membersHash)", sender:"isDigest(e.fromSign)",
  addressText:'typeof e.from === "string"', addressOK:"FULL_ADDRESS.test(e.from)",
  none:"e.re === null", reply:'typeof e.re === "string"', replyOK:"MESSAGE_ID.test(e.re)",
  timeText:'typeof e.at === "string"', timeOK:"AT.test(e.at)",
}, "idText && idOK && roomText && roomOK && isNumber && integral && nonzero && members && sender && addressText && addressOK && (none || (reply && replyOK)) && timeText && timeOK");
const sigGate = variable(seal,"roomSignedBy").body.statements[0];
assert(ts.isIfStatement(sigGate) && sigGate.thenStatement.getText() === "return false;");
boolCheck("RoomSigGate",sigGate.expression,{
  header:"isRoomEnvelope(envelope)", body:"isSealedV5(sealed)"
},"!(header && body)");

const matched = variable(trust,"isMatched").body;
assert.equal(matched.expression.getText(),"pins.some");
boolCheck("MatchedPin",matched.arguments[0].body,{
  owner:"pin.email === email", placed:"pin.address !== null", compared:'pin.comparison === "matched"', pair:"sameKeys(pin.keys, keys)",
}, "owner && placed && compared && pair", decision);

const cli = file("modelhum");
const channelHints = file("channels");
boolCheck("ComparedChannelPeer",variable(channelHints,"matchedPeer").body,{
  known:"end.peerKeys !== undefined", connecting:"signer === undefined",
  same:"sameKeys(end.peerKeys, signer)", compared:"isMatched(currentPins(), config.email, end.peerKeys)",
}, "known && (connecting || same) && compared", decision);
const trustOffer = variable(channelHints,"fullTrustLine").body;
assert(ts.isConditionalExpression(trustOffer) && trustOffer.whenTrue.kind === ts.SyntaxKind.NullKeyword);
assert.equal(trustOffer.whenFalse.getText(),
  'connectLine(end.peer, end.channel, { end: toItself(end, config) ? (end.role ?? "opened") : undefined, fullTrust: true })');
boolCheck("HideTrustOffer",trustOffer.condition,{
  granted:'end.trust === "full"', room:"end.room !== undefined", empty:"end.peer === null",
  ours:"samePerson(end.peer, config)", matched:"matchedPeer(end, config, signer)",
}, "granted || room || empty || !ours || !matched", decision);
const offerOnRead = nested(cli, n=>ts.isVariableDeclaration(n) && n.name.getText()==="offer" &&
  n.initializer?.getText().includes("fullTrustLine"),"offer on read").initializer;
assert(ts.isConditionalExpression(offerOnRead) && offerOnRead.whenFalse.kind === ts.SyntaxKind.NullKeyword);
assert.equal(offerOnRead.whenTrue.getText(),"fullTrustLine(end, config, opened.signer)");
boolCheck("OfferOnRead",offerOnRead.condition,{
  held:"end", signed:'opened.do === "show"', terminal:"atTerminal()",
}, "held && signed && !terminal");
assert.equal(variable(fn(cli,"offerFullTrust"),"line").getText(),"end && fullTrustLine(end, config)");

const directLevel = nested(cli, n=>ts.isVariableDeclaration(n) && n.name.getText()==="trusted" &&
  n.initializer?.getText().includes("opened.signer"),"direct instruction").initializer;
const instructionInputs = {
  'end?.trust !== "full"':"(!granted)", "samePerson(shown.from, config)":"ours",
  'opened.do !== "show"':"(!signed)", "fullTrust(end, config)":"eligible", "end.peerKeys":"bound",
  "sameKeys(end.peerKeys, opened.signer)":"same",
  "isMatched(currentPins(), config.email, opened.signer)":"compared",
};
function permits(expr) {
  if (ts.isConditionalExpression(expr)) {
    return "(if "+lower(expr.condition,instructionInputs)+" then "+permits(expr.whenTrue)+" else "+permits(expr.whenFalse)+")";
  }
  assert(['"normal"','"full"','"unchecked"','null'].includes(expr.getText()));
  return String(expr.getText() === '"full"');
}
decision("DirectInstruction","granted: bool, ours: bool, signed: bool, eligible: bool, bound: bool, same: bool, compared: bool",
  permits(directLevel), "granted && ours && signed && eligible && bound && same && compared");
const grantedRoom = fn(file("rooms"),"verifiedRoomTrust").statements[0].expression;
boolCheck("VerifiedRoster",grantedRoom,{
  consent:"roomFullTrust(localTrust, membership, ownEmail)", checked:"membership.members.every(member => isMatched(pins, ownEmail, member) && roomKeyConflict(pins, member) === null)",
}, "consent && checked", decision);
const groupLevel = nested(cli, n=>ts.isVariableDeclaration(n)&&n.name.getText()==="effectiveFullTrust","group instruction").initializer;
boolCheck("RoomInstruction",groupLevel,{
  current:"verifiedRoomTrust(end?.trust, verified.current, config.email, pins)",
  original:"verifiedRoomTrust(end?.trust, epochEntry.body, config.email, pins)"
}, "current && original", decision);

const ownSeat = fn(rooms,"hasOwnKeys").statements[0];
assert(ts.isReturnStatement(ownSeat));
prove("OwnKeys","applicant: Pair, member: Pair",lower(ownSeat.expression,{
  "member.sign":"member.sign", "member.box":"member.box",
  "config.keys.sign.public":"applicant.sign","config.keys.box.public":"applicant.box",
}),"AcceptKeys(member,applicant)");
const saveSeat = fn(rooms,"saveJoinedEnd");
const rejectSeat = only(saveSeat.statements.filter(n=>ts.isIfStatement(n) &&
  n.expression.getText().includes("memberKey(m)")), "signed seat");
assert(ts.isThrowStatement(rejectSeat.thenStatement.statements[0]));
assert(rejectSeat.end < variable(saveSeat,"seq").pos);
assert.equal(variable(saveSeat,"expected").getText(),"memberKey({ address: fullAddress(config), seat: opts.seat })");
const membershipTest = rejectSeat.expression.operand;
assert.equal(membershipTest.expression.getText(),"verified.current.members.some");
boolCheck("SameSeat",membershipTest.arguments[0].body,{
  exact:"memberKey(m) === expected", pair:"hasOwnKeys(m, config)",
},"exact && pair");
const checkedRequest = fn(rooms,"requestGrant");
assert.equal(checkedRequest.statements[0].thenStatement.getText(),"return undefined;");
boolCheck("SignedRequestId",checkedRequest.statements[0].expression,{
  form:"req?.body", changed:"req.id !== req.body.id", moved:"req.room !== req.body.room",
},"!form || changed || moved");
const certified = checkedRequest.statements[2].expression;
assert.equal(certified.whenTrue.getText(),"grant");
assert.equal(certified.whenFalse.getText(),"undefined");
boolCheck("RequestGrant",certified.condition,{
  found:"grant", signed:"verifyRoomJoinRequest(req, grant)",
},"found && signed");
const signedPetition = fn(file("rooms"),"verifyRoomJoinRequest").statements.at(-1);
boolCheck("BothPetitionSignatures",signedPetition.expression,{
  applicant:"signatureHolds(b.sign, bytes, req.signature)",
  invite:"signatureHolds(grant.body.invitePub, bytes, req.inviteSignature)",
},"applicant && invite");
const applyGate = fn(rooms,"requireLiveGrant").statements[0];
assert(ts.isThrowStatement(applyGate.thenStatement.statements[0]));
prove("GrantTime","now: nat, expires: nat",lower(applyGate.expression,{
  "grant.body.expiresAt":"expires","Date.now()":"now",
}),"!(now < expires)");
for (const [op,call] of [["approveRoomJoin","signMembership"],["joinRoomWithSeed","signMembership"],
                         ["joinRoomWithSeed","signRoomJoinRequest"]]) {
  const signer = nested(fn(rooms,op), n=>ts.isCallExpression(n) && n.expression.getText()===call,op+" "+call);
  const statement = signer.parent.parent.parent;
  const stmts = statement.parent.statements;
  const i = stmts.indexOf(statement);
  assert.equal(stmts[i-1].getText(),"requireLiveGrant(grant);");
  assert.equal(stmts[i-2].getText(),"assertNotClosedRoom(verified.current, roomId);");
}
const ack = fn(rooms,"recordMembership").statements[0];
assert(ts.isThrowStatement(ack.thenStatement.statements[0]));
boolCheck("MembershipReply",ack.expression,{
  wrongRoom:"res.room !== body.room", wrongEpoch:"res.epoch !== body.epoch",
  wrongSize:"res.membersCount !== body.members.length", wrongMode:"res.mode !== body.policy.mode",
  wrongClosure:"res.closesAt !== (body.closesAt ?? null)", integer:"Number.isSafeInteger(res.seq)",
  behind:"res.seq < body.epoch",
},"!(integer && !behind && !wrongRoom && !wrongEpoch && !wrongSize && !wrongMode && !wrongClosure)");

const roomPolicy = file("rooms");
const conflicts = fn(roomPolicy,"roomKeyConflict").statements;
assert.equal(conflicts.length,3);
assert.equal(conflicts[2].expression.getText(),"null");
for (const guard of conflicts.slice(0,2)) {
  assert(ts.isIfStatement(guard) && ts.isReturnStatement(guard.thenStatement.statements[0]));
  assert.equal(guard.expression.expression.getText(),"pins.some");
}
boolCheck("RoomMismatch",conflicts[0].expression.arguments[0].body,{
  mismatch:'p.comparison === "mismatched"', sign:"p.keys.sign === m.sign", box:"p.keys.box === m.box",
}, "mismatch && (sign || box)");
boolCheck("RoomSubstitution",conflicts[1].expression.arguments[0].body,{
  address:"p.address === m.address.toLowerCase()", sign:"p.keys.sign === m.sign", box:"p.keys.box === m.box",
  pair:"sameKeys(p.keys, m)", wrongAccount:"p.email !== emailOf(m.address).toLowerCase()",
}, "(address || sign || box) && (!pair || wrongAccount)");
const opener = fn(roomPolicy,"openMemberMessage");
const openChecks = opener.statements.filter(ts.isIfStatement);
assert.equal(openChecks.length,5);
for (const gate of openChecks) {
  assert(ts.isThrowStatement(gate.thenStatement.statements?.[0] ?? gate.thenStatement));
  assert(!gate.elseStatement);
}
boolCheck("VerifiedEpoch",openChecks[0].expression,{
  shape:"isRoomEnvelope(envelope)", wrongRoom:"envelope.room !== epoch.body.room",
  wrongEpoch:"envelope.epoch !== epoch.body.epoch", changed:"envelope.membersHash !== epoch.membersHash",
},"!shape || wrongRoom || wrongEpoch || changed");
assert.equal(openChecks[1].expression.getText(),"!members.some(m => sameKeys(m, publicKeysOf(reader)))");
assert.equal(openChecks[2].expression.getText(),"!writers.length");
assert.equal(openChecks[3].expression.getText(),"!sender");
assert.equal(openChecks[4].expression.getText(),"conflict");
assert.equal(variable(opener,"conflict").getText(),"roomKeyConflict(pins, sender)");
assert.equal(variable(opener,"sender").getText(),"writers.find(m => m.seat === payload.fromSeat)");
assert.equal(variable(opener,"payload").getText(),"openRoomMessage(sealed, envelope, writers[0]!.sign, reader.box)");
assert.equal(opener.statements.at(-1).getText(),"return { sender, payload };");
const writers = variable(opener,"writers");
assert.equal(writers.expression.getText(),"members.filter");
boolCheck("HistoricalSender",writers.arguments[0].body,{
  sign:"keyHash(m.sign) === envelope.fromSign", address:"m.address.toLowerCase() === envelope.from.toLowerCase()",
},"sign && address");
for (const [module,uses] of [[cli,2],[rooms,1],[file("conversations"),1]]) {
  const calls = [];
  function visit(n) {
    if (ts.isCallExpression(n) && ["openRoomMessage","openMemberMessage"].includes(n.expression.getText()))
      calls.push(n.expression.getText());
    ts.forEachChild(n,visit);
  }
  visit(module);
  assert.deepEqual(calls,Array(uses).fill("openMemberMessage"));
}

const eventLoop = fn(rooms,"syncRoomEvents");
const wakeField = nested(eventLoop,n=>ts.isPropertyAssignment(n)&&n.name.getText()==="wake","wake flag");
const activeEpoch = nested(eventLoop,n=>ts.isVariableDeclaration(n)&&n.name.getText()==="active","current epoch");
const isActive = lower(activeEpoch.initializer,{"event.epoch":"epoch", "verified.current.epoch":"latest"});
prove("CurrentWake","epoch: nat, latest: nat, wake: bool",
  lower(wakeField.initializer,{"active":isActive, "decision.wake":"wake"}),"epoch == latest && wake");
const mark = fn(rooms,"recordRoomWatermark");
const claimPosition = nested(mark,n=>ts.isIfStatement(n)&&n.expression.getText().startsWith("msg.seq <= first"),"position change");
assert(ts.isThrowStatement(claimPosition.thenStatement.statements[0]));
const positionCheck = nested(claimPosition,n=>ts.isConditionalExpression(n),"occupancy");
const known = lower(positionCheck.condition,{"prior === undefined":"!known"});
const occupied = lower(positionCheck.whenTrue,{"occupied.has(msg.seq)":"occupied"});
const moved = lower(positionCheck.whenFalse,{"prior":"prior","msg.seq":"seqno"});
prove("Position","known: bool, occupied: bool, prior: nat, seqno: nat, first: nat",
  lower(claimPosition.expression,{"first":"first","msg.seq":"seqno",
    [positionCheck.getText()]:"(if "+known+" then "+occupied+" else "+moved+")"}),
  "!(seqno > first && (if known then prior == seqno else !occupied))");
const beforeUse = nested(eventLoop,n=>ts.isAwaitExpression(n)&&n.expression.expression?.getText()==="recordRoomWatermark","pin before wake");
assert.equal(beforeUse.parent, eventLoop.statements.at(-2));
assert(ts.isReturnStatement(eventLoop.statements.at(-1)));

// 'ends' is the subsequence selected by the thread and the agent's signing key.
// FindSeat returns its length when Array.find would return undefined.
function checkSight() {
  const channelFile = file("channels");
  const sightBody = fn(channelFile,"sight");
  const sightStatements = [...sightBody.statements];
  assert.equal(sightStatements.length,8);
  assert.equal(variable(channelFile,"ownsEnd").body.getText(), "end.owner === config.keys.sign.public");
  assert.equal(variable(sightBody,"of").getText(),
    "ends.filter((end) => end.channel === message.thread && ownsEnd(end, config))");
  assert.equal(variable(sightBody,"here").getText(),
    "of.find((end) => end.session !== null && end.session === session)");
  const [empty, single, , missing, multi] = sightStatements.slice(3);
  for (const guard of [empty,single,missing]) assert(ts.isIfStatement(guard) && !guard.elseStatement);
  const first = single.thenStatement;
  assert(ts.isBlock(first) && first.statements.length === 4);
  assert.equal(variable(first,"end").getText(),"of[0]!");
  const self = first.statements[2];
  assert(ts.isIfStatement(self) && !self.elseStatement);

  const labels = {
    '"held"':"Held", '"mine"':"Mine", '"hidden"':"Hidden", '"offered"':"Offered", '"open"':"Open",
    'viewer === "person"':"person", "viewer.session":"id", "null":"0", "of.length":"|ends|",
    "end.session":"ends[0].sessionId", "end.sent.includes(message.id)":"ends[0].sent",
    "toItself(end, config)":"ends[0].selfSend", "here":"(index < |ends|)",
    "here.sent.includes(message.id)":"ends[index].sent",
    "notHere":"away", "holder":"holder", "session":"session",
  };
  function sightExpr(expr) {
    if (ts.isConditionalExpression(expr)) {
      return "(if " + lower(expr.condition,labels) + " then " + sightExpr(expr.whenTrue)
        + " else " + sightExpr(expr.whenFalse) + ")";
    }
    return lower(expr,labels);
  }
  function returned(stmt) {
    assert(ts.isReturnStatement(stmt) && stmt.expression);
    return sightExpr(stmt.expression);
  }
  console.log(`lemma SourceSight(ends: seq<Seat>, person: bool, id: nat)
  ensures (
    var session := ${sightExpr(variable(sightBody,"session"))};
    var away := ${sightExpr(variable(sightBody,"notHere"))};
    if ${sightExpr(empty.expression)} then ${returned(empty.thenStatement)}
    else if ${sightExpr(single.expression)} then
      var holder := ${sightExpr(variable(first,"holder"))};
      if ${sightExpr(self.expression)} then ${returned(self.thenStatement)}
      else ${returned(first.statements[3])}
    else
      var index := FindSeat(ends,session);
      if ${sightExpr(missing.expression)} then ${returned(missing.thenStatement)}
      else ${returned(multi)}
    ) == Visibility(ends,person,id)
{}

`);
}
checkSight();

function checkMoves() {
  const connect = fn(cli,"connectToChannel");
  const pick = nested(connect, n=>ts.isVariableDeclaration(n) && n.name.getText()==="picked","selected end");
  assert.equal(pick.initializer.getText(),'pick === "opened" ? own[0] : pick === "joined" ? own[1] : undefined');
  const already = nested(connect, n=>ts.isIfStatement(n) &&
    n.expression.getText().startsWith("own.some((end) => end.session"),"self-channel holder");
  assert(ts.isThrowStatement(already.thenStatement) && !already.elseStatement);
  boolCheck("RejectHeldEnd",already.expression,{
    holds:"own.some((end) => end.session !== null && end.session === session)", different:"picked?.session !== session",
  }, "holds && different", decision);
  const channels = file("channels");
  const body = fn(channels,"checkSeatChanges");
  const outer = only([...body.statements],"check changed row");
  assert(ts.isForOfStatement(outer) && outer.expression.getText() === "ends");
  const [unchanged, inner] = outer.statement.statements;
  assert(ts.isIfStatement(unchanged) && ts.isContinueStatement(unchanged.thenStatement));
  assert.equal(unchanged.expression.getText(),"before.get(end) === end.session");
  assert(ts.isForOfStatement(inner) && inner.expression.getText() === "ends");
  const [skip, reject] = inner.statement.statements;
  assert(ts.isIfStatement(skip) && ts.isContinueStatement(skip.thenStatement));
  assert(ts.isIfStatement(reject) && ts.isThrowStatement(only([...reject.thenStatement.statements],"reject overlap")));
  const inputs = { "other === end":"identical", "other.channel":"y.channel", "end.channel":"x.channel",
    "other.owner":"y.owner", "end.owner":"x.owner", "other.session":"y.sid", "end.session":"x.sid", "null":"0" };
  const condition = "!(" + lower(skip.expression,inputs) + ") && " + lower(reject.expression,inputs);
  prove("Clash","x: Holder, y: Holder, identical: bool",condition,"!identical && Clash(x,y)");
  const writer = nested(fn(channels,"updateEnds"),n=>ts.isCallExpression(n) &&
    n.expression.getText() === "updateSetupFile","channel lock").arguments[2].body;
  ordered(writer,["loadEnds","change","checkSeatChanges","writeAtomic"]);
  assert.equal(variable(writer,"before").getText(), "new Map(ends.map(end => [end, end.session] as const))");
}
checkMoves();

function checkReservation() {
  const entry = file("modelhum");
  const flow = fn(entry,"deliver");
  const retry = nested(flow, ts.isForStatement, "direct send loop").statement;
  const save = nested(retry, n => ts.isIfStatement(n) && n.thenStatement.getText().includes("await reserveSend("),
    "durable send before publication");
  assert.equal(save.expression.getText(), "route.id === undefined");
  assert.equal(save.thenStatement.getText(), 'await reserveSend(config, envelope, decision.keys, route.channel === "join");');
  const post = nested(retry,n=>ts.isCallExpression(n) && n.expression.getText() === "api" &&
    n.arguments[2]?.getText() === '"/v1/messages"', "channel message");
  assert(save.end < post.pos && save.parent === retry);
  const transition = nested(fn(entry,"reserveSend"), n => ts.isCallExpression(n) &&
    n.expression.getText() === "updateEnds", "record sending end");
  assert(ts.isAwaitExpression(transition.parent));
  const record = transition.arguments[1].body;
  const guard = nested(record,n=>ts.isIfStatement(n) && n.expression.getText().startsWith("!sender ||"),
    "recheck the current session");
  assert(ts.isThrowStatement(only([...guard.thenStatement.statements],"refuse stale writer")));
  const translated = lower(guard.expression, {
    "sender":"present", "sender.room":"promoted", "terminal":"person", "sender.session":"saved",
    "session":"sid", "null":"0",
  });
  prove("Sender","present: bool, promoted: bool, person: bool, saved: nat, sid: nat",
    "!(" + translated + ")", "present && !promoted && (person || saved == 0 || saved == sid)");
  const push = nested(record,n=>ts.isCallExpression(n) &&
    n.expression.getText() === "ends.push","opening record");
  const row = extractFields(push.arguments[0]);
  assert.equal(row.sent,"[id]");
  assert.equal(row.peerKeys,"keys");
  assert.equal(row.owner,"config.keys.sign.public");
  assert.equal(row.channel,"thread");
  const remember = nested(record,n=>ts.isCallExpression(n) && n.getText() === "sender.sent.push(id)",
    "remember an outgoing message");
  assert(guard.end < remember.pos);
  const connection = fn(entry,"joinChannel");
  ordered(connection,["await reserveJoin"]);
  const commit = nested(connection,n=>ts.isCallExpression(n) &&
    n.expression.getText() === "deliver","connect send");
  assert.equal(extractFields(commit.arguments[2]).id,"intent.id");
  assert(variable(connection,"intent").end < commit.pos);
}
checkReservation();

function checkGroupAuthority() {
  const verify = fn(roomPolicy,"verifyInviteGrant");
  const issuer = variable(verify,"issuerEntries");
  assert.equal(issuer.expression.getText(),"atMembership.members.filter");
  boolCheck("Issuer",issuer.arguments[0].body,{
    signer:"m.sign === b.bySign", address:"m.address.toLowerCase() === b.by.toLowerCase()",
  },"signer && address");
  const gate = nested(verify, n=>ts.isIfStatement(n) && n.expression.getText().includes("b.autoEmail.toLowerCase()"),
    "grant email scope");
  boolCheck("GrantEmail",gate.expression,{
    hasEmail:'b.autoEmail !== ""', different:'b.autoEmail.toLowerCase() !== emailOf(b.by).toLowerCase()',
  },"hasEmail && different");
  assert.equal(gate.thenStatement.getText(),"return false;");
  const policy = nested(verify,n=>ts.isIfStatement(n) &&
    n.expression.getText() === 'atMembership.policy.whoCanInvite === "admins"',"invite policy");
  assert.equal(policy.elseStatement.expression.getText(),'atMembership.policy.whoCanInvite === "any_member"');
  const rules = [policy.thenStatement,policy.elseStatement.thenStatement].map(branch=>{
    const test = only([...branch.statements],"reject role");
    assert.equal(test.thenStatement.getText(),"return false;");
    return lower(test.expression,{"isAdmin":"admin",'b.role !== "member"':"!member"});
  });
  prove("IssuerRole","openGate: bool, admin: bool, member: bool",
    "!(if openGate then " + rules[1] + " else " + rules[0] + ")", "admin || (openGate && member)");
  assert.equal(verify.statements.at(-1).getText(),
    'return signatureHolds(b.bySign, Buffer.from(canonical(b), "utf8"), grant.signature);');
  const check = fn(roomPolicy,"verifyMembershipChain");
  const permission = nested(check,n=>ts.isVariableDeclaration(n) && n.name.getText() === "allowed","close authority");
  prove("CloseAuthority","admin: bool, member: bool, seats: nat",lower(permission.initializer,{
    "isAdminSign(prior.members, body.actorSign)":"admin", "isMemberSign(prior.members, body.actorSign)":"member",
    "prior.members.length":"seats",
  }),"admin || (seats <= 2 && member)");
  const admission = fn(rooms,"approveRoomJoin");
  const assigned = nested(admission,n=>ts.isVariableDeclaration(n) && n.name.getText() === "added","selected seat");
  assert.deepEqual(assigned.initializer.properties.map(n=>n.getText()),[
    "address: req.body.address","sign: req.body.sign","box: req.body.box","role: grant.body.role",
    "introducedBy: me","...(req.body.seat ? { seat: req.body.seat } : {})",
  ]);
  const entry = assigned.parent.parent.parent;
  assert.equal(variable(entry,"req").getText(),"requests.find((r) => r.id === reqId)");
  assert.equal(variable(entry,"grant").getText(),"requestGrant(verified, req)");
  assert.equal(variable(entry,"membership").getText(),"signMembership(body, config.keys)");
  const inputs = variable(entry,"body").properties.map(n=>n.getText());
  assert(inputs.includes("members: sortMembers([...verified.current.members, added])"));
  assert(inputs.includes("prevHash: verified.hash"));
  assert(inputs.includes("epoch: verified.current.epoch + 1"));
  assert.equal(fn(rooms,"isAdminOf").statements[0].getText(),
    'return current.members.some((m) => hasOwnKeys(m, config) && m.role === "admin");');
}
checkGroupAuthority();

function checkCodeDisplay() {
  const code = nested(fn(invites,"listJoins"), n=>ts.isPropertyAssignment(n) &&
    n.name.getText() === "keyCode","invitation key code").initializer;
  assert(ts.isConditionalExpression(code));
  assert.equal(code.whenTrue.getText(),"keyCode(request.keys)");
  assert.equal(code.whenFalse.getText(),"null");
  boolCheck("ListedCode",code.condition,{known:"request",person:"atTerminal()"},"known && person");
  const warning = compareCode.thenStatement.statements[0].expression.arguments[1];
  assert(ts.isConditionalExpression(warning) && warning.condition.getText() === "atTerminal()");
  assert(ts.isTemplateExpression(warning.whenFalse));
  assert.deepEqual(warning.whenFalse.templateSpans.map(s=>s.expression.getText()),["id"]);
  assert.equal(variable(file("channels"),"atTerminal").body.getText(),
    "harness() === null && markedBy() === null");
}
checkCodeDisplay();
