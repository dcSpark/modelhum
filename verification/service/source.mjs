import ts from "typescript";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function source(name) {
  let code = readFileSync(new URL("../../"+name+".ts",import.meta.url),"utf8");
  if (name === "relay/src/core" && process.argv[2] === "--negative") {
    const checked = "caller.target === target && ";
    assert.equal(code.split(checked).length,2);
    code = code.replace(checked,"");
  }
  if (name === "relay/src/mailbox" && process.argv[2] === "--negative") {
    assert.equal(code.split("done: found === 0").length,2);
    code = code.replace("done: found === 0","done: found >= 0");
  }
  const file = ts.createSourceFile(name,code,ts.ScriptTarget.Latest,true);
  assert.equal(file.parseDiagnostics.length,0);
  return file;
}
function find(start,predicate) {
  const nodes = [];
  function visit(n) {
    if (predicate(n)) nodes.push(n);
    ts.forEachChild(n,visit);
  }
  visit(start);
  assert.equal(nodes.length,1,predicate.toString()+" in "+start.getSourceFile().fileName);
  return nodes[0];
}
const variable = (tree,id) => find(tree,n=>ts.isVariableDeclaration(n)&&!!n.initializer&&n.name.getText()===id).initializer;
const fn = (tree,id) => find(tree,n=>ts.isFunctionDeclaration(n)&&n.name.text===id).body;
const condition = (tree,prefix) => find(tree,n=>ts.isIfStatement(n)&&n.expression.getText().startsWith(prefix));
const tight = n => n.getText().replace(/\s+/g," ");
const ops = new Map([["===","=="],["!==","!="],["&&","&&"],["||","||"],[">",">"],[">=",">="],["<=","<="],["*","*"],["/","/"]]);
function lower(n,values) {
  const text = n.getText();
  if (Object.hasOwn(values,text)) return values[text];
  if (ts.isParenthesizedExpression(n)) return lower(n.expression,values);
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) return "!("+lower(n.operand,values)+")";
  if (ts.isNumericLiteral(n)) return n.text;
  if (ts.isBinaryExpression(n)) {
    const op = ops.get(n.operatorToken.getText());
    assert(op,text);
    return "("+lower(n.left,values)+" "+op+" "+lower(n.right,values)+")";
  }
  throw Error("Unmapped service expression "+text);
}
function prove(title,argumentsText,claim) {
  console.log("lemma Source"+title+"("+argumentsText+")\n  ensures "+claim+"\n{}");
}

const core = source("relay/src/core");
const queue = fn(core,"outboxOn");
const drain = fn(queue,"drained");
const checked = variable(drain,"stillQueued").arguments[0].body;
assert.equal(checked.statements.length,4);
const [check,target,remove,done] = checked.statements;
assert.equal(check.thenStatement.getText(),"return false;");
assert.equal(check.expression.getText(),
  'sql.all<{ call: string }>("SELECT call FROM outbox WHERE owner = ? AND target = ? AND seq = ?", owner, target, entry.seq)[0]?.call !== row.call');
assert.equal(tight(target),"carrier.settle(owner, entry, answer);");
assert.equal(remove.getText(),'sql.run("DELETE FROM outbox WHERE owner = ? AND target = ? AND seq = ?", owner, target, entry.seq);');
assert.equal(done.getText(),"return true;");
assert.equal(condition(drain,"stillQueued").thenStatement.statements[0].expression.getText(),"awaited.get(entry.seq) ?? []");
const responds = condition(drain,"caller.owner");
assert.equal(responds.thenStatement.getText(),"caller.answered({ answer });");
const match = lower(responds.expression,{
  "caller.owner":"a.call.route.owner","caller.target":"a.call.route.target","caller.call":"a.call.body",
  owner:"b.call.route.owner",target:"b.call.route.target","row.call":"b.call.body",
});
prove("Reply","a: Job, b: Job","(a.slot == b.slot && "+match+") <==> Addressed(a,b)");
assert.match(variable(queue,"caller").getText(),/^\{ owner, target: entry.target, call: JSON.stringify\(entry.call\),/);
const route = variable(queue,"key");
assert.equal(route.head.text,"");
assert.deepEqual(route.templateSpans.map(x=>[x.expression.getText(),x.literal.text]),[["owner"," "],["target",""]]);
assert.equal(condition(queue,"(unanswered.get").expression.getText(),"(unanswered.get(key) ?? 0) !== unansweredBefore");

const directory = source("relay/src/directory");
const mailbox = source("relay/src/mailbox");
const socket = source("relay/src/websocket");
const inbox = source("client/src/inbox");
const lib = source("client/src/lib");
const day = lower(variable(core,"DAY"),{});
const hour = lower(variable(core,"CLEANUP_INTERVAL_MS"),{DAY:day});
const attempts = lower(variable(directory,"OWN_COPY_TRIES"),{});
const deadline = lower(variable(core,"CALL_DEADLINE_MS"),{});
const frame = lower(variable(socket,"LARGEST_FRAME"),{});
const queued = lower(variable(socket,"LARGEST_UNSENT"),{});
prove("ServiceConstants","",[day+" == 86400000",hour+" == 3600000",attempts+" == 3",deadline+" == 15000",
  frame+" == 4096",queued+" == 65536"].join(" && "));
assert.equal(condition(mailbox,"before && before.version").thenStatement.getText(),"return;");
prove("CopyOrder","prior: Copy, next: Copy",
  lower(condition(mailbox,"before && before.version").expression,{
    before:"true","before.version":"prior.version","copy.version":"next.version",
  })+" <==> Replace(prior,next) == prior");
const pending = fn(mailbox,"acceptanceOnItsWay").statements.at(-1).expression;
assert.equal(pending.expression.getText(),"known.copy.outgoing.some");
prove("Contact","sender: nat, target: nat, stamp: nat, accepted: nat",
  lower(pending.arguments[0].body,{"request.email":"target",sender:"sender","request.at":"stamp",contactSince:"accepted"})+
  " <==> InTransit(map[target:=stamp],sender,accepted,true)");

const ws = variable(fn(inbox,"openSocket"),"ws");
const [url,options] = ws.arguments;
assert.equal(url.head.text,"");
assert.deepEqual(url.templateSpans.map(p=>[p.expression.getText(),p.literal.text]),
  [['relay.replace(/^http/, "ws")',"/v1/inbox/socket"]]);
assert.equal(options.getText(),"{ headers: relayHeaders(token, accountIdFor(relay, token)) }");
assert.match(variable(lib,"relayHeaders").body.getText(),/authorization: .Bearer \$\{token\}/);
const onMessage = find(fn(inbox,"openSocket"),n=>ts.isBinaryExpression(n)&&n.left.getText()==="ws.onmessage");
assert.deepEqual(onMessage.right.body.statements.map(n=>n.getText()),[
  "heardAt = Date.now();","const state = stateOf(event.data);","if (!state) return;",
  "socket.latest = state;","socket.latestUnlisted = true;","wake();",
]);
const end = lower(variable(inbox,"listsOnce").body,{
  'end.kind === "unfinished"':"e.Unfinished?",'end.kind === "closed"':"e.Closed?",
  'end.kind === "silent"':"e.Silent?",gotState:"hasState","end.code":"e.code",
  "SOCKET_REFUSED":lower(variable(inbox,"SOCKET_REFUSED"),{}),
  "NO_CLOSE_CODE.includes(end.code)":"(e.code in {1005,1006})",
});
assert.equal(variable(inbox,"NO_CLOSE_CODE").getText(),"[1005, 1006]");
prove("ListAfterClose","e: Ending, hasState: bool",end+" <==> ListOnEnd(e,hasState)");
const change = variable(inbox,"unlistedChange").body;
prove("Relist","revision: nat, last: nat, asks: nat, requests: nat, pending: bool",
  lower(change,{"open.latestUnlisted":"pending","open.latest !== null":"true",
    "open.latest.revision":"last","seen.revision":"revision","open.latest.requests":"asks","seen.requests":"requests"})+
    " <==> Listing(Watch(Hint(last,asks),0,pending,1000),Hint(revision,requests))");

const sendCopy = fn(directory,"sendCopy");
const waitCopy = find(sendCopy,ts.isTryStatement);
assert.deepEqual(sendCopy.statements.slice(0,3).map(tight),[
  "const sent = mailboxes.of(target).copy(copy);",
  "const calls = copying.get(target) ?? new Set();",
  "copying.set(target, calls.add(sent));",
]);
assert.equal(tight(waitCopy.tryBlock),"{ await sent; }");
assert.equal(tight(waitCopy.finallyBlock.statements[0]),"calls.delete(sent);");
assert.deepEqual(fn(directory,"forgetMailbox").statements.map(tight),[
  "await Promise.allSettled(copying.get(target) ?? []);",
  "while (!(await mailboxes.of(target).forget()));",
]);
const erase = fn(mailbox,"forgetSome");
assert.equal(erase.statements[0].getText(),'sql.run("DELETE FROM copies WHERE owner = ?", owner);');
assert.equal(erase.statements[1].getText(),"parsed.delete(owner);");
assert.equal(erase.getText().split('LIMIT ${FORGET_ROWS}').length,5);
const answer = find(erase.statements.at(-1),n=>ts.isPropertyAssignment(n)&&n.name.getText()==="done");
const doneWhen = lower(answer.initializer,{found:"Total(s.rows)"});
prove("ForgetAnswer","s: MailboxState","(Ready(s) && "+doneWhen+") <==> ReportsDone(s)");
const size = lower(variable(mailbox,"FORGET_ROWS"),{});
prove("ForgetBatchSize","n: nat","Left(n) == (if n <= "+size+" then 0 else n-"+size+")");
