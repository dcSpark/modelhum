// The transcript and ledger come from the core witnesses. These steps
// exercise the extra gates on the same actions with the same key labels.
lemma ExerciseLaunch(t: C.Trace, e: C.Event, r: C.Recipe) returns (w: Evidence)
  requires e == C.Launch(C.Letter(7,1,C.ExamplePeer(2),C.ExamplePeer(1),0,100,C.Start(1,2,false,3),8),
                         C.Limits(true,false,0,0,101))
  requires C.PacketStep(t,e,r)
  ensures Transition(t,e,r,w) && w.Launch?
  ensures W.PairOf(Agent(e.letter.from)) in w.gate.owned
  ensures |w.gate.decisions| == 1 && w.gate.decisions[0].FromLine?
  ensures w.gate.host.log.answered.Keys == {StartRequest(e.letter)}
{
  var m := e.letter;
  var here := Agent(m.dest);
  var sender := Agent(m.from);
  var q := StartRequest(m);
  var pair := W.PairOf(sender);
  var decision := W.FromLine(sender,W.Ticket(pair,false),W.Consent(true,W.Absent,true));
  var log := [decision];
  var code := W.ExampleCode;
  var acquired := W.Acquired(code,log);
  assert W.Acquired(code,[]) == W.InitialPins();
  assert acquired == W.Acquire(W.InitialPins(),code,decision);
  assert acquired.compared == {sender} && !acquired.wide;
  assert W.Evidence(code,{pair},decision) && W.Feasible(decision,{pair});
  assert W.Admissible(code,{pair},{pair},log);
  var base := W.State(here,{},W.Control(true,false,true,acquired.compared,{here.sign}),W.Clear(101));
  assert W.Consistent(base);
  assert W.Free(base,q);
  W.Change(base,W.Reserve(q,8));
  var s := W.Apply(base,W.Reserve(q,8));
  var gate := LaunchState(s,8,log,{pair},{pair},code);
  assert W.Mine(s.log,q,8);
  assert C.LocalLaunch(t,m,e.limits);
  assert C.Matched(t,m.dest,m.from);
  forall i: nat | i < |t| && t[i].Launch? && t[i].letter.dest.keys == m.dest.keys && t[i].letter.id == m.id
    ensures q in s.log.committed
  {
    assert exists j: nat :: j < |t| && t[j].Launch? && t[j].letter.dest.keys == m.dest.keys && t[j].letter.id == m.id;
    assert false;
  }
  assert Watches(t,m,e.limits,gate);
  assert W.CanRelease(s,q,8);
  W.SourceRelease(s,q,8);
  assert ExecutedLaunch(t,m,e.limits,gate);
  var raw := M.Direct([7],[1],[2],[1],[1],[],[1],[2],[8],[4],[5]);
  var packet := SealedLetter(raw,raw,k => m);
  assert M.LinesOk(M.DirectRows(raw));
  assert AcceptedLetter(t,m,r,packet);
  w := Launch(packet,gate);
}

ghost function ExampleEncoding(): Encoding {
  Encoding((k: C.Pair) => M.Pair(seq(M.SignBytes(),i => k.sign.serial),seq(M.BoxBytes(),i => k.box.serial+1)),
    (xs: M.Bytes) => xs[..(if |xs| == 0 then 0 else 1)], n => [n], n => [n], n => [n], n => [n], n => [n], (a: C.Address) => [a.device])
}

lemma ExerciseLookup(t: C.Trace, e: C.Event, r: C.Recipe) returns (w: Evidence)
  requires e.Ask? && C.PacketStep(t,e,r)
  ensures Transition(t,e,r,w) && Authored(ExampleEncoding(),t,e,w)
{
  if e.line.kind == C.Legacy {
    w := LocalInput;
  } else {
    var pair := ExampleEncoding().raw(e.line.maker.keys);
    var hash := seq(32,i=>3);
    var info := Lookup(pair,pair,x => hash,k => e.line.maker.keys);
    forall b <- hash ensures b < 256 {
      var j :| 0 <= j < |hash| && hash[j] == b;
    }
    assert ComputationalBinding(info);
    assert MatchesLine(info,e.line,e.offered);
    w := Inspect(info);
  }
}

lemma ExerciseTarget(t: C.Trace, e: C.Event, r: C.Recipe) returns (w: Evidence)
  requires e.Send? && C.PacketStep(t,e,r)
  requires |t| > 0 && t[0] == C.Install(e.letter.dest) && r == C.Published(0)
  ensures Transition(t,e,r,w)
{
  var peer := e.letter.dest;
  var named := C.Assertion(peer,0,r);
  var book := map[peer.keys:=C.PinRecord(peer.addr,true,C.Compared,0)];
  var target := Destination(book,peer.addr,3,named,C.NoneFound,C.Contact,false);
  assert C.Certificate(t,named);
  assert C.DistinctNames(book);
  assert !(exists k <- book.Keys :: C.Occupant(book,peer,k));
  assert C.AuthorizedSend(t,book,peer.addr,3,named,C.NoneFound,C.Contact,false);
  w := DestinationCheck(target);
}

lemma ExercisePair(t: C.Trace, packets: seq<C.Recipe>)
  returns (claim: Evidence, install: Evidence)
  requires C.PacketRun(t,packets) && |t| == 10 && t[3].Ask? && t[7].Finish?
  requires t[5] == C.PinBeforeSend(t[7].approval) && t[7].approval.req == t[3].request
  requires C.Learn(t[..5],packets[5]) == C.Presented(t[3].line,3)
  requires C.HeldLine(t[..5],t[7].approval,t[3].line)
  requires t[7].approval.id == 3 && t[7].approval.own == {C.ExamplePeer(1)}
  requires t[7].approval.signer == C.ExamplePeer(1) && t[7].approval.req == C.Request(42,C.ExamplePeer(2))
  ensures Authored(ExampleEncoding(),t[..5],t[5],claim) && Authored(ExampleEncoding(),t[..7],t[7],install)
  ensures Transition(t[..5],t[5],packets[5],claim) && Transition(t[..7],t[7],packets[7],install)
{
  C.RefineHistory(t,packets,5);
  C.RefineHistory(t,packets,7);
  var a := t[7].approval;
  var f := ExampleEncoding();
  var p := Written(f,a.req.newcomer.keys);
  var route := M.Route([42],[9],[2],[1]);
  var req := M.Request(route,M.Unset,p);
  var answer := M.Approved([3],[42],[1],[2],[1],p,[1],[Entry(f,a.signer)]);
  var submit := Submission(t[3].line,3,req,req,route,x => a.req);
  var collect := Confirmation(answer,answer,x => a);
  assert C.PacketStep(t[..5],t[5],packets[5]);
  assert C.PacketStep(t[..7],t[7],packets[7]);
  assert t[..5][3] == t[3];
  assert RequestOf(f,req,a.req);
  assert RosterOf(f,answer.agents,a.own);
  assert SignedList(f,answer,a);
  assert AcceptedRequest(t[..5],a,packets[5],submit);
  assert AcceptedConfirmation(t[..7],a,packets[7],collect);
  var ops := C.ExampleWrites(a,t[..5],packets[5],t[..7],packets[7]);
  claim := Claim(submit);
  install := Install(collect,FileHistory(ops,7,10));
}

lemma Reachable(kind: C.Kind, recipe: C.Recipe)
  returns (t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>)
  ensures Execution(t,packets,ws) && Scheduled(t,packets,ws) && |t| == 10 && t[7].Finish? && t[8].Send? && t[9].Launch?
  ensures ws[7].Install? && Persisted(t[7].approval,ws[7].files)
  ensures ws[9].Launch? && W.PairOf(Agent(t[9].letter.from)) in ws[9].gate.owned
  ensures SourceDocuments(ExampleEncoding(),t,ws)
  ensures C.Learn(t,recipe) != C.Content(8)
  ensures t[..8] == C.ExampleTrace(kind,t[7].approval)
  ensures t[8].letter == t[9].letter && t[8].letter == C.Letter(7,1,C.ExamplePeer(2),C.ExamplePeer(1),0,100,C.Start(1,2,false,3),8)
  ensures t[8].letter.dest in t[7].approval.own
  ensures t[9].limits == C.Limits(true,false,0,0,101)
  ensures |ws[9].gate.decisions| == 1 && ws[9].gate.decisions[0].FromLine?
  ensures ws[9].gate.host.log.answered.Keys == {StartRequest(t[9].letter)}
  ensures t[7].approval.signer == C.ExamplePeer(1) && t[7].approval.req == C.Request(42,C.ExamplePeer(2))
{
  t,packets := C.PacketExample(kind);
  assert t[3] == t[..8][3] && t[3].request == t[7].approval.req;
  var inspect := ExerciseLookup(t[..3],t[3],packets[3]);
  var review,install := ExercisePair(t,packets);
  assert t[..8][0] == C.Install(t[8].letter.dest);
  var send := ExerciseTarget(t[..8],t[8],packets[8]);
  var exec := ExerciseLaunch(t[..9],t[9],packets[9]);
  ws := [LocalInput,LocalInput,LocalInput,inspect,LocalInput,review,LocalInput,install,send,exec];
  forall i: nat | i < |t|
    ensures Transition(t[..i],t[i],packets[i],ws[i])
    ensures Authored(ExampleEncoding(),t[..i],t[i],ws[i])
  {
    if i < 8 { assert t[i] == t[..8][i]; }
    assert C.PacketStep(t[..i],t[i],packets[i]);
    assert i == 0 || i == 1 || i == 2 || i == 3 || i == 4 || i == 5 || i == 6 || i == 7 || i == 8 || i == 9;
  }
  assert Execution(t,packets,ws);
  var a := t[7].approval;
  var m := t[9].letter;
  var prior := t[..9];
  assert prior[5] == C.PinBeforeSend(a);
  assert C.PinBeforeSend(a) in prior && a.signer == m.dest && a.req.newcomer == m.from;
  forall event <- exec.gate.decisions
    ensures (event.CompareDevice? || event.FromLine?) && event.device == Agent(m.from) ==>
      (!event.CompareDevice? && (exists approval: C.Approval ::
        C.PinBeforeSend(approval) in prior && approval.signer == m.dest && approval.req.newcomer == m.from))
  {
    assert event == exec.gate.decisions[0];
  }
  assert CompareRecord(prior,m,exec.gate);
  assert AtGate(prior,m,t[9].limits,exec.gate);
  forall j: nat | j < 9 ensures !t[j].Launch? {
    if j < 8 { assert t[j] == t[..8][j]; }
    assert j == 0 || j == 1 || j == 2 || j == 3 || j == 4 || j == 5 || j == 6 || j == 7 || j == 8;
  }
  assert Connected(t,ws,9);
  assert Scheduled(t,packets,ws);
  ProtocolSecurity(t,packets,ws,7,recipe,42);
  ProtocolSecurity(t,packets,ws,8,recipe,42);
  assert t[..8][7] == C.Finish(t[7].approval);
  C.PairedMessage(t,8,t[7].approval,recipe);
}

lemma EnrolledDevice(kind: C.Kind, r: C.Recipe)
  returns (t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>)
  ensures Scheduled(t,packets,ws) && SourceDocuments(ExampleEncoding(),t,ws)
  ensures Joined(ExampleEncoding(),t,ws,3,5,6,7) && t[3].line.kind == kind
  ensures C.Learn(t,r) != C.Content(8)
  ensures kind == C.Encrypted ==> C.Learn(t,r) != C.RequestFields(3)
{
  t,packets,ws := Reachable(kind,r);
  var ask,pin,pub := EnrollmentSecrecy(ExampleEncoding(),t,packets,ws,7,8,r);
  assert t[ask] == t[..8][ask] && t[pin] == t[..8][pin] && t[pub] == t[..8][pub];
  assert ask == 0 || ask == 1 || ask == 2 || ask == 3 || ask == 4;
  assert pin == 4 || pin == 5;
  assert pub == 6;
}
