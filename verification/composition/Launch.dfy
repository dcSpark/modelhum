function Id(k: C.Key): nat { 2*k.serial + (if k.Local? then 0 else 1) }
function Agent(p: C.Peer): W.Identity {
  W.Identity(p.addr.account,p.addr.device,Id(p.keys.sign),Id(p.keys.box))
}

lemma SamePair(a: C.Peer, b: C.Peer)
  requires Agent(a) == Agent(b)
  ensures a.keys == b.keys && a.addr.account == b.addr.account && a.addr.device == b.addr.device
{}

function StartRequest(m: C.Letter): W.Request
  requires m.body.Start?
{
  W.Request(m.id,Agent(m.dest),Agent(m.from),m.sentAt,m.body.wide)
}

datatype LaunchState = LaunchState(host: W.State, worker: nat, decisions: seq<W.Enrollment>,
                                   owned: set<W.KeyPair>, feasible: set<W.KeyPair>, code: W.Code)

ghost function WatchLimits(s: W.State, q: W.Request): C.Limits {
  var others := |s.log.pending.Keys-{q}|;
  C.Limits(s.policy.enabled,s.policy.modes,others+|s.log.running|,others+|s.log.recent.Keys|,s.log.now)
}

ghost predicate Watches(t: C.Trace, m: C.Letter, l: C.Limits, a: LaunchState) {
  var s := a.host;
  m.body.Start? && m.thread != m.body.channel && C.Active(t,m.dest) && !C.Blocked(t,m.dest,m.from) &&
  s.here == Agent(m.dest) && l == WatchLimits(s,StartRequest(m)) && W.Consistent(s) &&
  W.Admissible(a.code,a.owned,a.feasible,a.decisions) &&
  s.policy.compared == W.Acquired(a.code,a.decisions).compared &&
  s.policy.modes == W.Acquired(a.code,a.decisions).wide &&
  (Agent(m.from) in s.policy.compared ==> C.Recorded(t,m.dest,m.from)) &&
  (forall i: nat :: (i < |t| && t[i].Launch? && t[i].letter.dest.keys == m.dest.keys && t[i].letter.id == m.id)
    ==> StartRequest(m) in s.log.committed)
}

ghost predicate ExecutedLaunch(t: C.Trace, m: C.Letter, l: C.Limits, a: LaunchState) {
  Watches(t,m,l,a) &&
  var q := StartRequest(m); var s := a.host;
  s.policy.intact && W.Mine(s.log,q,a.worker) && W.Decision(s,q,|s.log.pending.Keys-{q}|,false)
}

lemma BeforeExec(t: C.Trace, m: C.Letter, l: C.Limits, a: LaunchState)
  requires ExecutedLaunch(t,m,l,a)
  ensures C.LocalLaunch(t,m,l)
  ensures var q := StartRequest(m);
    W.Apply(a.host,W.Release(q,a.worker)) != a.host &&
    q in W.Apply(a.host,W.Release(q,a.worker)).log.running
  ensures m.body.wide ==> W.SetModes(true,true) in a.decisions
  ensures W.PairOf(Agent(m.from)) !in a.owned ==>
    (exists e <- a.decisions :: e.FromLine? && e.device == Agent(m.from) && e.line.disclosed && e.consent.person)
{
  var s := a.host;
  var q := StartRequest(m);
  W.SourceRelease(s,q,a.worker);
  assert W.CanRelease(s,q,a.worker);
  W.Change(s,W.Release(q,a.worker));
  assert q !in s.log.committed && q !in s.log.running;
  assert W.Apply(s,W.Release(q,a.worker)) != s;
  W.OnRelease(s,q,a.worker);
  W.OnlyAuthorizedDevice(a.code,a.owned,a.feasible,a.decisions,s,q,a.worker);
  if W.PairOf(q.source) !in a.owned {
    W.ForeignStartNeedsConsent(a.code,a.owned,a.feasible,a.decisions,s,q,a.worker);
    var e :| e in a.decisions && e.FromLine? && e.device == q.source &&
      e.line.disclosed && e.consent.person && W.Approves(a.code,q.source,e.consent);
    assert e.device == Agent(m.from);
  }
  assert C.Recorded(t,m.dest,m.from);
  assert C.Distrust(m.dest,m.from) !in t;
  assert C.Matched(t,m.dest,m.from);
  assert C.Distance(l.now,m.sentAt) == W.Gap(s.log.now,q.stamp);
  assert !(exists k: nat :: (k < |t| && t[k].Launch? &&
    t[k].letter.dest.keys == m.dest.keys && t[k].letter.id == m.id));
}

lemma ExecutionOrigin(t: C.Trace, m: C.Letter, l: C.Limits, a: LaunchState,
                      r: C.Recipe, x: SealedLetter, ops: seq<W.Act>, next: nat)
  requires C.Run(t) && ExecutedLaunch(t,m,l,a) && AcceptedLetter(t,m,r,x)
  ensures C.PacketStep(t,C.Launch(m,l),r) && C.Send(m) in t && C.Genuine(m.from)
  ensures var q := StartRequest(m);
    var later := W.Run(W.Apply(a.host,W.Release(q,a.worker)),ops);
    !W.CanRelease(later,q,next) && !W.Free(later,q)
{
  BeforeExec(t,m,l,a);
  DecodedLetter(t,m,r,x);
  C.TrustOrigin(t,m.dest,m.from);
  C.SignatureOrigin(t,r,m.from.keys.sign,C.Send(m));
  var q := StartRequest(m);
  W.SourceRelease(a.host,q,a.worker);
  W.NoReplay(a.host,q,a.worker,ops,next);
}
