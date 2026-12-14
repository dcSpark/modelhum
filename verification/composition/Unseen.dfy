// Give the observer all other events, even evidence it would not normally
// have. The relay can withhold reports of the remote action in both runs.
datatype Observation = Silence | Seen(event: C.Event, packet: C.Recipe, evidence: Evidence)
datatype Alternative = Alternative(yes: Stream, no: Stream, after: nat, action: C.Event, observer: C.Pair)

ghost predicate PrivateStep(e: C.Event, who: C.Pair) {
  (e.Finish? && e.approval.req.newcomer.keys != who) ||
  (e.Launch? && e.letter.dest.keys != who) ||
  ((e.ReadRoom? || e.Display?) && e.side.self.keys != who)
}

ghost function Observe(h: History, i: nat, who: C.Pair): Observation
  requires i < |h.events| == |h.packets| == |h.evidence|
{
  var e := h.events[i];
  if e.Relay? || PrivateStep(e,who) then Silence else Seen(e,h.packets[i],h.evidence[i])
}

ghost function View(h: History, who: C.Pair): seq<Observation>
  requires |h.events| == |h.packets| == |h.evidence|
{
  seq(|h.events|,i => if 0 <= i < |h.events| then Observe(h,i,who) else Silence)
}

ghost predicate Concealed(f: Encoding, a: Alternative) {
  Continues(f,a.yes) && Continues(f,a.no) && PrivateStep(a.action,a.observer) &&
  forall n: nat ::
    View(a.yes(n),a.observer) == View(a.no(n),a.observer) &&
    (a.action in a.yes(n).events <==> a.after < n) &&
    a.action !in a.no(n).events
}

lemma EntryAt<T>(xs: seq<T>, extra: T, n: nat, j: nat)
  requires j < n
  ensures |Pad(xs,extra,n)| == n
  ensures Pad(xs,extra,n)[j] == (if j < |xs| then xs[j] else extra)
{
  PadStep(xs,extra,n);
}

lemma StopAfter<T>(xs: seq<T>, extra: T, stop: nat, n: nat, j: nat)
  requires stop <= |xs| && j < n
  ensures |Pad(Pad(xs,extra,stop),extra,n)| == n
  ensures Pad(Pad(xs,extra,stop),extra,n)[j] == (if j < stop then xs[j] else extra)
{
  EntryAt(Pad(xs,extra,stop),extra,n,j);
  if j < stop { EntryAt(xs,extra,stop,j); }
}

lemma CutStep(h: History, stop: nat, n: nat, j: nat)
  requires stop <= |h.events| == |h.evidence| == |h.packets| && j < n
  ensures var x := Wait(Wait(h,stop),n);
    n == |x.events| == |x.packets| == |x.evidence| &&
    (if j < stop then
      x.events[j] == h.events[j] && x.packets[j] == h.packets[j] && x.evidence[j] == h.evidence[j]
     else x.events[j] == C.Relay)
{
  StopAfter(h.events,C.Relay,stop,n,j);
  StopAfter(h.packets,C.Guess(0),stop,n,j);
  StopAfter(h.evidence,LocalInput,stop,n,j);
}

lemma SameReport(h: History, i: nat, who: C.Pair, n: nat, x: History, y: History)
  requires i < |h.events| == |h.evidence| == |h.packets| && h.events[i] !in h.events[..i]
  requires PrivateStep(h.events[i],who)
  requires x == Wait(Wait(h,i+1),n) && y == Wait(Wait(h,i),n)
  requires n == |x.events| == |x.packets| == |x.evidence| == |y.events| == |y.packets| == |y.evidence|
  ensures View(x,who) == View(y,who)
  ensures h.events[i] !in y.events && (h.events[i] in x.events <==> i < n)
{
  var e := h.events[i];
  forall j: nat | j < n
    ensures View(x,who)[j] == View(y,who)[j]
    ensures y.events[j] != e && (x.events[j] == e <==> i == j)
  {
    CutStep(h,i+1,n,j);
    CutStep(h,i,n,j);
    if j < i {
      assert h.events[j] == h.events[..i][j] && e != h.events[j];
    } else if j == i {
      assert x.events[j] == e && y.events[j] == C.Relay;
      assert Observe(x,j,who) == Silence && Observe(y,j,who) == Silence;
    } else { assert x.events[j] == y.events[j] == C.Relay; }
  }
  assert |View(x,who)| == n == |View(y,who)|;
  if e in y.events { var j :| 0 <= j < n && y.events[j] == e; }
  if e in x.events { var j :| 0 <= j < n && x.events[j] == e; }
  if i < n { assert x.events[i] == e; }
}

lemma Omit(f: Encoding, h: History, i: nat, who: C.Pair) returns (a: Alternative)
  requires Valid(f,h) && i < |h.events| && h.events[i] !in h.events[..i] && PrivateStep(h.events[i],who)
  ensures Concealed(f,a) && a.after == i && a.action == h.events[i] && a.observer == who
  ensures a.no(i).events == h.events[..i] && a.yes(i).events == h.events[..i]
{
  WaitingPrefix(f,h,i);
  WaitingPrefix(f,h,i+1);
  var yes := WaitForever(f,Wait(h,i+1));
  var no := WaitForever(f,Wait(h,i));
  a := Alternative(yes,no,i,h.events[i],who);
  assert h.events[..i+1][..i] == h.events[..i];
  forall n: nat
    ensures View(yes(n),who) == View(no(n),who)
    ensures h.events[i] !in no(n).events && (h.events[i] in yes(n).events <==> i < n)
  {
    PrefixValid(f,yes,n); PrefixValid(f,no,n);
    SameReport(h,i,who,n,yes(n),no(n));
  }
}

type Decide = (seq<Observation>,seq<nat>,nat) -> bool

lemma NoRemoteConfirmation(f: Encoding, a: Alternative, n: nat, reports: seq<nat>, tape: nat, test: Decide)
  requires Concealed(f,a) && a.after < n
  ensures var x := a.yes(n); var y := a.no(n);
    (test(View(x,a.observer),reports,tape) != (a.action in x.events)) ||
    (test(View(y,a.observer),reports,tape) != (a.action in y.events))
{
  assert View(a.yes(n),a.observer) == View(a.no(n),a.observer);
}
