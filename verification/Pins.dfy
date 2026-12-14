// One email namespace per book. A displaced key remains available for
// authenticating old messages but no longer holds its former name.
datatype Standing = Unchecked | Compared | Mismatch
datatype PinRecord = PinRecord(name: Address, placed: bool, status: Standing, stamp: nat)
type Book = map<Pair,PinRecord>
datatype Basis = First | Relocation | Replacement | Vouched | Agree | Disagree

ghost predicate HoldsAt(b: Book, k: Pair, addr: Address) {
  k in b && b[k].placed && b[k].name == addr
}

ghost predicate DistinctNames(b: Book) {
  forall k <- b.Keys, other <- b.Keys ::
    (b[k].placed && HoldsAt(b,other,b[k].name)) ==> k == other
}

ghost predicate Permitted(b: Book, q: Peer, time: nat, why: Basis) {
  var k := q.keys;
  var free := forall prior <- b.Keys :: HoldsAt(b,prior,q.addr) ==> prior == k;
  var newer := k !in b || time >= b[k].stamp;
  var allowed := k !in b || b[k].status != Mismatch;
  match why
    case Vouched => true
    case Replacement => newer && allowed
    case First => k !in b && free
    case Relocation => k in b && newer && free
    case Agree => k in b && free && newer
    case Disagree => k in b && free && newer
}

ghost function Place(b: Book, q: Peer, time: nat, why: Basis): Book {
  var k := q.keys;
  var priorStatus := if k in b then b[k].status else Unchecked;
  var status := if why == Agree then Compared else if why == Disagree then Mismatch
                else if why == Vouched && priorStatus != Mismatch then Compared else priorStatus;
  var stamp := if why == Vouched then (if k in b then b[k].stamp else 0) else time;
  var detached := map p <- b.Keys :: if HoldsAt(b,p,q.addr) then b[p].(placed := false) else b[p];
  detached[k := PinRecord(q.addr,true,status,stamp)]
}

lemma PinChange(b: Book, q: Peer, time: nat, why: Basis) returns (out: Book)
  requires DistinctNames(b) && Permitted(b,q,time,why)
  ensures out == Place(b,q,time,why) && DistinctNames(out)
  ensures out.Keys == b.Keys + {q.keys} && HoldsAt(out,q.keys,q.addr)
  ensures forall k <- b.Keys :: out[k].stamp >= b[k].stamp
  ensures forall k <- b.Keys :: (b[k].status == Mismatch && out[k].status != Mismatch) ==> (why == Agree && k == q.keys)
  ensures forall k <- b.Keys :: k != q.keys ==> out[k].status == b[k].status
  ensures forall k <- b.Keys :: (k != q.keys && HoldsAt(b,k,q.addr)) ==> (!out[k].placed && (why == Replacement || why == Vouched))
  ensures why == First ==> out[q.keys].status == Unchecked
  ensures why == Vouched ==> (out[q.keys].status == Mismatch || out[q.keys].status == Compared)
{
  out := Place(b,q,time,why);
  assert out.Keys == b.Keys + {q.keys};
  forall k,other | k in out && other in out && out[k].placed && HoldsAt(out,other,out[k].name)
    ensures k == other
  {
    if k != q.keys {
      assert HoldsAt(b,k,out[k].name) && out[k].name != q.addr;
    }
    if other != q.keys {
      assert HoldsAt(b,other,out[k].name) && out[k].name != q.addr;
    }
  }
}

datatype Binding = Binding(peer: Peer, at: nat, basis: Basis)
ghost function BookAt(initial: Book, steps: seq<Binding>, n: nat): Book
  requires n <= |steps|
  decreases n
{
  if n == 0 then initial else
    var s := steps[n-1];
    Place(BookAt(initial,steps,n-1),s.peer,s.at,s.basis)
}

ghost predicate PinHistory(initial: Book, steps: seq<Binding>) {
  DistinctNames(initial) &&
  forall i: nat :: i < |steps| ==> Permitted(BookAt(initial,steps,i),steps[i].peer,steps[i].at,steps[i].basis)
}

lemma PinHistorySafe(initial: Book, steps: seq<Binding>, n: nat)
  requires PinHistory(initial,steps) && n <= |steps|
  ensures DistinctNames(BookAt(initial,steps,n))
  decreases n
{
  if n > 0 {
    PinHistorySafe(initial,steps,n-1);
    var s := steps[n-1];
    var next := PinChange(BookAt(initial,steps,n-1),s.peer,s.at,s.basis);
    assert BookAt(initial,steps,n) == next;
  }
}

lemma MismatchStep(b: Book, s: Binding, k: Pair)
  requires DistinctNames(b) && Permitted(b,s.peer,s.at,s.basis)
  requires k in b && b[k].status == Mismatch
  requires s.peer.keys == k ==> s.basis != Agree
  ensures var next := Place(b,s.peer,s.at,s.basis); k in next && next[k].status == Mismatch
{
  var next := PinChange(b,s.peer,s.at,s.basis);
  assert k in next;
  assert next[k].status != Mismatch ==> s.basis == Agree && k == s.peer.keys;
}

lemma MismatchSurvives(initial: Book, steps: seq<Binding>, n: nat, k: Pair)
  requires PinHistory(initial,steps) && n <= |steps|
  requires k in initial && initial[k].status == Mismatch
  requires forall i: nat :: i < n && steps[i].peer.keys == k ==> steps[i].basis != Agree
  ensures k in BookAt(initial,steps,n) && BookAt(initial,steps,n)[k].status == Mismatch
  decreases n
{
  hide Place, Permitted, DistinctNames;
  if n > 0 {
    MismatchSurvives(initial,steps,n-1,k);
    PinHistorySafe(initial,steps,n-1);
    var s := steps[n-1];
    var prev := BookAt(initial,steps,n-1);
    assert s.peer.keys == k ==> s.basis != Agree;
    MismatchStep(prev,s,k);
    assert BookAt(initial,steps,n) == Place(prev,s.peer,s.at,s.basis);
  }
}

ghost predicate TrustedEntries(b: Book) {
  forall k <- b.Keys :: b[k].status == Compared ==> (k.sign.Local? && k.sign == k.box)
}

lemma TrustStep(prev: Book, s: Binding)
  requires TrustedEntries(prev) && DistinctNames(prev) && Permitted(prev,s.peer,s.at,s.basis)
  requires s.basis in {Agree,Vouched} ==> Genuine(s.peer)
  ensures TrustedEntries(Place(prev,s.peer,s.at,s.basis))
{
  var next := PinChange(prev,s.peer,s.at,s.basis);
  forall k | k in next && next[k].status == Compared
    ensures k.sign.Local? && k.sign == k.box
  {
    if k != s.peer.keys || s.basis !in {Agree,Vouched} {
      assert k in prev && prev[k].status == Compared;
    }
  }
}

ghost predicate Vetted(s: Binding) {
  s.basis in {Agree,Vouched} ==> Genuine(s.peer)
}

lemma TrustedKeys(initial: Book, steps: seq<Binding>, n: nat)
  requires TrustedEntries(initial) && PinHistory(initial,steps) && n <= |steps|
  requires forall i: nat :: i < |steps| ==> Vetted(steps[i])
  ensures TrustedEntries(BookAt(initial,steps,n))
  decreases n
{
  if n > 0 {
    TrustedKeys(initial,steps,n-1);
    PinHistorySafe(initial,steps,n-1);
    var s := steps[n-1];
    var prev := BookAt(initial,steps,n-1);
    assert Permitted(prev,s.peer,s.at,s.basis);
    assert Vetted(s);
    TrustStep(prev,s);
    assert BookAt(initial,steps,n) == Place(prev,s.peer,s.at,s.basis);
  }
}

lemma SendWithBook(t: Trace, i: nat, steps: seq<Binding>, r: Recipe)
  requires Run(t) && i < |t| && t[i].Send? && PinHistory(map[],steps)
  requires forall j: nat :: j < |steps| && steps[j].basis in {Agree,Vouched} ==> Recorded(t[..i],t[i].letter.from,steps[j].peer)
  requires HoldsAt(BookAt(map[],steps,|steps|),t[i].letter.dest.keys,t[i].letter.dest.addr)
  requires BookAt(map[],steps,|steps|)[t[i].letter.dest.keys].status == Compared
  ensures Learn(t,r) != Content(i)
{
  AtStep(t,i);
  var m := t[i].letter;
  forall j: nat | j < |steps|
    ensures Vetted(steps[j])
  {
    if steps[j].basis in {Agree,Vouched} {
      TrustOrigin(t[..i],m.from,steps[j].peer);
    }
  }
  assert TrustedEntries(map[]);
  TrustedKeys(map[],steps,|steps|);
  LocalOrigin(t[..i],m.from);
  assert m.dest.keys.box.Local?;
  assert LocalOnly(Recipients(t[i]));
  NoDerivation(t,r,Content(i));
}
