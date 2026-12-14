// A request atom that came from an honest send has exactly one decoding.
// Allow arbitrary attempted decodings for every other index.
ghost predicate Decodes(t: Trace, i: nat, q: Request) {
  i >= |t| || !t[i].Ask? || t[i].request == q
}

ghost function Presented(l: Line, i: nat): Term {
  var req := Both(RequestFields(i),Mac(Secret(l.secret),RequestFields(i)));
  if l.kind == Encrypted then Box({l.maker.keys.box},req) else req
}

ghost predicate SignedAddress(r: Term, q: Peer) {
  r == Signature(q.keys.sign,Install(q)) ||
  (exists p: Peer, stamp: nat :: r == Signature(q.keys.sign,Rename(p,q,stamp)))
}

lemma AddressOrigin(t: Trace, r: Recipe, q: Peer)
  requires Run(t) && SignedAddress(Learn(t,r),q)
  ensures Statement(t,q)
  ensures q.keys.sign.Local? ==> Genuine(q)
{
  var k := q.keys.sign;
  if k.Local? {
    if Learn(t,r) == Signature(k,Install(q)) {
      SignatureOrigin(t,r,k,Install(q));
    } else {
      var p: Peer, stamp: nat :| Learn(t,r) == Signature(k,Rename(p,q,stamp));
      SignatureOrigin(t,r,k,Rename(p,q,stamp));
    }
    StatementOrigin(t,q);
  }
}

ghost predicate PacketStep(t: Trace, e: Event, r: Recipe) {
  var packet := Learn(t,r);
  if e.PinBeforeSend? then
    LocalPin(t,e.approval) &&
    (exists l: Line, i: nat :: HeldLine(t,e.approval,l) &&
       Decodes(t,i,e.approval.req) && packet == Presented(l,i))
  else if e.Finish? then
    LocalFinish(t,e.approval) && packet == Signature(e.approval.signer.keys.sign,Publish(e.approval))
  else if e.FirstUse? then LocalPlacement(t,e.p,e.peer) && SignedAddress(packet,e.peer)
  else if e.Send? then
    LocalPlacement(t,e.letter.from,e.letter.dest) && SignedAddress(packet,e.letter.dest) &&
    (Matched(t,e.letter.from,e.letter.dest) || FirstUse(e.letter.from,e.letter.dest) in t)
  else if e.Display? then
    LocalDisplay(t,e.letter,e.side,e.reportedEnvelope) && packet == Signature(e.letter.from.keys.sign,Send(e.letter))
  else if e.Launch? then
    LocalLaunch(t,e.letter,e.limits) && packet == Signature(e.letter.from.keys.sign,Send(e.letter))
  else if e.ReadRoom? || e.Notify? then
    LocalReader(t,e.post,e.side,e.localView) && packet == Signature(e.post.writer.self.keys.sign,Broadcast(e.post)) &&
    (e.Notify? ==> CanWake(e.post,e.side,e.wake,e.localView))
  else if e.Adopt? then LocalAdopt(t,e.p,e.history) && DeliveredChain(t,e.history)
  else Enabled(t,e)
}

lemma PacketRefines(t: Trace, e: Event, r: Recipe)
  requires Run(t) && PacketStep(t,e,r)
  ensures Enabled(t,e)
{
  if e.PinBeforeSend? {
    var a := e.approval;
    var l: Line, i: nat :| HeldLine(t,a,l) && Decodes(t,i,a.req) && Learn(t,r) == Presented(l,i);
    if l.kind == Encrypted {
      DeliveredJoinOrigin(t,r,l.maker.keys.box,i,l.secret);
    } else {
      assert Learn(t,Project(r,false)) == Mac(Secret(l.secret),RequestFields(i));
      ProofOrigin(t,Project(r,false),l.secret,i);
      AtStep(t,i);
      assert Ask(t[i].line,t[i].request,t[i].offered,t[i].joinId) in t;
      assert Issued(t,t[i].request);
    }
    assert t[i].request == a.req;
    assert CanPin(t,a);
  } else if e.FirstUse? {
    AddressOrigin(t,r,e.peer);
  } else if e.Send? {
    AddressOrigin(t,r,e.letter.dest);
  } else if e.Adopt? {
    AuthenticateChain(t,e.history);
  } else if e.Finish? {
    DeliveredApprovalOrigin(t,r,e.approval);
  } else if e.Display? || e.Launch? {
    if e.letter.from.keys.sign.Local? {
      SignatureOrigin(t,r,e.letter.from.keys.sign,Send(e.letter));
    }
  } else if e.ReadRoom? || e.Notify? {
    if e.post.writer.self.keys.sign.Local? {
      SignatureOrigin(t,r,e.post.writer.self.keys.sign,Broadcast(e.post));
    }
  }
}

ghost predicate PacketRun(t: Trace, packets: seq<Recipe>) {
  |packets| == |t| && forall i: nat :: i < |t| ==> PacketStep(t[..i],t[i],packets[i])
}

lemma RefineHistory(t: Trace, packets: seq<Recipe>, length: nat)
  requires PacketRun(t,packets) && length <= |t|
  ensures Run(t[..length])
  decreases length
{
  if length == 0 {
    reveal Run();
  } else {
    var i := length - 1;
    RefineHistory(t,packets,i);
    PacketRefines(t[..i],t[i],packets[i]);
    Extend(t[..i],t[i]);
    assert t[..i] + [t[i]] == t[..length];
  }
}

lemma PacketSecurity(t: Trace, packets: seq<Recipe>, i: nat, r: Recipe, n: nat)
  requires PacketRun(t,packets) && i < |t|
  ensures Run(t) && SafeStep(t[..i],t[i])
  ensures Learn(t,r) != Private(Local(n)) && Learn(t,r) != Secret(n)
  ensures ProtectedSend(t[..i],t[i]) && t[i].Ask? ==> Learn(t,r) != RequestFields(i)
  ensures ProtectedSend(t[..i],t[i]) && !t[i].Ask? ==> Learn(t,r) != Content(i)
{
  RefineHistory(t,packets,|t|);
  assert t[..|t|] == t;
  ModelhumSecurity(t,i,r,n);
}
