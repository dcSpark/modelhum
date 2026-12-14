// The watcher prunes old answers. For any single signed request, two
// checks that pass the age test must occur inside one retention window.
lemma Retention(sentAt: nat, first: nat, again: nat, keep: nat)
  requires keep > 600000 && first <= again
  requires Distance(first,sentAt) <= 300000 && Distance(again,sentAt) <= 300000
  ensures first > again - keep
{
}

ghost predicate Reserved(a: map<nat,nat>, id: nat, now: nat, keep: nat) {
  id in a && a[id] > now - keep
}

ghost function Prune(a: map<nat,nat>, now: nat, keep: nat): map<nat,nat> {
  map id <- a.Keys | a[id] > now - keep :: a[id]
}

lemma CannotReplay(a: map<nat,nat>, id: nat, stamp: nat, sentAt: nat, now: nat, keep: nat)
  requires stamp <= now && keep > 600000 && Distance(stamp,sentAt) <= 300000
  ensures !CanStart(true,true,true,true,true,Distance(now,sentAt),false,
                    id in Prune(a[id := stamp],now,keep),0,0)
{
  if Distance(now,sentAt) <= 300000 {
    Retention(sentAt,stamp,now,keep);
    assert Reserved(a[id := stamp],id,now,keep);
  }
}

lemma ReserveCapacity(active: nat, recent: nat, pending: nat)
  requires CanStart(true,true,true,true,true,0,false,false,pending + active,pending + recent)
  ensures pending + 1 + active <= 3 && pending + 1 + recent <= 10
{
}

// A timestamp cannot distinguish a slow process from a crashed one.
// Keep the old 120-second rule as a negative control for LockSafety.
predicate OldMayReap(live: bool, elapsed: nat) {
  !live || elapsed > 120000
}

datatype ClaimState = ClaimState(owner: nat, readers: set<nat>, secretAvailable: bool, winners: set<nat>)
ghost function Enter(s: ClaimState, worker: nat, elapsed: nat): ClaimState {
  if s.owner == 0 || OldMayReap(true,elapsed) then
    s.(owner := worker, readers := if s.secretAvailable then s.readers + {worker} else s.readers)
  else s
}

ghost function Complete(s: ClaimState, worker: nat): ClaimState {
  if worker in s.readers then
    s.(owner := 0, readers := s.readers - {worker}, secretAvailable := false, winners := s.winners + {worker})
  else s
}

lemma OldLiveOwnerTimeout() returns (s: ClaimState)
  ensures s.winners == {1,2}
{
  var empty := ClaimState(0,{},true,{});
  var first := Enter(empty,1,0);
  var both := Enter(first,2,120001);
  assert both.readers == {1,2};
  s := Complete(Complete(both,2),1);
}
