lemma SecondWorker(t: C.Trace, m: C.Letter, a: LaunchState)
  returns (b: LaunchState)
  requires AtGate(t,m,C.Limits(true,false,0,0,101),a) && m.id == 7
  requires a.host.log.answered.Keys == {StartRequest(m)}
  ensures var q := StartRequest(m);
    var next := q.(id:=20);
    b == a.(host:=W.Apply(W.Apply(a.host,W.Release(q,a.worker)),W.Reserve(next,9)),worker:=9)
  ensures W.Consistent(b.host) && W.CanRelease(b.host,StartRequest(m).(id:=20),9)
  ensures WatchLimits(b.host,StartRequest(m).(id:=20)).running == 1
  ensures b.host.policy == a.host.policy && b.host.here == a.host.here
{
  var s := a.host;
  var q := StartRequest(m);
  var next := q.(id:=20);
  GateReleases(t,m,C.Limits(true,false,0,0,101),a);
  W.Change(s,W.Release(q,a.worker));
  var started := W.Apply(s,W.Release(q,a.worker));
  var l := s.log;
  assert l.pending.Keys == {q};
  assert |l.running| == 0 && |l.recent.Keys| == 0;
  assert started.log.pending.Keys == {} && started.log.running == {q} && started.log.recent.Keys == {q};
  assert W.Allowed(started,next);
  assert W.Free(started,next);
  W.Change(started,W.Reserve(next,9));
  var host := W.Apply(started,W.Reserve(next,9));
  b := a.(host:=host,worker:=9);
  assert host.log.pending.Keys == {next};
}

lemma SamePrefixAt(t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>,
                   t2: C.Trace, p2: seq<C.Recipe>, more: seq<Evidence>, j: nat)
  requires Scheduled(t,packets,ws) && j < |t|
  requires t <= t2 && packets <= p2 && ws <= more && |t2| == |p2| == |more|
  ensures t2[..j] == t[..j] && t2[j] == t[j] && more[j] == ws[j] && p2[j] == packets[j]
  ensures t[j].Launch? ==> more[j].Launch? && t2[j].letter.body.Start? && Connected(t2,more,j)
{
  if t[j].Launch? {
    assert Connected(t,ws,j);
    forall i: nat | i < j && t2[i].Launch? && t2[i].letter.dest.keys == t2[j].letter.dest.keys
      ensures more[i].Launch? && t2[i].letter.body.Start?
      ensures t2[j].letter.id == t2[i].letter.id ==> StartRequest(t2[j].letter) == StartRequest(t2[i].letter)
      ensures exists ops: seq<W.Act> ::
        more[j].gate.host == W.Run(CommittedState(more[i].gate,StartRequest(t2[i].letter)),ops)
    {
      assert t2[i] == t[i] && more[i] == ws[i];
    }
  }
}

lemma AcrossMessages(t: C.Trace, u: C.Trace, p: C.Peer, q: C.Peer)
  requires C.Active(t,p) && !C.Blocked(t,p,q)
  requires t <= u && (forall e <- u[|t|..] :: e.Send? || e.Launch?)
  ensures C.Active(u,p) && !C.Blocked(u,p,q)
{
  assert u == t + u[|t|..];
  if C.Install(p) !in t {
    var k: C.Peer,n: nat :| C.Rename(k,p,n) in t;
    assert C.Rename(k,p,n) in u;
  }
  if !C.Live(u,p) {
    var a: C.Peer :| a.keys == p.keys && (C.Retire(a) in u || C.Reset(a) in u);
    assert C.Retire(a) !in t && C.Reset(a) !in t;
    assert C.Retire(a) in u[|t|..] || C.Reset(a) in u[|t|..];
  }
  if !C.Active(u,p) {
    var x: C.Peer, n: nat :| C.Rename(p,x,n) in u;
    assert C.Rename(p,x,n) in u[|t|..];
  }
  if C.Blocked(u,p,q) {
    var x: C.Peer :| C.Distrust(p,x) in u && x.keys == q.keys && x.addr.account == q.addr.account;
    assert C.Distrust(p,x) in u[|t|..];
  }
}

lemma SameDestination(t: C.Trace, u: C.Trace, p: C.Peer, q: C.Peer)
  requires C.LocalPlacement(t,p,q) && (C.Matched(t,p,q) || C.FirstUse(p,q) in t)
  requires t <= u && (forall e <- u[|t|..] :: e.Send? || e.Launch?)
  ensures C.LocalPlacement(u,p,q) && (C.Matched(u,p,q) || C.FirstUse(p,q) in u)
{
  AcrossMessages(t,u,p,q);
  forall i: nat, prior: C.Peer | i < |u| && C.PairEvidence(u[i],p,prior) && prior.addr == q.addr
    ensures prior.keys == q.keys || C.Left(u,prior)
  {
    if i >= |t| { assert u[i] in u[|t|..]; }
    assert i < |t| && t[i] == u[i];
    if prior.keys != q.keys {
      assert C.Left(t,prior);
      var k: C.Peer,n: nat :| C.Rename(prior,k,n) in t && k.addr != prior.addr;
      assert C.Rename(prior,k,n) in u;
    }
  }
  if C.Matched(t,p,q) {
    var i :| 0 <= i < |t| && C.PairEvidence(t[i],p,q);
    assert u[i] == t[i];
    assert C.Recorded(u,p,q);
    assert C.Distrust(p,q) !in u;
  } else { assert C.FirstUse(p,q) in u; }
}

lemma SecondSend(t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>, m: C.Letter)
  returns (offer: Evidence)
  requires Scheduled(t,packets,ws) && |t| == 10 && t[8].Send? && t[9].Launch?
  requires t[8].letter.from == m.from && t[8].letter.dest == m.dest
  requires t[0] == C.Install(m.dest)
  ensures Transition(t,C.Send(m),C.Published(0),offer)
{
  assert Transition(t[..8],t[8],packets[8],ws[8]);
  assert Target(t[..8],t[8].letter,packets[8],ws[8].target);
  assert t[8..] == [t[8],t[9]];
  SameDestination(t[..8],t,m.from,m.dest);
  assert C.SignedAddress(C.Learn(t,C.Published(0)),m.dest);
  assert C.PacketStep(t,C.Send(m),C.Published(0));
  offer := ExerciseTarget(t,C.Send(m),C.Published(0));
}

lemma SameAuthority(t: C.Trace, u: C.Trace, m: C.Letter, n: C.Letter, a: LaunchState, b: LaunchState)
  requires AtGate(t,m,C.Limits(true,false,0,0,101),a)
  requires t <= u && (forall e <- u[|t|..] :: e.Send? || e.Launch?)
  requires n.from == m.from && n.dest == m.dest && n.body.Start? && n.thread != n.body.channel
  requires b == a.(host:=b.host,worker:=9)
  requires b.host.policy == a.host.policy && b.host.here == a.host.here
  requires W.Consistent(b.host) && W.CanRelease(b.host,StartRequest(n),9)
  ensures AtGate(u,n,WatchLimits(b.host,StartRequest(n)),b)
{
  AcrossMessages(t,u,m.dest,m.from);
  forall event <- b.decisions | (event.CompareDevice? || event.FromLine?) && event.device == Agent(n.from)
    ensures if event.CompareDevice? then C.Compare(n.dest,n.from) in u
      else exists approval: C.Approval ::
        (C.PinBeforeSend(approval) in u && approval.signer == n.dest && approval.req.newcomer == n.from) ||
        (C.Finish(approval) in u && approval.req.newcomer == n.dest && n.from in approval.own)
  {
    assert event in a.decisions;
    if !event.CompareDevice? {
      var x :| (C.PinBeforeSend(x) in t && x.signer == m.dest && x.req.newcomer == m.from) ||
        (C.Finish(x) in t && x.req.newcomer == m.dest && m.from in x.own);
      assert (C.PinBeforeSend(x) in u && x.signer == n.dest && x.req.newcomer == n.from) ||
        (C.Finish(x) in u && x.req.newcomer == n.dest && n.from in x.own);
    }
  }
  assert CompareRecord(u,n,b);
  W.SourceRelease(b.host,StartRequest(n),9);
}

lemma OnePrevious(u: C.Trace, more: seq<Evidence>)
  requires |u| == |more| == 12 && u[9].Launch? && more[9].Launch? && u[9].letter.body.Start?
  requires u[11].Launch? && more[11].Launch? && u[11].letter.body.Start?
  requires u[9].letter.id != u[11].letter.id && !u[10].Launch?
  requires forall i: nat :: i < 9 ==> !u[i].Launch?
  requires more[11].gate.host == W.Apply(CommittedState(more[9].gate,StartRequest(u[9].letter)),W.Reserve(StartRequest(u[11].letter),9))
  ensures Connected(u,more,11)
{
  var n := u[11].letter;
  var b := more[11].gate;
  forall i: nat | i < 11 && u[i].Launch? && u[i].letter.dest.keys == n.dest.keys
    ensures more[i].Launch? && u[i].letter.body.Start?
    ensures n.id != u[i].letter.id
    ensures exists ops: seq<W.Act> ::
      b.host == W.Run(CommittedState(more[i].gate,StartRequest(u[i].letter)),ops)
  {
    assert i == 9;
    var started := CommittedState(more[i].gate,StartRequest(u[i].letter));
    var ops := [W.Reserve(StartRequest(n),9)];
    assert ops[1..] == [] && W.Run(b.host,[]) == b.host;
    assert W.Run(started,ops) == b.host;
  }
  assert Connected(u,more,11);
}

lemma AddTwo(t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>,
             u: C.Trace, p2: seq<C.Recipe>, more: seq<Evidence>)
  requires Scheduled(t,packets,ws) && |t| == 10
  requires |u| == |p2| == |more| == 12 && t < u && packets < p2 && ws < more
  requires u[10].Send? && Transition(t,u[10],p2[10],more[10])
  requires u[11].Launch? && more[11].Launch? && AtGate(u[..11],u[11].letter,u[11].limits,more[11].gate)
  requires AcceptedLetter(u[..11],u[11].letter,p2[11],more[11].direct) && Connected(u,more,11)
  ensures Scheduled(u,p2,more)
{
  forall i: nat | i < |u|
    ensures var e := u[i]; var w := more[i];
      if !e.Launch? then Transition(u[..i],e,p2[i],w)
      else (w.Launch? && AtGate(u[..i],e.letter,e.limits,w.gate) &&
        Connected(u,more,i) && AcceptedLetter(u[..i],e.letter,p2[i],w.direct))
  {
    if i < 10 { SamePrefixAt(t,packets,ws,u,p2,more,i); }
    else if i == 10 { assert u[..10] == t; }
    else { assert i == 11; }
  }
}

lemma TwoGates(t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>,
               n: C.Letter, offer: Evidence, b: LaunchState)
  returns (u: C.Trace, p2: seq<C.Recipe>, more: seq<Evidence>)
  requires Scheduled(t,packets,ws) && |t| == 10 && t[9].Launch?
  requires forall i: nat :: i < 9 ==> !t[i].Launch?
  requires Transition(t,C.Send(n),C.Published(0),offer)
  requires n.id == 20 && n.body.Start? && t[9].letter.id == 7
  requires AtGate(t+[C.Send(n)],n,WatchLimits(b.host,StartRequest(n)),b)
  requires var a := ws[9].gate;
    b.host == W.Apply(W.Apply(a.host,W.Release(StartRequest(t[9].letter),a.worker)),W.Reserve(StartRequest(n),9))
  ensures Scheduled(u,p2,more) && |u| == 12 && t < u && packets < p2 && ws < more
  ensures u[10] == C.Send(n) && u[11] == C.Launch(n,WatchLimits(b.host,StartRequest(n)))
{
  var active := t+[C.Send(n)];
  var limits := WatchLimits(b.host,StartRequest(n));
  u := active+[C.Launch(n,limits)];
  p2 := packets+[C.Published(0),C.Published(10)];
  var raw := M.Direct([20],[2],[2],[1],[1],[],[1],[2],[21],[4],[5]);
  var sealed := SealedLetter(raw,raw,k => n);
  assert M.LinesOk(M.DirectRows(raw));
  assert active[10] == C.Send(n);
  assert C.Learn(active,C.Published(10)) == C.Signature(n.from.keys.sign,C.Send(n));
  assert AcceptedLetter(active,n,C.Published(10),sealed);
  more := ws+[offer,Launch(sealed,b)];
  assert u[..10] == t && u[..11] == active;
  assert u[11].Launch? && u[11].letter == n && more[11].gate == b;
  forall i: nat | i < 9 ensures !u[i].Launch? { assert u[i] == t[i]; }
  assert u[9] == t[9] && more[9] == ws[9];
  assert u[10] == C.Send(n) && p2[10] == C.Published(0) && more[10] == offer;
  assert more[11].direct == sealed && p2[11] == C.Published(10);
  OnePrevious(u,more);
  AddTwo(t,packets,ws,u,p2,more);
}

lemma TwoStarts(kind: C.Kind, recipe: C.Recipe)
  returns (u: C.Trace, p2: seq<C.Recipe>, more: seq<Evidence>)
  ensures Scheduled(u,p2,more) && C.Run(u) && |u| == 12
  ensures u[9].Launch? && u[11].Launch? && u[9].letter.dest == u[11].letter.dest
  ensures u[9].letter.id != u[11].letter.id && u[11].limits.running == 1
  ensures C.Learn(u,recipe) != C.Content(8) && C.Learn(u,recipe) != C.Content(10)
{
  var t, packets, ws := Reachable(kind,recipe);
  var m := t[9].letter;
  var n := m.(id:=20,thread:=2,body:=C.Start(1,2,false,4),payload:=21);
  assert StartRequest(n) == StartRequest(m).(id:=20);
  assert t[0] == t[..8][0] == C.Install(n.dest);
  var offer := SecondSend(t,packets,ws,n);
  var a := ws[9].gate;
  var b := SecondWorker(t[..9],m,a);
  var active := t+[C.Send(n)];
  assert active[9..] == [t[9],C.Send(n)];
  SameAuthority(t[..9],active,m,n,a,b);
  forall i: nat | i < 9 ensures !t[i].Launch? {
    if i < 8 { assert t[i] == t[..8][i]; }
    assert i == 0 || i == 1 || i == 2 || i == 3 || i == 4 || i == 5 || i == 6 || i == 7 || i == 8;
  }
  u,p2,more := TwoGates(t,packets,ws,n,offer,b);
  assert u[9] == t[9];
  NoRepeatedLaunch(u,p2,more,9,11);
  ScheduledSecurity(u,p2,more,8,recipe,42);
  ScheduledSecurity(u,p2,more,10,recipe,42);
  assert u[8] == t[8];
  var approval := t[7].approval;
  assert u[..8][7] == C.Finish(approval) && u[..10][7] == C.Finish(approval);
  C.PairedMessage(u,8,approval,recipe);
  C.PairedMessage(u,10,approval,recipe);
}
