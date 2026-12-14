// A worker is the process holding the pre-exec gate. The ledger for one
// installation has live pending workers, running programs, and recent starts.
// The ghost sets of committed requests and retired generations survive pruning.
datatype Identity = Identity(account: nat, machine: nat, sign: nat, box: nat)
datatype Request = Request(id: nat, destination: Identity, source: Identity, stamp: nat, wide: bool)
datatype Control = Control(enabled: bool, modes: bool, intact: bool,
                          compared: set<Identity>, localSigners: set<nat>)
datatype Ledger = Ledger(now: nat, pending: map<Request,nat>, running: set<Request>,
                         recent: map<Request,nat>, answered: map<Request,nat>, committed: set<Request>)
datatype State = State(here: Identity, retired: set<Identity>, policy: Control, log: Ledger)
datatype Act = Reserve(q: Request, worker: nat) | Release(q: Request, worker: nat) |
               Abandon(q: Request, worker: nat) | Refuse(q: Request, worker: nat) | Exit(q: Request) |
               Policy(p: Control) | Tick(to: nat) | Replace(here: Identity) | Pause

function Clear(n: nat): Ledger { Ledger(n,map[],{},map[],map[],{}) }
function Gap(a: nat, b: nat): nat { if a < b then b-a else a-b }

predicate Allowed(s: State, q: Request) {
  var p := s.policy;
  q.destination == s.here && p.enabled && p.intact && (!q.wide || p.modes) &&
  q.source.account == s.here.account && q.source.machine != s.here.machine &&
  q.source.sign !in p.localSigners && q.source in p.compared &&
  Gap(q.stamp,s.log.now) <= 300000
}

predicate Capacity(l: Ledger) {
  |l.running| + |l.pending.Keys| <= 3 && |l.recent.Keys| + |l.pending.Keys| <= 10
}

predicate Permits(l: Ledger, others: nat) {
  others + |l.running| < 3 && others + |l.recent.Keys| < 10
}

predicate Free(s: State, q: Request) {
  Allowed(s,q) && q !in s.log.pending && q !in s.log.answered &&
  Permits(s.log, |s.log.pending.Keys|)
}

predicate Mine(l: Ledger, q: Request, pid: nat) {
  q in l.pending && l.pending[q] == pid
}

predicate CanRelease(s: State, q: Request, pid: nat) {
  Mine(s.log,q,pid) && Allowed(s,q) && Permits(s.log, |s.log.pending.Keys-{q}|)
}

function Trim(m: map<Request,nat>, now: nat, age: nat): map<Request,nat> {
  map q <- m.Keys | m[q]+age > now :: m[q]
}

function Later(l: Ledger, n: nat): Ledger {
  if n < l.now then l
  else
    var keep := Trim(l.answered,n,86400000);
    l.(now:=n,answered:=keep,
       pending:=map q <- l.pending.Keys | q in keep :: l.pending[q],
       recent:=Trim(l.recent,n,3600000))
}

function Commit(l: Ledger, q: Request): Ledger {
  l.(pending:=l.pending-{q},running:=l.running+{q},recent:=l.recent[q:=l.now],committed:=l.committed+{q})
}

function Apply(s: State, op: Act): State {
  var l := s.log;
  match op
    case Pause => s
    case Tick(n) => s.(log:=Later(l,n))
    case Policy(p) => s.(policy:=p)
    case Replace(next) =>
      if next == s.here || next in s.retired then s
      else State(next,s.retired+{s.here},Control(s.policy.enabled,false,true,{},{}),Clear(l.now))
    case Reserve(q,w) =>
      if Free(s,q) then s.(log:=l.(pending:=l.pending[q:=w],answered:=l.answered[q:=l.now])) else s
    case Release(q,w) => if CanRelease(s,q,w) then s.(log:=Commit(l,q)) else s
    case Abandon(q,w) =>
      if Mine(l,q,w) then s.(log:=l.(pending:=l.pending-{q},answered:=l.answered-{q})) else s
    case Refuse(q,w) => if Mine(l,q,w) then s.(log:=l.(pending:=l.pending-{q})) else s
    case Exit(q) => s.(log:=l.(running:=l.running-{q}))
}

predicate Consistent(s: State) {
  var l := s.log;
  Capacity(l) && s.here !in s.retired &&
  l.pending.Keys <= l.answered.Keys && l.pending.Keys * l.committed == {} &&
  l.running <= l.committed && l.recent.Keys <= l.committed &&
  (forall q <- l.answered.Keys :: q.destination == s.here &&
     l.answered[q] <= l.now && Gap(l.answered[q],q.stamp) <= 300000) &&
  (forall q <- l.committed :: q.destination == s.here &&
    (q !in l.answered ==> q.stamp+300000 < l.now))
}

lemma Fewer(s: set<Request>, t: set<Request>)
  requires s <= t
  ensures |s| <= |t|
  decreases |s|
{
  if s != {} {
    var x :| x in s;
    assert x in t;
    assert |s-{x}|+1 == |s| && |t-{x}|+1 == |t|;
    Fewer(s-{x},t-{x});
  }
}

lemma MapShrinks(m: map<Request,nat>, n: nat, duration: nat)
  ensures Trim(m,n,duration).Keys <= m.Keys
  ensures |Trim(m,n,duration).Keys| <= |m.Keys|
{ Fewer(Trim(m,n,duration).Keys,m.Keys); }

lemma TimeStep(s: State, n: nat)
  requires Consistent(s)
  ensures Consistent(Apply(s,Tick(n)))
{
  var now := s.log;
  if n >= now.now {
    MapShrinks(now.answered,n,86400000);
    MapShrinks(now.recent,n,3600000);
    var next := Later(now,n);
    assert next.pending.Keys <= now.pending.Keys;
    Fewer(next.pending.Keys,now.pending.Keys);
    forall q | q in now.committed && q !in next.answered
      ensures q.stamp+300000 < n
    {
      if q in now.answered {
        assert now.answered[q] + 86400000 <= n;
        assert Gap(now.answered[q],q.stamp) <= 300000;
      }
    }
  }
}

lemma NeverAnswered(s: State, q: Request)
  requires Consistent(s) && Free(s,q)
  ensures q !in s.log.committed
{}

lemma Change(s: State, op: Act)
  requires Consistent(s)
  ensures Consistent(Apply(s,op))
  ensures s.log.now <= Apply(s,op).log.now
  ensures s.retired <= Apply(s,op).retired
  ensures s.here != Apply(s,op).here ==> s.here in Apply(s,op).retired
  ensures s.here == Apply(s,op).here ==> s.log.committed <= Apply(s,op).log.committed
{
  var l := s.log;
  match op
    case Tick(n) => TimeStep(s,n);
    case Reserve(q,w) =>
      if Free(s,q) {
        NeverAnswered(s,q);
        assert |l.pending[q:=w].Keys| == |l.pending.Keys|+1;
      }
    case Release(q,w) =>
      if CanRelease(s,q,w) {
        assert q in l.pending && q !in l.committed;
        assert q !in l.running && q !in l.recent;
        assert |l.pending.Keys-{q}| + 1 == |l.pending.Keys|;
        assert |l.running+{q}| == |l.running|+1 && |l.recent[q:=l.now].Keys| == |l.recent.Keys|+1;
      }
    case Abandon(q,w) =>
      if Mine(l,q,w) { assert q in l.pending.Keys; assert q !in l.committed && |l.pending.Keys-{q}| <= |l.pending.Keys|; }
    case Refuse(q,w) => assert |l.pending.Keys-{q}| <= |l.pending.Keys|;
    case Exit(q) => assert |l.running-{q}| <= |l.running|;
    case _ =>
}

function Run(s: State, ops: seq<Act>): State
  decreases |ops|
{
  if |ops| == 0 then s else Run(Apply(s,ops[0]),ops[1..])
}

lemma Schedules(s: State, ops: seq<Act>)
  requires Consistent(s)
  ensures Consistent(Run(s,ops)) && Capacity(Run(s,ops).log)
  ensures s.retired <= Run(s,ops).retired && s.log.now <= Run(s,ops).log.now
  ensures s.here != Run(s,ops).here ==> s.here in Run(s,ops).retired
  ensures s.here == Run(s,ops).here ==> s.log.committed <= Run(s,ops).log.committed
  decreases |ops|
{
  if |ops| != 0 {
    Change(s,ops[0]);
    Schedules(Apply(s,ops[0]),ops[1..]);
  }
}

lemma NoReplay(s: State, q: Request, w: nat, attempts: seq<Act>, next: nat)
  requires Consistent(s) && CanRelease(s,q,w)
  ensures var final := Run(Apply(s,Release(q,w)),attempts);
    !Free(final,q) && !CanRelease(final,q,next)
{
  Change(s,Release(q,w));
  var started := Apply(s,Release(q,w));
  Schedules(started,attempts);
  var last := Run(started,attempts);
  if last.here == started.here {
    assert q in last.log.committed;
    if Free(last,q) { NeverAnswered(last,q); }
    assert q !in last.log.pending;
  }
}

lemma OnRelease(s: State, q: Request, w: nat)
  requires Consistent(s)
  requires Apply(s,Release(q,w)) != s
  ensures q.destination == s.here && q.source.account == s.here.account && q.source.machine != s.here.machine
  ensures q.source.sign !in s.policy.localSigners && q.source in s.policy.compared
  ensures s.policy.intact && s.policy.enabled && (q.wide ==> s.policy.modes)
  ensures Gap(s.log.now,q.stamp) <= 300000 && Mine(s.log,q,w) && q !in s.log.committed
  ensures |s.log.running| < 3 && |s.log.recent.Keys| < 10
  ensures Capacity(Apply(s,Release(q,w)).log)
{
  Change(s,Release(q,w));
  assert Gap(q.stamp,s.log.now) == Gap(s.log.now,q.stamp);
}

lemma OldGate(s: State, q: Request, w: nat) returns (changed: State)
  requires Consistent(s) && Free(s,q)
  ensures Mine(changed.log,q,w) && q in changed.log.answered && changed.log.answered[q] == changed.log.now
  ensures !changed.policy.enabled && !CanRelease(changed,q,w)
  ensures Commit(changed.log,q).running != changed.log.running
{
  NeverAnswered(s,q);
  var reserved := Apply(s,Reserve(q,w));
  changed := Apply(reserved,Policy(s.policy.(enabled:=false)));
}

lemma NormalStart() returns (s: State, q: Request)
  ensures Consistent(s) && Free(s,q)
  ensures CanRelease(Apply(s,Reserve(q,8)),q,8)
  ensures q in Run(s,[Reserve(q,8),Release(q,8)]).log.running
{
  var guest := Identity(1,2,3,4);
  var here := Identity(1,1,1,2);
  q := Request(77,here,guest,0,true);
  s := State(here,{},Control(true,true,true,{guest},{1}),Clear(0));
  var started := Apply(s,Reserve(q,8));
  assert CanRelease(started,q,8);
  assert Run(started,[Release(q,8)]) == Apply(started,Release(q,8));
}
