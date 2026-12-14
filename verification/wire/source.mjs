import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const parse = name => {
  let code = readFileSync(new URL("../../client/src/" + name + ".ts",import.meta.url),"utf8");
  if (name === "join" && process.argv[2] === "--negative") {
    for (const [from,to] of [["box: r.keys.box","box: r.keys.sign"],["device: join.device,","device: join.agent,"]]) {
      assert.equal(code.split(from).length,2);
      code = code.replace(from,to);
    }
  }
  const source = ts.createSourceFile(name+".ts",code,ts.ScriptTarget.Latest,true);
  assert.equal(source.parseDiagnostics.length,0);
  return source;
};
const one = (xs,name) => { assert.equal(xs.length,1,name); return xs[0]; };
const variable = (body,name) => one(body.statements.filter(ts.isVariableStatement)
  .flatMap(s => [...s.declarationList.declarations]).filter(d => d.name.getText() === name),name).initializer;
const fn = (src,name) => one(src.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name.text === name),name).body;
const bytes = text => JSON.stringify([...Buffer.from(text)]);
const join = parse("join");
const rooms = parse("rooms");
const seal = parse("seal");
const output = s => console.log(s);
function record(value) {
  if (ts.isParenthesizedExpression(value)) return record(value.expression);
  assert(ts.isObjectLiteralExpression(value));
  const fields = new Map();
  for (const item of value.properties) {
    assert(ts.isPropertyAssignment(item) || ts.isShorthandPropertyAssignment(item));
    const key = item.name.getText();
    assert(!fields.has(key));
    fields.set(key,item.initializer ?? item.name);
  }
  return fields;
}

const approval = record(variable(fn(join,"statementFor"),"statement"));
const mapping = approval.get("agents");
assert(ts.isCallExpression(mapping) && mapping.expression.getText() === "agents.map");
const agent = record(one(mapping.arguments,"agent mapper").body);
const request = record(variable(join,"requestPart").body);
const route = record(variable(join,"routeOf").body);
const keys = record(request.get("keys"));
const approvalKeys = record(approval.get("keys"));
assert.deepEqual([...approvalKeys].map(([k,v])=>[k,v.getText()]),[["sign","join.keys.sign"],["box","join.keys.box"]]);

const canonical = fn(join,"canonical").getText();
assert(canonical.includes("value.map(canonical)") && canonical.includes("JSON.stringify(k)") && canonical.includes("canonical(v)"));
assert(canonical.includes("Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))"));
assert.equal(fn(join,"statementFor").statements.at(-1).getText(),"return canonical(statement);");
assert.equal(variable(join,"signApproval").body.getText(),'signWith(keys, Buffer.from(statement, "utf8"))');

// Derive the ordered byte fields from the actual TypeScript constructors.
// Each source expression is lowered to the corresponding normalized input.
function project(name,type,obj,bindings,valid=[],unique=[]) {
  const shape = [];
  for (const key of [...obj.keys()].sort()) {
    const node = obj.get(key);
    let field;
    if (ts.isStringLiteral(node)) field = "Text("+bytes(node.text)+")";
    else if (ts.isNumericLiteral(node)) field = "Atom("+bytes(node.text)+")";
    else if (ts.isObjectLiteralExpression(node) && key === "keys") field = "KeyDoc(x.keys)";
    else if (node === mapping) field = "Array(Roster(x.agents))";
    else {
      field = bindings[node.getText()];
      assert.equal(typeof field,"string",node.getText());
    }
    shape.push("("+bytes(key)+","+field+")");
  }
  const fields = name + "Fields";
  output("ghost function " + fields + "(x: "+type+"): seq<(Bytes,Value)> {\n  [" + shape.join(",\n   ") + "]\n}");
  output("ghost function "+name+"(x: "+type+"): Value { Object(Members("+fields+"(x))) }");
  output("lemma "+name+"Valid(x: "+type+")\n  ensures WellFormed("+name+"(x))\n{");
  valid.forEach(s => output("  " + s));
  output("  var xs := "+fields+"(x);");
  output("  forall pair | pair in xs ensures WellFormed(pair.1) {");
  output("    assert " + shape.map((_,i)=>"pair == xs["+i+"]").join(" || ") + ";");
  output("  }\n  MembersValid(xs);\n}");
  output("lemma "+name+"Unique(x: "+type+", y: "+type+")\n  requires "+name+"(x) == "+name+"(y)\n  ensures x == y\n{");
  output("  IdenticalMembers("+fields+"(x),"+fields+"(y));");
  shape.forEach((_,i)=>output("  assert "+fields+"(x)["+i+"] == "+fields+"(y)["+i+"];"));
  unique.forEach(s=>output("  "+s));
  output("}");
}
project("KeyDoc","KeyPair",keys,{"r.keys.sign":"Text(x.sign)","r.keys.box":"Text(x.box)"});
project("AgentDoc","Agent",agent,{"a.address":"Text(x.address)","a.sign":"Text(x.keys.sign)","a.box":"Text(x.keys.box)"});
const routing = ["invite","machine","device","agent"];
const toBindings = path => Object.fromEntries(routing.map(k=>["r."+k,"Text(x."+path+k+")"]));
project("RouteDoc","Routing",route,toBindings(""));
project("RequestDoc","RequestData",request,{...toBindings("route."),"r.program":"ProgramValue(x.program)"},
  ["KeyDocValid(x.keys);","assert WellFormed(ProgramValue(x.program));"],
  ["KeyDocUnique(x.keys,y.keys);","assert ProgramValue(x.program) == ProgramValue(y.program);"]);
project("ApprovalDoc","ApprovalData",approval,{
  "join.id":"Text(x.join)","join.invite":"Text(x.invite)","email":"Text(x.email)","join.agent":"Text(x.agent)",
  "join.device":"Text(x.device)","approvedAt":"Text(x.approvedAt)",
},["KeyDocValid(x.keys);","RosterValid(x.agents);"],["KeyDocUnique(x.keys,y.keys);","RosterUnique(x.agents,y.agents);"]);

const pq = record(variable(parse("pq"),"PQ_BYTES").expression);
for (const [name,n] of [["SignBytes",pq.get("sigPublic")],["BoxBytes",pq.get("kemPublic")],
                          ["KemBytes",pq.get("kemCiphertext")],["JoinSize",variable(join,"JOIN_BYTES")]]) {
  assert(ts.isNumericLiteral(n));
  output("function "+name+"(): nat { "+n.text+" }");
}
assert.equal(variable(join,"fingerprint").body.getText(),
  'base32(createHash("sha256").update(raw(keys.sign)).update(raw(keys.box)).digest().subarray(0, FINGERPRINT_BYTES))');
assert.equal(variable(join,"FINGERPRINT_BYTES").text,"20");
assert.equal(variable(fn(join,"sealJoin"),"padded").getText(),'Buffer.alloc(JOIN_BYTES, " ")');
assert.equal(variable(join,"JOIN_INFO").getText(),'Buffer.from("modelhum/join-request/v1")');
assert.equal(variable(seal,"KEY_INFO").getText(),'Buffer.from("modelhum message key v2")');
