// A normalized address assertion and the optional signed statement
// from the key occupying that address. Timestamps are ordered instants.
datatype Assertion = Assertion(peer: Peer, stamp: nat, proof: Recipe)
datatype Departure = NoneFound | Forwarded(next: Assertion)
datatype LookupMode = Contact | ReplyTo(keys: Pair)

ghost predicate Occupant(b: Book, target: Peer, k: Pair) {
  HoldsAt(b,k,target.addr) && k != target.keys
}

ghost predicate Certificate(t: Trace, a: Assertion) {
  SignedAddress(Learn(t,a.proof),a.peer) &&
  (Learn(t,a.proof) == Signature(a.peer.keys.sign,Install(a.peer)) ||
    exists p: Peer :: Learn(t,a.proof) == Signature(a.peer.keys.sign,Rename(p,a.peer,a.stamp)))
}

ghost predicate Withdrawn(t: Trace, b: Book, target: Peer, k: Pair, evidence: Departure) {
  k in b && evidence.Forwarded? &&
  var n := evidence.next;
  n.peer.keys == k && n.peer.addr.account == b[k].name.account && n.peer.addr != target.addr &&
  Certificate(t,n) && n.stamp >= b[k].stamp &&
  (forall j <- b.Keys :: HoldsAt(b,j,n.peer.addr) ==> j == k || j == target.keys)
}

ghost predicate Departures(t: Trace, b: Book, target: Peer, evidence: Departure) {
  forall k <- b.Keys :: Occupant(b,target,k) ==> Withdrawn(t,b,target,k,evidence)
}

ghost predicate AuthorizedSend(t: Trace, b: Book, asked: Address, depth: nat,
                               a: Assertion, move: Departure, mode: LookupMode, optIn: bool) {
  var q := a.peer;
  MayPlace(Reaches(asked,depth,q.addr),Certificate(t,a),mode.Contact? || mode.keys == q.keys,
    q.keys in b, q.keys in b && b[q.keys].stamp <= a.stamp,
    q.keys in b && b[q.keys].status == Mismatch,
    exists k <- b.Keys :: Occupant(b,q,k), Departures(t,b,q,move), optIn)
}

ghost function Relocate(b: Book, q: Peer, move: Departure): Book {
  map k <- b ::
    if Occupant(b,q,k) && move.Forwarded? then
      b[k].(name:=move.next.peer.addr,stamp:=move.next.stamp)
    else b[k]
}

ghost function AcceptAddress(b: Book, a: Assertion, move: Departure): Book {
  var q := a.peer;
  var state := if q.keys in b then b[q.keys].status else Unchecked;
  Relocate(b,q,move)[q.keys:=PinRecord(q.addr,true,state,a.stamp)]
}

lemma LookupAuthority(t: Trace, b: Book, asked: Address, depth: nat, a: Assertion, move: Departure,
                     mode: LookupMode, optIn: bool)
  requires Run(t) && AuthorizedSend(t,b,asked,depth,a,move,mode,optIn)
  ensures Reaches(asked,depth,a.peer.addr) && Statement(t,a.peer)
  ensures mode.ReplyTo? ==> mode.keys == a.peer.keys
  ensures a.peer.keys.sign.Local? ==> Genuine(a.peer)
  ensures a.peer.keys !in b ==> optIn
  ensures a.peer.keys in b ==> b[a.peer.keys].status != Mismatch && b[a.peer.keys].stamp <= a.stamp
  ensures Departures(t,b,a.peer,move)
{
  AddressOrigin(t,a.proof,a.peer);
  if !Departures(t,b,a.peer,move) {
    var k :| k in b.Keys && Occupant(b,a.peer,k) && !Withdrawn(t,b,a.peer,k,move);
    assert exists p <- b.Keys :: Occupant(b,a.peer,p);
  }
}

lemma OccupiedAddress(t: Trace, b: Book, asked: Address, depth: nat, a: Assertion,
                      mode: LookupMode, optIn: bool, k: Pair, move: Departure)
  requires Run(t) && AuthorizedSend(t,b,asked,depth,a,move,mode,optIn)
  requires HoldsAt(b,k,a.peer.addr) && k != a.peer.keys
  ensures move.Forwarded? && move.next.peer.keys == k && move.next.peer.addr != a.peer.addr
  ensures move.next.peer.addr.account == a.peer.addr.account && move.next.stamp >= b[k].stamp
  ensures Statement(t,move.next.peer) && (k.sign.Local? ==> Genuine(move.next.peer))
  ensures !AuthorizedSend(t,b,asked,depth,a,NoneFound,mode,optIn)
{
  LookupAuthority(t,b,asked,depth,a,move,mode,optIn);
  assert Occupant(b,a.peer,k);
  assert Withdrawn(t,b,a.peer,k,move);
  AddressOrigin(t,move.next.proof,move.next.peer);
  if AuthorizedSend(t,b,asked,depth,a,NoneFound,mode,optIn) {
    LookupAuthority(t,b,asked,depth,a,NoneFound,mode,optIn);
    assert Withdrawn(t,b,a.peer,k,NoneFound);
  }
}

lemma PlacementRecord(t: Trace, b: Book, a: Assertion, move: Departure, k: Pair)
  requires k in b && Departures(t,b,a.peer,move)
  requires a.peer.keys in b ==> b[a.peer.keys].stamp <= a.stamp
  ensures var result := AcceptAddress(b,a,move);
    k in result && result[k].status == b[k].status && result[k].stamp >= b[k].stamp &&
    (k != a.peer.keys ==> result[k].placed == b[k].placed) &&
    (k != a.peer.keys && !Occupant(b,a.peer,k) ==> result[k] == b[k]) &&
    (Occupant(b,a.peer,k) ==>
      move.Forwarded? && result[k].name == move.next.peer.addr &&
      result[k].name != a.peer.addr)
{
  if Occupant(b,a.peer,k) { assert Withdrawn(t,b,a.peer,k,move); }
}

lemma DifferentLocations(t: Trace, b: Book, a: Assertion, move: Departure, x: Pair, y: Pair)
  requires DistinctNames(b) && Departures(t,b,a.peer,move)
  requires a.peer.keys in b ==> b[a.peer.keys].stamp <= a.stamp
  requires var next := AcceptAddress(b,a,move);
    x in next && y in next && next[x].placed && next[y].placed && next[x].name == next[y].name
  ensures x == y
{
  if x == y { return; }
  var q := a.peer;
  var next := AcceptAddress(b,a,move);
  if x != q.keys { PlacementRecord(t,b,a,move,x); }
  if y != q.keys { PlacementRecord(t,b,a,move,y); }
  if x == q.keys || y == q.keys {
    var z := if x == q.keys then y else x;
    if !Occupant(b,q,z) { assert HoldsAt(b,z,q.addr); }
  } else if Occupant(b,q,x) || Occupant(b,q,y) {
    var oldKey := if Occupant(b,q,x) then x else y;
    var other := if oldKey == x then y else x;
    assert Withdrawn(t,b,q,oldKey,move);
    assert !Occupant(b,q,other);
    assert HoldsAt(b,other,move.next.peer.addr);
  } else {
    assert HoldsAt(b,y,b[x].name);
  }
}

lemma PlaceAndMove(t: Trace, b: Book, asked: Address, depth: nat, a: Assertion, move: Departure,
                   mode: LookupMode, optIn: bool)
  requires Run(t) && DistinctNames(b) && AuthorizedSend(t,b,asked,depth,a,move,mode,optIn)
  ensures var result := AcceptAddress(b,a,move);
    DistinctNames(result) && HoldsAt(result,a.peer.keys,a.peer.addr) &&
    result.Keys == b.Keys + {a.peer.keys} && result[a.peer.keys].status != Mismatch &&
    (a.peer.keys !in b ==> result[a.peer.keys].status == Unchecked) &&
    (forall k <- b :: result[k].stamp >= b[k].stamp && result[k].status == b[k].status)
  ensures TrustedEntries(b) ==> TrustedEntries(AcceptAddress(b,a,move))
{
  LookupAuthority(t,b,asked,depth,a,move,mode,optIn);
  var c := AcceptAddress(b,a,move);
  assert Relocate(b,a.peer,move).Keys == b.Keys;
  assert c.Keys == b.Keys + {a.peer.keys};
  forall x,y | x in c && y in c && c[x].placed && HoldsAt(c,y,c[x].name)
    ensures x == y
  {
    DifferentLocations(t,b,a,move,x,y);
  }
  forall k <- b ensures c[k].stamp >= b[k].stamp && c[k].status == b[k].status {
    PlacementRecord(t,b,a,move,k);
  }
  if TrustedEntries(b) {
    forall k <- c | c[k].status == Compared ensures k.sign.Local? && k.sign == k.box {
      assert k in b && b[k].status == Compared;
    }
  }
}

lemma SwappedNames()
  returns (t: Trace, before: Book, after: Book, incoming: Assertion, move: Departure)
  ensures Run(t) && DistinctNames(before) && DistinctNames(after)
  ensures AuthorizedSend(t,before,incoming.peer.addr,3,incoming,move,Contact,false)
  ensures after == AcceptAddress(before,incoming,move)
  ensures move.Forwarded? && move.next.peer.keys != incoming.peer.keys
  ensures HoldsAt(before,incoming.peer.keys,move.next.peer.addr) && HoldsAt(before,move.next.peer.keys,incoming.peer.addr)
  ensures HoldsAt(after,incoming.peer.keys,incoming.peer.addr) && HoldsAt(after,move.next.peer.keys,move.next.peer.addr)
  ensures after[incoming.peer.keys].status == Compared && after[move.next.peer.keys].status == Mismatch
{
  var a := ExamplePeer(1);
  var b := ExamplePeer(2);
  var c := a.(addr:=b.addr);
  var d := b.(addr:=a.addr);
  t := [];
  assert Run(t) by { reveal Run(); }
  Extend(t,Install(a));
  t := t+[Install(a)];
  Extend(t,Install(b));
  t := t+[Install(b)];
  Extend(t,Rename(a,c,1));
  t := t+[Rename(a,c,1)];
  assert forall i: nat :: (i < |t| && t[i].Rename? && t[i].p.keys == b.keys) ==> t[i].stamp <= 1 by {
    forall i: nat | i < |t| && t[i].Rename? && t[i].p.keys == b.keys ensures t[i].stamp <= 1 {
      assert i == 0 || i == 1 || i == 2;
    }
  }
  Extend(t,Rename(b,d,1));
  t := t+[Rename(b,d,1)];
  before := map[a.keys:=PinRecord(a.addr,true,Compared,0),b.keys:=PinRecord(b.addr,true,Mismatch,0)];
  incoming := Assertion(c,1,Published(2));
  move := Forwarded(Assertion(d,1,Published(3)));
  assert Learn(t,incoming.proof) == Signature(a.keys.sign,Rename(a,c,1));
  assert Learn(t,move.next.proof) == Signature(b.keys.sign,Rename(b,d,1));
  assert Certificate(t,incoming) && Certificate(t,move.next);
  assert before.Keys == {a.keys,b.keys};
  assert DistinctNames(before);
  assert Withdrawn(t,before,c,b.keys,move);
  assert Departures(t,before,c,move);
  assert AuthorizedSend(t,before,c.addr,3,incoming,move,Contact,false);
  PlaceAndMove(t,before,c.addr,3,incoming,move,Contact,false);
  PlacementRecord(t,before,incoming,move,b.keys);
  after := AcceptAddress(before,incoming,move);
}
