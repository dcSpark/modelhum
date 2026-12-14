datatype EndpointFact =
  OwnsOnFirstUse | LatestAddress | LatestRoster | WasDelivered | WasRead | RemoteNameApproved | NoReadAfterRetirement

ghost function Truth(d: EndpointFact, w: World): bool {
  match d
    case OwnsOnFirstUse => B() in w.owners && w.owners[B()] == Bob
    case LatestAddress => Statement() in w.issued &&
      (forall c <- w.issued :: c.AtAddress? && c.key == B() ==> c.issued <= Statement().issued)
    case LatestRoster => Root() in w.issued &&
      !(exists c <- w.issued :: c.Roster? && c.room == 8 && c.predecessor == 1)
    case WasDelivered => Deliver(B(),7) in w.hidden
    case RemoteNameApproved => Authorize(Bob,25) in w.hidden
    case WasRead => Opened(B(),7) in w.hidden
    case NoReadAfterRetirement =>
      forall i: nat, j: nat :: i < j < |w.hidden| && w.hidden[i] == Retire(B()) ==> w.hidden[j] != Opened(B(),7)
}

lemma EndpointLimit(d: EndpointFact, observer: Observer, tape: nat, tapes: seq<nat>)
    returns (a: World, b: World)
  ensures Possible(a) && Possible(b) && a.seen == b.seen
  ensures Truth(d,a) && !Truth(d,b)
  ensures observer(a.seen,tape) != Truth(d,a) || observer(b.seen,tape) != Truth(d,b)
  ensures Errors(observer,w => Truth(d,w),a,tapes) + Errors(observer,w => Truth(d,w),b,tapes) == |tapes|
{
  match d {
    case OwnsOnFirstUse =>
      a,b := FirstUsePair();
    case LatestAddress =>
      a,b := FreshStatementPair();
      assert a.issued == Known();
      assert AtAddress(B(),22,11) in b.issued;
    case LatestRoster =>
      a,b := WithheldRemovalPair();
      assert a.issued == Known();
      assert Roster(A(),8,1,{A()}) in b.issued;
    case WasDelivered =>
      a,b := DeliveryPair(false);
    case RemoteNameApproved =>
      a,b := RemoteNamePair();
    case WasRead =>
      a,b := DeliveryPair(true);
    case NoReadAfterRetirement =>
      a,b := AfterRemovalPair();
      assert b.hidden[1] == Retire(B()) && b.hidden[3] == Opened(B(),7);
      assert !Truth(d,b);
  }
  assert Truth(d,a) && !Truth(d,b);
  var fact: Property := w => Truth(d,w);
  Indistinguishable(a,b,fact,observer,tape);
  RandomizedLowerBound(a,b,fact,observer,tapes);
}

lemma ComparisonSeparates(w: World)
  requires Possible(w) && Compared(B(),Bob) in w.seen
  ensures Truth(OwnsOnFirstUse,w)
{
  assert B() in w.owners && w.owners[B()] == Bob;
}

// A malicious scheduler may keep withholding every packet. The witness
// extends at every step. Local retry can run at every tick.
datatype Network = Network(at: nat, pending: set<Certificate>, received: set<Certificate>, attempts: nat)
ghost predicate PermittedStep(s: Network, next: Network) {
  next.at == s.at+1 && next.attempts == s.attempts+1 &&
  next.received >= s.received && next.received <= s.received + s.pending &&
  next.pending == s.pending - next.received
}

ghost function Suppress(packet: Certificate, tick: nat): Network {
  Network(tick,{packet},{},tick)
}

lemma NoDeliveryDeadline(packet: Certificate, n: nat)
  ensures packet in Suppress(packet,0).pending
  ensures PermittedStep(Suppress(packet,n),Suppress(packet,n+1))
  ensures Suppress(packet,n).attempts == n && packet !in Suppress(packet,n).received
{}

lemma NoEventualDelivery(packet: Certificate) returns (run: nat -> Network)
  ensures packet in run(0).pending
  ensures forall n: nat :: PermittedStep(run(n),run(n+1))
  ensures forall n: nat :: run(n).attempts == n && packet !in run(n).received
{
  run := (n: nat) => Suppress(packet,n);
  forall n: nat
    ensures PermittedStep(run(n),run(n+1))
    ensures run(n).attempts == n && packet !in run(n).received
  {
    NoDeliveryDeadline(packet,n);
  }
}
