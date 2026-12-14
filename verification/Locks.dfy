// One lock path and one invite generation. A positive token names a unique
// acquisition, even for consecutive users of a PID. Zero denotes no marker.
// The filesystem linearizes rename, unlink of a named marker, and rmdir of an
// empty directory. Preparing an unpublished directory has no shared effect.
datatype LockAction =
  Acquire(token: nat) | Inspect(token: nat) | Consume(token: nat)
  | Release(token: nat) | Death(token: nat) | ObserveDead(token: nat)
  | Reclaim(token: nat) | RemoveEmpty | Wait | CancelWait

datatype Mutex = Mutex(marker: nat, issued: set<nat>, inside: set<nat>, exited: set<nat>,
                       observed: set<nat>, loaded: set<nat>, commits: seq<nat>)

ghost function Idle(): Mutex {
  Mutex(0,{},{},{},{},{},[])
}

predicate CanRecover(definitelyGone: bool) { definitelyGone }

ghost function Advance(s: Mutex, a: LockAction): Mutex {
  match a
    case Acquire(k) =>
      if k > 0 && k !in s.issued && s.marker == 0 then
        s.(marker := k, issued := s.issued + {k}, inside := s.inside + {k})
      else s
    case Inspect(k) =>
      if k in s.inside && |s.commits| == 0 then s.(loaded := s.loaded + {k}) else s
    case Consume(k) =>
      if k in s.loaded then s.(commits := s.commits + [k], loaded := s.loaded - {k}) else s
    case Release(k) =>
      if k in s.inside then s.(marker := 0, inside := s.inside - {k}, loaded := s.loaded - {k}) else s
    case Death(k) =>
      if k in s.issued then
        s.(inside := s.inside - {k}, loaded := s.loaded - {k}, exited := s.exited + {k})
      else s
    case ObserveDead(k) =>
      if s.marker == k && CanRecover(k in s.exited) then s.(observed := s.observed + {k}) else s
    case Reclaim(k) =>
      if k in s.observed && s.marker == k then s.(marker := 0) else s
    case RemoveEmpty => s
    case Wait => s
    case CancelWait => s
}

ghost predicate Exclusive(s: Mutex) {
  0 !in s.issued && s.observed <= s.exited <= s.issued &&
  s.loaded <= s.inside <= s.issued && s.exited !! s.inside &&
  (s.marker != 0 ==> s.marker in s.issued && (s.marker in s.inside || s.marker in s.exited)) &&
  (forall k <- s.inside :: s.marker == k) &&
  |s.commits| <= 1 && (|s.commits| != 0 ==> s.loaded == {})
}

lemma LockStep(s: Mutex, a: LockAction)
  requires Exclusive(s)
  ensures Exclusive(Advance(s,a))
  ensures s.commits <= Advance(s,a).commits
  ensures a.Reclaim? && a.token != s.marker ==> Advance(s,a) == s
  ensures a.Wait? || a.CancelWait? || a.RemoveEmpty? ==> Advance(s,a) == s
  ensures a.Acquire? && s.inside != {} ==> Advance(s,a) == s
{
  if s.inside != {} {
    var k :| k in s.inside;
    assert k == s.marker && k != 0;
    assert s.inside == {k};
  }
  match a {
    case Acquire(k) =>
      if k !in s.issued { assert k !in s.exited; }
    case Consume(k) =>
      if k in s.loaded { assert s.loaded == {k}; }
    case Reclaim(k) =>
      if k in s.observed && s.marker == k { assert s.inside == {}; }
    case Inspect(k) =>
    case Release(k) =>
    case Death(k) =>
    case ObserveDead(k) =>
    case RemoveEmpty =>
    case Wait =>
    case CancelWait =>
  }
}

ghost function Executed(steps: seq<LockAction>): Mutex
  decreases |steps|
{
  if |steps| == 0 then Idle() else Advance(Executed(steps[..|steps|-1]),steps[|steps|-1])
}

lemma LockSafety(steps: seq<LockAction>)
  ensures Exclusive(Executed(steps))
  ensures |Executed(steps).inside| <= 1 && |Executed(steps).commits| <= 1
  decreases |steps|
{
  if |steps| > 0 {
    var pre := steps[..|steps|-1];
    LockSafety(pre);
    LockStep(Executed(pre),steps[|steps|-1]);
  }
  var s := Executed(steps);
  if s.inside != {} {
    var k :| k in s.inside;
    assert s.inside == {k};
  }
}

lemma RecoverAfterDeath(s: Mutex, next: nat)
  requires Exclusive(s) && s.marker in s.exited && next > 0 && next !in s.issued
  ensures Advance(Advance(Advance(s,ObserveDead(s.marker)),Reclaim(s.marker)),Acquire(next)).inside == {next}
{
  var observed := Advance(s,ObserveDead(s.marker));
  var reclaimed := Advance(observed,Reclaim(s.marker));
  LockStep(s,ObserveDead(s.marker));
  LockStep(observed,Reclaim(s.marker));
  assert reclaimed.marker == 0 && reclaimed.inside == {};
}

lemma StaleCleanupExample()
{
  var a := Advance(Idle(),Acquire(1));
  var seen := Advance(Advance(a,Death(1)),ObserveDead(1));
  var next := Advance(Advance(seen,Reclaim(1)),Acquire(2));
  var delayed := Advance(Advance(next,Reclaim(1)),RemoveEmpty);
  assert delayed.inside == {2} && delayed.marker == 2;
  var saved := Advance(Advance(delayed,Inspect(2)),Consume(2));
  assert saved.commits == [2];
}
