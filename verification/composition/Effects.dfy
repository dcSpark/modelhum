datatype Fact = Enrollment | Started | DirectRead | RoomRead

ghost predicate Subject(q: Fact, e: C.Event) {
  match q
    case Enrollment => e.Finish?
    case Started => e.Launch?
    case DirectRead => e.Display?
    case RoomRead => e.ReadRoom?
}

ghost predicate EarlierRequest(q: Fact, e: C.Event, t: C.Trace, who: C.Pair) {
  match q
    case Enrollment => e.Finish? && e.approval.signer.keys == who && C.Publish(e.approval) in t
    case Started => e.Launch? && e.letter.from.keys == who && C.Send(e.letter) in t
    case DirectRead => e.Display? && e.letter.from.keys == who && C.Send(e.letter) in t
    case RoomRead => e.ReadRoom? && e.post.writer.self.keys == who && C.Broadcast(e.post) in t
}

ghost predicate Instance(q: Fact, h: History, i: nat, who: C.Pair) {
  Valid(ExampleEncoding(),h) && i < |h.events| &&
  var e := h.events[i];
  Subject(q,e) && PrivateStep(e,who) && EarlierRequest(q,e,h.events[..i],who) &&
  e !in h.events[..i]
}

lemma RemoteSetup(q: Fact) returns (h: History, i: nat, who: C.Pair)
  requires q == Enrollment || q == Started
  ensures Instance(q,h,i,who)
{
  var t,p,w := Reachable(C.Encrypted,C.Guess(0));
  h := History(t,p,w);
  assert t[7] == t[..8][7];
  if q == Enrollment {
    i := 7;
    who := t[7].approval.signer.keys;
    assert t[..7][6] == t[..8][6] == C.Publish(t[7].approval);
    assert t[7].approval.req.newcomer.keys != who;
  } else {
    i := 9;
    who := t[9].letter.from.keys;
    assert t[..9][8] == C.Send(t[9].letter);
    assert t[9].letter.dest.keys != who;
  }
  forall k: nat | k < i ensures t[..i][k] != t[i] {
    assert t[..i][k] == t[k];
    if k < 8 { assert t[k] == t[..8][k]; }
    assert k == 0 || k == 1 || k == 2 || k == 3 || k == 4 || k == 5 || k == 6 || k == 7 || k == 8;
  }
  if t[i] in t[..i] { var k :| 0 <= k < i && t[..i][k] == t[i]; }
}

lemma RemoteMessage(q: Fact) returns (h: History, i: nat, who: C.Pair)
  requires q == DirectRead || q == RoomRead
  ensures Instance(q,h,i,who)
{
  if q == DirectRead {
    var t,p,w := DirectReading(true,true,C.Guess(0));
    h := History(t,p,w); i := 6;
    who := t[i].letter.from.keys;
    assert t[..6][4] == t[4] == C.Send(t[6].letter);
    assert t[i].side.self.keys != who;
  } else {
    var t,p,w := RoomReading(true,true,C.Guess(0));
    h := History(t,p,w); i := 9;
    who := t[i].post.writer.self.keys;
    assert t[..9][7] == t[7] == C.Broadcast(t[9].post);
    assert t[i].side.self.keys != who;
  }
  var t := h.events;
  forall k: nat | k < |t|
    ensures Authored(ExampleEncoding(),t[..k],t[k],h.evidence[k])
    ensures k < i ==> t[..i][k] != t[i]
  {
    if q == DirectRead { assert t == DirectRun(true,true); }
    else { assert t == GroupRun(true); }
    assert k == 0 || k == 1 || k == 2 || k == 3 || k == 4 || k == 5 || k == 6 || k == 7 || k == 8 || k == 9;
    if k < i { assert t[..i][k] == t[k]; }
  }
  if t[i] in t[..i] { var j :| 0 <= j < i && t[..i][j] == t[i]; }
}

lemma HiddenEffect(q: Fact, delay: nat, reports: seq<nat>, tape: nat, test: Decide)
  returns (a: Alternative)
  ensures Concealed(ExampleEncoding(),a) && Subject(q,a.action)
  ensures EarlierRequest(q,a.action,a.yes(a.after).events,a.observer)
  ensures EarlierRequest(q,a.action,a.no(a.after).events,a.observer)
  ensures var n := a.after+1+delay; var x := a.yes(n); var y := a.no(n);
    (test(View(x,a.observer),reports,tape) != (a.action in x.events)) ||
    (test(View(y,a.observer),reports,tape) != (a.action in y.events))
{
  var h: History, i: nat, who: C.Pair;
  if q == Enrollment || q == Started { h,i,who := RemoteSetup(q); }
  else { h,i,who := RemoteMessage(q); }
  a := Omit(ExampleEncoding(),h,i,who);
  NoRemoteConfirmation(ExampleEncoding(),a,i+1+delay,reports,tape,test);
}
