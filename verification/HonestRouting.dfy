// This progress argument uses a responsive, correct directory with no
// removal or reuse. The hostile-directory safety results do not rely on it.
datatype NamedKeys = NamedKeys(latest: map<Pair,Assertion>, used: map<Address,Pair>)

ghost predicate StableNames(t: Trace, d: NamedKeys) {
  forall k <- d.latest ::
    var a := d.latest[k];
    Genuine(a.peer) && Certificate(t,a) && a.peer.keys == k &&
    a.peer.addr in d.used && d.used[a.peer.addr] == k
}

ghost predicate AlignedBook(b: Book, d: NamedKeys) {
  DistinctNames(b) && b.Keys <= d.latest.Keys &&
  forall k <- b ::
    b[k].status != Mismatch && b[k].stamp <= d.latest[k].stamp &&
    (b[k].placed ==> (b[k].name in d.used && d.used[b[k].name] == k))
}

lemma NewName(t: Trace, d: NamedKeys, b: Book, a: Assertion)
  returns (next: NamedKeys)
  requires StableNames(t,d) && AlignedBook(b,d)
  requires Genuine(a.peer) && Certificate(t,a)
  requires a.peer.keys in d.latest ==> d.latest[a.peer.keys].stamp <= a.stamp
  requires a.peer.addr !in d.used
  ensures StableNames(t,next) && AlignedBook(b,next)
  ensures next.latest == d.latest[a.peer.keys:=a] && next.used == d.used[a.peer.addr:=a.peer.keys]
{
  next := NamedKeys(d.latest[a.peer.keys:=a],d.used[a.peer.addr:=a.peer.keys]);
  forall k <- next.latest
    ensures var x := next.latest[k];
      Genuine(x.peer) && Certificate(t,x) && x.peer.keys == k &&
      x.peer.addr in next.used && next.used[x.peer.addr] == k
  {
    if k != a.peer.keys {
      assert d.latest[k].peer.addr in d.used;
    }
  }
}

// A correct reply either sends or asks the person about an unknown key.
lemma RefusalReason(t: Trace, d: NamedKeys, b: Book, k: Pair, asked: Address,
                    depth: nat, optIn: bool, mode: LookupMode)
  requires StableNames(t,d) && AlignedBook(b,d) && k in d.latest
  requires Reaches(asked,depth,d.latest[k].peer.addr)
  requires mode.Contact? || mode.keys == k
  ensures AuthorizedSend(t,b,asked,depth,d.latest[k],NoneFound,mode,optIn) <==> k in b || optIn
{
  var a := d.latest[k];
  assert a.peer.keys == k && Certificate(t,a);
  assert a.peer.addr in d.used && d.used[a.peer.addr] == k;
  assert !(exists p <- b.Keys :: Occupant(b,a.peer,p)) by {
    if exists p <- b.Keys :: Occupant(b,a.peer,p) {
      var p :| p in b.Keys && Occupant(b,a.peer,p);
      assert d.used[b[p].name] == p;
    }
  }
}

lemma FollowHonestRename(t: Trace, d: NamedKeys, b: Book, k: Pair, asked: Address,
                         depth: nat, optIn: bool)
  returns (after: Book)
  requires Run(t) && StableNames(t,d) && AlignedBook(b,d) && k in d.latest
  requires Reaches(asked,depth,d.latest[k].peer.addr) && (k in b || optIn)
  ensures AuthorizedSend(t,b,asked,depth,d.latest[k],NoneFound,Contact,optIn)
  ensures after == AcceptAddress(b,d.latest[k],NoneFound) && AlignedBook(after,d)
  ensures HoldsAt(after,k,d.latest[k].peer.addr)
  ensures k in b ==> after[k].status == b[k].status
{
  RefusalReason(t,d,b,k,asked,depth,optIn,Contact);
  var a := d.latest[k];
  PlaceAndMove(t,b,asked,depth,a,NoneFound,Contact,optIn);
  after := AcceptAddress(b,a,NoneFound);
  assert a.peer.keys == k;
  forall j <- after
    ensures after[j].status != Mismatch && after[j].stamp <= d.latest[j].stamp
    ensures after[j].placed ==> after[j].name in d.used && d.used[after[j].name] == j
  {
    if j != k { assert after[j] == b[j]; }
  }
}

type Comparison = Pair -> seq<nat>

lemma MismatchIdentifiesDifferentKeys(d: NamedKeys, b: Book, k: Pair, code: Comparison, address: Address)
  requires HoldsAt(b,k,address)
  requires forall p <- d.latest :: code(k) != code(p)
  ensures exists p <- b.Keys :: HoldsAt(b,p,address) && p !in d.latest.Keys
  ensures !AlignedBook(b,d)
{
  if k in d.latest { assert code(k) != code(k); }
}

// A person can actually compare one pair at a time. A mismatch says
// nothing about a different agent elsewhere in the directory.
lemma OneComparison(pinned: Peer, intended: Peer, code: Comparison)
  requires code(pinned.keys) != code(intended.keys)
  ensures pinned.keys != intended.keys
{}

lemma ComparedPair(pinned: Peer, intended: Peer, code: Comparison, feasible: set<Pair>)
  requires pinned.keys in feasible && intended.keys in feasible
  requires forall k <- feasible :: code(k) == code(intended.keys) ==> k == intended.keys
  requires code(pinned.keys) == code(intended.keys)
  ensures pinned.keys == intended.keys
{}

lemma RememberedOpens(f: ReadFacts)
  requires !f.relabelled && f.decrypted && (f.sameBox || f.sameAddress)
  requires f.remembered
  ensures ShowsSealed(f) <==> !f.mismatch
{}

// Signing-key lookup precedes all directory requests on an old message.
// An unrelated directory answer cannot make a genuine old signature fail.
lemma OldSignature(t: Trace, m: Letter, sender: Peer, packet: Recipe, book: Book, f: ReadFacts)
  requires Run(t) && m.from.keys.sign.Local?
  requires m.from.keys.sign == sender.keys.sign && Genuine(sender)
  requires Learn(t,packet) == Signature(sender.keys.sign,Send(m))
  requires sender.keys in book && f.remembered
  requires f.mismatch == (book[sender.keys].status == Mismatch)
  requires !f.relabelled && f.decrypted && (f.sameAddress || f.sameBox)
  ensures m.from.keys == sender.keys && Send(m) in t
  ensures !ShowsSealed(f) ==> book[sender.keys].status == Mismatch
{
  SignatureOrigin(t,packet,sender.keys.sign,Send(m));
  var i := Origin(t,Send(m));
  LocalOrigin(t[..i],m.from);
  RememberedOpens(f);
}

lemma OnlyForeignKeyCanImpersonate(t: Trace, m: Letter, packet: Recipe)
  requires Run(t) && Learn(t,packet) == Signature(m.from.keys.sign,Send(m))
  requires Send(m) !in t
  ensures m.from.keys.sign.Foreign?
{
  if m.from.keys.sign.Local? { SignatureOrigin(t,packet,m.from.keys.sign,Send(m)); }
}

lemma FirstUseRisk(t: Trace, packets: seq<Recipe>, b: Book, a: Assertion, move: Departure,
                   i: nat, asked: Address, depth: nat, optIn: bool, r: Recipe, k: Pair)
  requires PacketRun(t,packets) && i < |t| && t[i].Send? && t[i].letter.dest == a.peer
  requires AuthorizedSend(t[..i],b,asked,depth,a,move,Contact,optIn)
  requires Learn(t,r) == Content(i)
  requires HoldsAt(b,k,a.peer.addr) && k.sign.Local?
  ensures a.peer.keys.sign.Foreign? && move.Forwarded? && move.next.peer.keys == k
  ensures move.next.peer.addr != a.peer.addr && move.next.stamp >= b[k].stamp
  ensures Statement(t[..i],move.next.peer)
{
  PacketSecurity(t,packets,i,r,0);
  if a.peer.keys.sign.Local? { DirectWire(t,packets,i,r); }
  Prefix(t,i);
  OccupiedAddress(t[..i],b,asked,depth,a,Contact,optIn,k,move);
}
