// Read the two fixed dispatch tables and expand the two bounded route
// expressions. A new kind of expression must get its own translation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { ROOM_ROUTES, SOCKET_PATH, parseRoomRoute } from "../relay/src/core.ts";

function parse(name) {
  const url = new URL("../relay/src/"+name+".ts",import.meta.url);
  const tree = ts.createSourceFile(name+".ts",readFileSync(url,"utf8"),ts.ScriptTarget.Latest,true);
  assert.equal(tree.parseDiagnostics.length,0);
  return tree;
}

function only(tree,match) {
  const hits = [];
  function visit(node) {
    if (match(node)) hits.push(node);
    ts.forEachChild(node,visit);
  }
  visit(tree);
  assert.equal(hits.length,1,match.toString());
  return hits[0];
}

function regular(tree,name) {
  const node = only(tree,n=>ts.isVariableDeclaration(n) && n.name.getText() === name).initializer;
  assert(ts.isRegularExpressionLiteral(node) && node.text.endsWith("/"));
  return new RegExp(node.text.slice(1,-1));
}

function paths(pattern) {
  const raw = pattern.source.replaceAll("[A-Za-z0-9_]+","{id}").replaceAll("\\/","/");
  assert(raw.startsWith("^") && raw.endsWith("$"));
  const results = new Set();
  function expand(text) {
    const m = /\(\?:([^()]+)\)(\?)?/.exec(text);
    if (m) {
      const values = m[1].split("|");
      if (m[2]) values.push("");
      for (const choice of values) expand(text.replace(m[0],choice));
    } else {
      assert(/^(GET|POST) \/v1\/[a-z0-9_{}\/-]+$/.test(text),text);
      assert(pattern.test(text.replaceAll("{id}","x1")),text);
      results.add(text);
    }
  }
  expand(raw.slice(1,-1));
  return results;
}

function fixed(name,fn) {
  const body = only(parse(name),n=>ts.isFunctionDeclaration(n) && n.name.text === fn).body;
  const found = new Set();
  for (const branch of body.statements.filter(ts.isIfStatement)) {
    const text = branch.expression.getText();
    const match = /^method === "([A-Z]+)" && path === "(\/v1\/[^"]+)"$/.exec(text);
    if (match) {
      const op = match[1]+" "+match[2];
      assert(!found.has(op),op);
      found.add(op);
    } else if (text.includes("/v1/")) {
      assert.equal(text,'path.startsWith("/v1/")');
    }
  }
  return found;
}

const directory = fixed("directory","route");
const edge = parse("edge");
const mailbox = paths(regular(edge,"MAILBOX_ROUTES"));
const handled = fixed("mailbox","answer");
const body = only(parse("mailbox"),n=>ts.isFunctionDeclaration(n) && n.name.text === "answer").body;
assert(body.getText().includes('method === "GET" && message && !message[2]'));
assert(body.getText().includes('method === "POST" && message && message[2]'));
assert(edge.getText().includes('request.method === "POST" && path === "/v1/messages"'));
for (const path of ["POST /v1/messages","GET /v1/messages/{id}","POST /v1/messages/{id}/read"]) handled.add(path);
assert.deepEqual(mailbox,handled);

const rooms = paths(ROOM_ROUTES);
const kinds = new Set();
for (const op of rooms) {
  const [method,path] = op.replaceAll("{id}","x1").split(" ");
  const parsed = parseRoomRoute(method,path);
  assert(parsed && !kinds.has(parsed.kind),op);
  kinds.add(parsed.kind);
}
const dispatch = only(parse("room"),n=>ts.isSwitchStatement(n) && n.expression.getText() === "route.kind");
assert.deepEqual(kinds,new Set(dispatch.caseBlock.clauses.filter(ts.isCaseClause).map(c=>c.expression.text)));

const overlap = [...directory].filter(p=>mailbox.has(p));
assert.deepEqual(overlap.sort(),["GET /v1/agents","GET /v1/contacts"]);
const all = new Set([...directory,...mailbox,...rooms,"WS "+SOCKET_PATH]);
assert.equal(all.size,directory.size+mailbox.size+rooms.size+1-overlap.length);
console.log([...all].sort().join("\n"));
