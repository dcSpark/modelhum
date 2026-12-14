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
  if (name === "room-client" && process.argv[2] === "--negative") {
    const original = "    sign: config.keys.sign.public,\n    box: config.keys.box.public,\n    at: atOf(Date.now()),";
    assert.equal(code.split(original).length,2);
    code = code.replace(original,original.replace("box: config.keys.box.public","box: config.keys.sign.public"));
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
function project(name,type,obj,bindings,valid=[],unique=[],conditions="") {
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
  output("lemma "+name+"Valid(x: "+type+")\n"+conditions+"  ensures WellFormed("+name+"(x))\n{");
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

function template(call, section, omitLastBreak = false) {
  assert.equal(call.expression.getText(),"Buffer.from");
  const literal = one(call.arguments, section);
  assert(ts.isTemplateExpression(literal));
  const parts = literal.templateSpans;
  for (let i=0; i<parts.length; i++) {
    assert.equal(parts[i].literal.text, omitLastBreak && i+1 === parts.length ? "" : "\n",section);
  }
  return { head: literal.head.text, spans: parts.map(x => x.expression) };
}
const address = template(variable(seal,"statementBytes").body,"address",true);
assert.equal(address.head,"modelhum address v1\n");
assert.deepEqual(address.spans.map(x=>x.getText()),["address","keys.box","at"]);
output("ghost function AddressRows(address: Bytes, box: Bytes, time: Bytes): Rows { [" +
  bytes(address.head.slice(0,-1)) + ",address,box,time] }");
const common = {
  "e.id":"d.id","e.from":"d.sender",'e.re ?? ""':"d.reply","e.at":"d.sent",
  "s.nonce":"d.nonce","s.text":"d.payload",
};
for (const room of [false,true]) {
  const version = room ? "5" : "4";
  const name = room ? "roomEnvelopeBytes" : "envelopeBytes";
  const header = template(variable(seal,name).body,name);
  assert.equal(header.head,"modelhum message v"+version+"\n");
  const signed = variable(seal, room ? "roomSignedBytes" : "signedBytes").body;
  const concat = room ? signed.statements.at(-1).expression : signed;
  assert.equal(concat.expression.getText(),"Buffer.concat");
  const [e,blob] = one(concat.arguments,"concat").elements;
  assert.equal(e.getText(),name+"(e)");
  const content = template(blob,"sealed");
  assert.equal(content.head,"");
  const fields = { ...common,"s.v":bytes(version), ...(room ? {
    "e.room":"d.room","e.membersHash":"d.members","e.fromSign":"d.sign","e.epoch":"d.epoch",
  } : {"e.thread":"d.thread","e.to":"d.recipient","e.toBox":"d.box","s.keyTo":"d.toKey","s.keyFrom":"d.fromKey"}) };
  if (room) {
    const slotLines = content.spans.pop();
    assert.equal(slotLines.expression.name.text,"join");
    assert.equal(one(slotLines.arguments,"join").text,"\n");
    const mapping = slotLines.expression.expression;
    assert.equal(mapping.expression.getText(),"slots.map");
    const line = one(mapping.arguments,"slot").body;
    assert.equal(line.head.text,"");
    assert.deepEqual(line.templateSpans.map(s => [s.expression.getText(),s.literal.text]),[
      ["slot.box",":"],["slot.wrapped",""],
    ]);
    assert.equal(variable(signed,"slots").expression.expression.getText(),"[...s.keys]");
  }
  const entries = [bytes(header.head.slice(0,-1)), ...header.spans.concat(content.spans).map(n => {
    const field = fields[n.getText()];
    assert(field, n.getText());
    return field;
  })];
  const type = room ? "Group" : "Direct";
  output("ghost function "+type+"Rows(d: "+type+"): Rows { ["+entries.join(",")+"] }");
  output("lemma "+type+"Projection(x: "+type+",y: "+type+")\n  requires "+type+"Rows(x) == "+type+"Rows(y)\n  ensures x == y\n{");
  entries.forEach((_, i)=>output("  assert "+type+"Rows(x)["+i+"] == "+type+"Rows(y)["+i+"];"));
  output("}");
}

const docs = [
  ["Approve",approval.get("kind")],
  ...[["Members","MembershipBody"],["Invitation","InviteGrantBody"],["Ask","RoomJoinRequestBody"]].map(([tag,name])=>{
    const shape = one(rooms.statements.filter(n=>ts.isInterfaceDeclaration(n)&&n.name.text===name),name);
    return [tag,one(shape.members.filter(m=>m.name.getText()==="kind"),name+".kind").type.literal];
  }),
];
output("ghost function KindBytes(k: Domain): Bytes { match k");
for (const [name, literal] of docs) {
  assert(ts.isStringLiteral(literal));
  output("  case "+name+" => "+bytes(literal.text));
}
output("}");
output("ghost function KindName(): Bytes { "+bytes("kind")+" }");
for (const n of ["signMembership","signInviteGrant","signRoomJoinRequest"]) {
  assert(fn(rooms,n).getText().includes('Buffer.from(canonical(body), "utf8")'));
}
for (const [functionName,kind] of [["verifyMembershipChain","room-membership"],["verifyInviteGrant","room-invite"],["verifyRoomJoinRequest","room-join-request"]]) {
  assert(fn(rooms,functionName).getText().includes('.kind !== "' + kind + '"'));
}

const roomClient = parse("room-client");
const invitation = record(variable(fn(roomClient,"inviteToRoom"),"grantBody"));
const petition = record(variable(fn(roomClient,"joinRoomWithSeed"),"reqBody"));
project("GrantDoc","RoomInvite",invitation,{
  roomId:"Text(x.room)", "inv.public":"Text(x.token)", me:"Text(x.issuer)",
  "config.keys.sign.public":"Text(x.sign)", "config.email":"Text(x.account)", role:"Text(x.role)",
  maxUses:"Atom(x.uses)", expiresAt:"Atom(x.deadline)", "atOf(Date.now())":"Text(x.issued)",
},[],[],"  requires WellFormed(Atom(x.uses)) && WellFormed(Atom(x.deadline))\n");
project("PetitionDoc","RoomRequest",petition,{
  reqId:"Text(x.id)", roomId:"Text(x.room)", invitePub:"Text(x.token)", me:"Text(x.address)",
  "config.keys.sign.public":"Text(x.sign)", "config.keys.box.public":"Text(x.box)",
  "atOf(Date.now())":"Text(x.issued)",
});
assert.equal(variable(fn(roomClient,"inviteToRoom"),"invite").getText(),"signInviteGrant(grantBody, config.keys)");
assert.equal(variable(fn(roomClient,"joinRoomWithSeed"),"request").getText(),"signRoomJoinRequest(reqBody, config.keys, seed)");
