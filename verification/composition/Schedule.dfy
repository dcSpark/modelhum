function CommittedState(a: LaunchState, q: W.Request): W.State {
  W.Apply(a.host,W.Release(q,a.worker))
}

lemma RecordRelease(a: LaunchState, q: W.Request)
  requires W.Consistent(a.host) && W.CanRelease(a.host,q,a.worker)
  ensures W.Consistent(CommittedState(a,q)) && q in CommittedState(a,q).log.committed
  ensures CommittedState(a,q).here == q.destination
{
  W.Change(a.host,W.Release(q,a.worker));
}

// One device can perform an arbitrary sequence of watcher operations
// between two observations. IDs denote fresh signed requests. A replay
// can reuse an ID only for that same authenticated request.
ghost predicate Connected(t: C.Trace, ws: seq<Evidence>, j: nat)
  requires j < |t| == |ws| && t[j].Launch? && ws[j].Launch? && t[j].letter.body.Start?
{
  var m := t[j].letter;
  forall i: nat ::
    (i < j && t[i].Launch? && t[i].letter.dest.keys == m.dest.keys) ==> (
      ws[i].Launch? && t[i].letter.body.Start? &&
      (m.id == t[i].letter.id ==> StartRequest(m) == StartRequest(t[i].letter)) &&
      exists ops: seq<W.Act> :: ws[j].gate.host ==
        W.Run(CommittedState(ws[i].gate,StartRequest(t[i].letter)),ops))
}

ghost predicate CompareRecord(t: C.Trace, m: C.Letter, a: LaunchState) {
  forall event <- a.decisions ::
    ((event.CompareDevice? || event.FromLine?) && event.device == Agent(m.from)) ==>
    (if event.CompareDevice? then C.Compare(m.dest,m.from) in t
     else exists approval: C.Approval ::
       (C.PinBeforeSend(approval) in t && approval.signer == m.dest && approval.req.newcomer == m.from) ||
       (C.Finish(approval) in t && approval.req.newcomer == m.dest && m.from in approval.own))
}

lemma ComparedAt(code: W.Code, history: seq<W.Enrollment>, p: W.Identity)
  returns (event: W.Enrollment)
  requires p in W.Acquired(code,history).compared
  ensures event in history && (event.FromLine? || event.CompareDevice?) && event.device == p
  decreases |history|
{
  var i := |history|-1;
  var prior := history[..i];
  var e := history[i];
  assert history == prior+[e];
  if p in W.Acquired(code,prior).compared {
    event := ComparedAt(code,prior,p);
  } else {
    event := e;
    match e {
      case FromLine(_,_,_) =>
      case CompareDevice(_,_) =>
      case _ =>
    }
  }
}

lemma FromDecisions(t: C.Trace, m: C.Letter, a: LaunchState)
  requires CompareRecord(t,m,a)
  requires Agent(m.from) in W.Acquired(a.code,a.decisions).compared
  ensures C.Recorded(t,m.dest,m.from)
{
  var event := ComparedAt(a.code,a.decisions,Agent(m.from));
  if event.CompareDevice? {
    var i :| 0 <= i < |t| && t[i] == C.Compare(m.dest,m.from);
    assert C.PairEvidence(t[i],m.dest,m.from);
  } else {
    var approval: C.Approval :|
      (C.PinBeforeSend(approval) in t && approval.signer == m.dest && approval.req.newcomer == m.from) ||
      (C.Finish(approval) in t && approval.req.newcomer == m.dest && m.from in approval.own);
    if C.PinBeforeSend(approval) in t && approval.signer == m.dest && approval.req.newcomer == m.from {
      var i :| 0 <= i < |t| && t[i] == C.PinBeforeSend(approval);
      assert C.PairEvidence(t[i],m.dest,m.from);
    } else {
      var i :| 0 <= i < |t| && t[i] == C.Finish(approval);
      assert C.PairEvidence(t[i],m.dest,m.from);
    }
  }
}

ghost predicate AtGate(t: C.Trace, m: C.Letter, l: C.Limits, a: LaunchState) {
  var s := a.host;
  m.body.Start? && m.thread != m.body.channel && C.Active(t,m.dest) && !C.Blocked(t,m.dest,m.from) &&
  var q := StartRequest(m);
  s.here == Agent(m.dest) && l == WatchLimits(s,q) && W.Consistent(s) &&
  W.Admissible(a.code,a.owned,a.feasible,a.decisions) &&
  s.policy.compared == W.Acquired(a.code,a.decisions).compared &&
  s.policy.modes == W.Acquired(a.code,a.decisions).wide &&
  CompareRecord(t,m,a) && s.policy.intact &&
  W.Mine(s.log,q,a.worker) && W.Decision(s,q,|s.log.pending.Keys-{q}|,false)
}

ghost predicate Scheduled(t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>) {
  |t| == |packets| == |ws| &&
  forall i: nat :: i < |t| ==> (
    var e := t[i]; var w := ws[i];
    if !e.Launch? then Transition(t[..i],e,packets[i],w)
    else (w.Launch? && AtGate(t[..i],e.letter,e.limits,w.gate) &&
      Connected(t,ws,i) && AcceptedLetter(t[..i],e.letter,packets[i],w.direct)))
}

lemma GateReleases(t: C.Trace, m: C.Letter, l: C.Limits, a: LaunchState)
  requires AtGate(t,m,l,a)
  ensures W.CanRelease(a.host,StartRequest(m),a.worker)
  ensures C.Recorded(t,m.dest,m.from)
{
  W.SourceRelease(a.host,StartRequest(m),a.worker);
  FromDecisions(t,m,a);
}

lemma NoRepeatedLaunch(t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>, i: nat, j: nat)
  requires Scheduled(t,packets,ws) && i < j < |t| && t[i].Launch? && t[j].Launch?
  requires t[i].letter.dest.keys == t[j].letter.dest.keys
  ensures t[i].letter.id != t[j].letter.id
{
  var first := t[i]; var second := t[j];
  var a := ws[i].gate; var b := ws[j].gate;
  GateReleases(t[..i],first.letter,first.limits,a);
  GateReleases(t[..j],second.letter,second.limits,b);
  assert Connected(t,ws,j);
  if first.letter.id == second.letter.id {
    var q := StartRequest(first.letter);
    assert StartRequest(second.letter) == q;
    RecordRelease(a,q);
    var start := CommittedState(a,q);
    var ops: seq<W.Act> :| b.host == W.Run(start,ops);
    W.Schedules(start,ops);
    assert b.host.here == q.destination == start.here;
    assert q in b.host.log.committed && q in b.host.log.pending;
    assert b.host.log.committed * b.host.log.pending.Keys == {};
  }
}

lemma ScheduledRun(t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>)
  requires Scheduled(t,packets,ws)
  ensures Execution(t,packets,ws)
{
  forall j: nat | j < |t|
    ensures Transition(t[..j],t[j],packets[j],ws[j])
  {
    if t[j].Launch? {
      var e := t[j]; var m := e.letter; var a := ws[j].gate;
      GateReleases(t[..j],m,e.limits,a);
      forall i: nat | i < j && t[..j][i].Launch? && t[..j][i].letter.dest.keys == m.dest.keys && t[..j][i].letter.id == m.id
        ensures StartRequest(m) in a.host.log.committed
      {
        assert t[..j][i] == t[i];
        NoRepeatedLaunch(t,packets,ws,i,j);
      }
      assert Watches(t[..j],m,e.limits,a);
    }
  }
}

lemma ScheduledSecurity(t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>,
                        i: nat, recipe: C.Recipe, secret: nat)
  requires Scheduled(t,packets,ws) && i < |t|
  ensures C.PacketRun(t,packets) && C.Run(t)
  ensures C.SafeStep(t[..i],t[i]) && Qualified(t[..i],t[i],ws[i])
  ensures C.Learn(t,recipe) != C.Private(C.Local(secret)) && C.Learn(t,recipe) != C.Secret(secret)
  ensures C.ProtectedSend(t[..i],t[i]) && t[i].Ask? ==> C.Learn(t,recipe) != C.RequestFields(i)
  ensures C.ProtectedSend(t[..i],t[i]) && !t[i].Ask? ==> C.Learn(t,recipe) != C.Content(i)
  ensures t[i].Launch? ==> (forall j: nat :: (i < j < |t| && t[j].Launch? &&
    t[j].letter.dest.keys == t[i].letter.dest.keys) ==> t[i].letter.id != t[j].letter.id)
{
  ScheduledRun(t,packets,ws);
  ProtocolSecurity(t,packets,ws,i,recipe,secret);
  if t[i].Launch? {
    forall j: nat | i < j < |t| && t[j].Launch? && t[j].letter.dest.keys == t[i].letter.dest.keys
      ensures t[i].letter.id != t[j].letter.id
    { NoRepeatedLaunch(t,packets,ws,i,j); }
  }
}

lemma SamePrefixAt(t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>,
                   t2: C.Trace, p2: seq<C.Recipe>, more: seq<Evidence>, j: nat)
  requires Scheduled(t,packets,ws) && j < |t|
  requires j < |t2| == |p2| == |more|
  requires t[..j+1] == t2[..j+1] && ws[..j+1] == more[..j+1] && packets[..j+1] == p2[..j+1]
  ensures t2[..j] == t[..j] && t2[j] == t[j] && more[j] == ws[j] && p2[j] == packets[j]
  ensures t[j].Launch? ==> more[j].Launch? && t2[j].letter.body.Start? && Connected(t2,more,j)
{
  assert t[..j+1][j] == t[j] && t2[..j+1][j] == t2[j];
  assert packets[..j+1][j] == packets[j] && p2[..j+1][j] == p2[j];
  assert ws[..j+1][j] == ws[j] && more[..j+1][j] == more[j];
  assert t[..j+1][..j] == t[..j] && t2[..j+1][..j] == t2[..j];
  if t[j].Launch? {
    assert Connected(t,ws,j);
    forall i: nat | i < j && t2[i].Launch? && t2[i].letter.dest.keys == t2[j].letter.dest.keys
      ensures more[i].Launch? && t2[i].letter.body.Start?
      ensures t2[j].letter.id == t2[i].letter.id ==> StartRequest(t2[j].letter) == StartRequest(t2[i].letter)
      ensures exists ops: seq<W.Act> ::
        more[j].gate.host == W.Run(CommittedState(more[i].gate,StartRequest(t2[i].letter)),ops)
    {
      assert t2[i] == t2[..j+1][i] == t[..j+1][i] == t[i];
      assert more[i] == more[..j+1][i] == ws[..j+1][i] == ws[i];
    }
  }
}
