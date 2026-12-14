// The same symbolic labels designate the same bytes in all client records.
// The spelling is supplied only for documents before the relay handles them.
datatype Encoding = Encoding(raw: C.Pair -> M.KeyPair, text: M.Bytes -> M.Bytes,
                             invite: nat -> M.Bytes, join: nat -> M.Bytes, email: nat -> M.Bytes,
                             device: nat -> M.Bytes, agent: nat -> M.Bytes, address: C.Address -> M.Bytes)

ghost function Written(f: Encoding, k: C.Pair): M.KeyPair {
  var raw := f.raw(k);
  M.Pair(f.text(raw.sign),f.text(raw.box))
}

ghost function Entry(f: Encoding, p: C.Peer): M.Agent {
  M.Agent(f.address(p.addr),Written(f,p.keys))
}

ghost predicate RequestOf(f: Encoding, x: M.RequestData, r: C.Request) {
  var p := r.newcomer;
  x.route.invite == f.invite(r.ticket) && x.route.device == f.device(p.addr.device) &&
  x.route.agent == f.agent(p.addr.agent) && x.keys == Written(f,p.keys)
}

ghost predicate RosterOf(f: Encoding, xs: seq<M.Agent>, own: set<C.Peer>) {
  (forall p <- own :: Entry(f,p) in xs) &&
  (forall x <- xs :: exists p <- own :: Entry(f,p) == x)
}

ghost predicate SignedList(f: Encoding, x: M.ApprovalData, a: C.Approval) {
  var p := a.req.newcomer;
  x.join == f.join(a.id) && x.invite == f.invite(a.req.ticket) &&
  x.email == f.email(a.signer.addr.account) && x.device == f.device(p.addr.device) &&
  x.agent == f.agent(p.addr.agent) && x.keys == Written(f,p.keys) &&
  RosterOf(f,x.agents,a.own)
}

ghost predicate Authored(f: Encoding, t: C.Trace, e: C.Event, w: Evidence) {
  if e.Ask? && e.line.kind == C.Encrypted then
    w.Inspect? && w.keys.maker == f.raw(e.line.maker.keys)
  else if e.PinBeforeSend? then
    w.Claim? && var i := w.request.at;
      (i < |t| && t[i].Ask? ==> RequestOf(f,w.request.original,t[i].request))
  else if e.Finish? then
    w.Install? && SignedList(f,w.confirmation.original,w.confirmation.decode(w.confirmation.original))
  else true
}

ghost predicate SourceDocuments(f: Encoding, t: C.Trace, ws: seq<Evidence>) {
  |t| == |ws| && forall i: nat :: i < |t| ==> Authored(f,t[..i],t[i],ws[i])
}

lemma OnlyLine(t: C.Trace, x: C.Line, y: C.Line)
  requires C.Run(t) && C.Invite(x) in t && C.Invite(y) in t && x.secret == y.secret
  ensures x == y
{
  var i := C.Origin(t,C.Invite(x));
  var j := C.Origin(t,C.Invite(y));
  if i < j {
    assert C.UniqueLine(t[..j],y) && t[..j][i] == C.Invite(x);
  } else if j < i {
    assert C.UniqueLine(t[..i],x) && t[..i][j] == C.Invite(y);
  }
}

lemma SentForLine(t: C.Trace, a: C.Approval, r: C.Recipe, x: Submission)
  requires C.Run(t) && AcceptedRequest(t,a,r,x)
  ensures x.at < |t| && t[x.at].Ask? && t[x.at].line == x.line && t[x.at].request == a.req
  ensures x.line.maker.keys == a.signer.keys && x.original == x.received && x.original.route == x.visible
{
  DecodedRequest(t,a,r,x);
  var i := x.at; var l := x.line;
  if l.kind == C.Encrypted {
    C.DeliveredJoinOrigin(t,r,l.maker.keys.box,i,l.secret);
  } else {
    assert C.Learn(t,C.Project(r,false)) == C.Mac(C.Secret(l.secret),C.RequestFields(i));
    C.ProofOrigin(t,C.Project(r,false),l.secret,i);
  }
  C.AtStep(t,i);
  assert C.Invite(t[i].line) in t[..i];
  assert C.Invite(t[i].line) in t;
  OnlyLine(t,l,t[i].line);
}

lemma EarlierApproval(t: C.Trace, a: C.Approval, r: C.Recipe, x: Confirmation)
  returns (pin: nat, pub: nat)
  requires C.Run(t) && AcceptedConfirmation(t,a,r,x)
  ensures pin < pub < |t| && t[pin] == C.PinBeforeSend(a) && t[pub] == C.Publish(a)
  ensures a.signer in a.own && C.Consent(a) in t && C.Genuine(a.req.newcomer) && C.Genuine(a.signer)
  ensures x.original == x.received && x.decode(x.original) == a
{
  DecodedConfirmation(t,a,r,x);
  C.DeliveredApprovalOrigin(t,r,a);
  pub := C.Origin(t,C.Publish(a));
  pin := C.Origin(t[..pub],C.PinBeforeSend(a));
  assert t[pin] == t[..pub][pin];
  C.PinOrigin(t,a);
}

ghost predicate SameEnrollment(sent: M.RequestData, visible: M.Routing, stored: M.ApprovalData) {
  sent.route == visible && stored.invite == visible.invite &&
  stored.device == visible.device && stored.agent == visible.agent &&
  stored.keys.sign == sent.keys.sign && stored.keys.box == sent.keys.box
}

lemma SameDocuments(f: Encoding, t: C.Trace, a: C.Approval, r: C.Recipe, x: Submission, y: Confirmation)
  requires C.Run(t) && AcceptedRequest(t,a,r,x)
  requires Authored(f,t,C.PinBeforeSend(a),Claim(x))
  requires SignedList(f,y.original,a) && M.Serialize(M.ApprovalDoc(y.original)) == M.Serialize(M.ApprovalDoc(y.received))
  requires a.signer in a.own
  ensures SameEnrollment(x.original,x.visible,y.received)
  ensures y.received.agents == y.original.agents && RosterOf(f,y.received.agents,a.own)
  ensures Entry(f,a.signer) in y.received.agents
  ensures y.received.keys == Written(f,a.req.newcomer.keys)
  ensures y.received.join == f.join(a.id) && y.received.email == f.email(a.signer.addr.account)
{
  SentForLine(t,a,r,x);
  assert RequestOf(f,x.original,a.req);
  M.WireAgreement(x.original,x.received,x.visible,y.original,y.received);
}

ghost predicate Joined(f: Encoding, t: C.Trace, ws: seq<Evidence>,
                       ask: nat, pin: nat, pub: nat, done: nat) {
  ask < pin < pub < done < |t| == |ws| && t[done].Finish? &&
  var a := t[done].approval;
  t[pub] == C.Publish(a) && t[pin] == C.PinBeforeSend(a) && t[ask].Ask? &&
  ws[done].Install? && ws[pin].Claim? &&
  var x := ws[pin].request; var y := ws[done].confirmation;
  x.at == ask && t[ask].line == x.line && t[ask].request == a.req &&
  a.signer.keys == t[ask].line.maker.keys &&
  C.Consent(a) in t[..pin] && C.Genuine(a.req.newcomer) && C.Genuine(a.signer) &&
  Persisted(a,ws[done].files) && x.original == x.received && y.original == y.received &&
  SameEnrollment(x.original,x.visible,y.received) && RosterOf(f,y.received.agents,a.own) &&
  y.received.join == f.join(a.id) && y.received.email == f.email(a.signer.addr.account) &&
  y.received.keys == Written(f,a.req.newcomer.keys) && Entry(f,a.signer) in y.received.agents &&
  (t[ask].line.kind == C.Encrypted ==>
    ws[ask].Inspect? && ws[ask].keys.answer == f.raw(a.signer.keys) && t[ask].offered == a.signer.keys)
}

lemma EnrollmentAgreement(f: Encoding, t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>, done: nat)
  returns (ask: nat, pin: nat, pub: nat)
  requires Execution(t,packets,ws) && SourceDocuments(f,t,ws) && done < |t| && t[done].Finish?
  ensures Joined(f,t,ws,ask,pin,pub,done)
{
  Compose(t,packets,ws);
  var a := t[done].approval;
  var prior := t[..done];
  C.Prefix(t,done);
  assert Transition(prior,t[done],packets[done],ws[done]);
  StepSafety(prior,t[done],packets[done],ws[done]);
  var y := ws[done].confirmation;
  pin,pub := EarlierApproval(prior,a,packets[done],y);
  assert t[pin] == prior[pin] && t[pub] == prior[pub];
  C.Prefix(t,pin);
  assert Transition(t[..pin],t[pin],packets[pin],ws[pin]);
  var x := ws[pin].request;
  assert Authored(f,prior,t[done],ws[done]);
  assert Authored(f,t[..pin],t[pin],ws[pin]);
  assert SignedList(f,y.original,a);
  SameDocuments(f,t[..pin],a,packets[pin],x,y);
  SentForLine(t[..pin],a,packets[pin],x);
  ask := x.at;
  assert t[ask] == t[..pin][ask];
  if x.line.kind == C.Encrypted {
    assert Transition(t[..ask],t[ask],packets[ask],ws[ask]);
    assert Authored(f,t[..ask],t[ask],ws[ask]);
    PrintedBinding(ws[ask].keys,x.line,t[ask].offered);
  }
}

lemma EnrollmentSecrecy(f: Encoding, t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>,
                         done: nat, send: nat, r: C.Recipe)
  returns (ask: nat, pin: nat, pub: nat)
  requires Scheduled(t,packets,ws) && SourceDocuments(f,t,ws)
  requires done < send < |t| && t[done].Finish? && t[send].Send?
  requires var a := t[done].approval; var m := t[send].letter;
    (m.from == a.req.newcomer && m.dest in a.own) || (m.from == a.signer && m.dest == a.req.newcomer)
  ensures Joined(f,t,ws,ask,pin,pub,done)
  ensures C.Learn(t,r) != C.Secret(t[done].approval.req.ticket) && C.Learn(t,r) != C.Content(send)
  ensures t[ask].line.kind == C.Encrypted ==> C.Learn(t,r) != C.RequestFields(ask)
{
  ScheduledRun(t,packets,ws);
  ask,pin,pub := EnrollmentAgreement(f,t,packets,ws,done);
  var a := t[done].approval;
  ScheduledSecurity(t,packets,ws,ask,r,a.req.ticket);
  assert t[..send][done] == C.Finish(a);
  C.PairedMessage(t,send,a,r);
}
