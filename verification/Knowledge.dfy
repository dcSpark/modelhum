// Per-transmission payload atoms exclude copies deliberately sent again.
// Public metadata is unrestricted. A Box abstracts the AEAD and every
// recipient's HPKE wrap of the fresh content key, including the sender's.
datatype Term = Public(n: nat) | Secret(n: nat) | Private(k: Key)
  | Content(n: nat) | RequestFields(n: nat)
  | Hash(arg: Term) | Mac(arg: Term, data: Term)
  | Both(left: Term, right: Term) | Box(slots: set<Key>, data: Term)

datatype Recipe = Observe(index: nat) | Guess(n: nat) | Own(serial: nat)
  | Combine(left: Recipe, right: Recipe) | Project(left: Recipe, first: bool)
  | Digest(left: Recipe) | Authenticate(left: Recipe, right: Recipe)
  | Encrypt(keys: set<Key>, left: Recipe) | Decrypt(left: Recipe, right: Recipe)

ghost function Recipients(e: Event): set<Key> {
  if e.Send? then {e.letter.from.keys.box,e.letter.dest.keys.box}
  else if e.Broadcast? && |e.post.view| > 0 then
    set side <- Last(e.post.view).roster.Keys :: side.self.keys.box
  else if e.Ask? && e.line.kind == Encrypted then {e.offered.box}
  else {}
}

ghost function Wire(e: Event, i: nat): Term {
  if e.Invite? then Hash(Secret(e.line.secret))
  else if e.Ask? then
    var proof := Mac(Secret(e.request.ticket),RequestFields(i));
    var req := Both(RequestFields(i),proof);
    Both(Hash(Secret(e.request.ticket)), if e.line.kind == Encrypted then Box(Recipients(e),req) else req)
  else if e.Send? || e.Broadcast? then Both(Public(i),Box(Recipients(e),Content(i)))
  else Public(i)
}

ghost function Learn(t: Trace, r: Recipe): Term
  decreases r
{
  match r
    case Observe(i) => if i < |t| then Wire(t[i],i) else Public(0)
    case Guess(n) => Public(n)
    case Own(n) => Private(Foreign(n))
    case Combine(a,b) => Both(Learn(t,a),Learn(t,b))
    case Project(a,f) =>
      var x := Learn(t,a);
      if x.Both? then (if f then x.left else x.right) else Public(0)
    case Digest(a) => Hash(Learn(t,a))
    case Authenticate(a,b) => Mac(Learn(t,a),Learn(t,b))
    case Encrypt(keys,a) => Box(keys,Learn(t,a))
    case Decrypt(a,b) =>
      var x := Learn(t,a);
      var y := Learn(t,b);
      if x.Box? && y.Private? && y.k in x.slots then x.data else Public(0)
}

ghost predicate LocalOnly(keys: set<Key>) {
  forall k <- keys :: k.Local?
}

ghost predicate Shielded(x: Term, atom: Term)
  decreases x
{
  x != atom && (x.Private? ==> x.k.Foreign?) &&
  (x.Both? ==> Shielded(x.left,atom) && Shielded(x.right,atom)) &&
  (x.Box? && !LocalOnly(x.slots) ==> Shielded(x.data,atom))
}

ghost predicate Protected(t: Trace, atom: Term) {
  atom.Secret? || (atom.Private? && atom.k.Local?) ||
  (atom.Content? && atom.n < |t| && LocalOnly(Recipients(t[atom.n]))) ||
  (atom.RequestFields? && atom.n < |t| && t[atom.n].Ask? &&
    t[atom.n].line.kind == Encrypted && LocalOnly(Recipients(t[atom.n])))
}

lemma WireSafe(t: Trace, i: nat, atom: Term)
  requires i < |t| && Protected(t,atom)
  ensures Shielded(Wire(t[i],i),atom)
{
  var e := t[i];
  if e.Ask? {
    var proof := Mac(Secret(e.request.ticket),RequestFields(i));
    if e.line.kind == Legacy || !LocalOnly(Recipients(e)) {
      assert RequestFields(i) != atom;
      assert Shielded(proof,atom);
      assert Shielded(RequestFields(i),atom);
      assert Shielded(Both(RequestFields(i),proof),atom);
    }
  }
}

lemma NoDerivation(t: Trace, r: Recipe, atom: Term)
  requires Protected(t,atom)
  ensures Shielded(Learn(t,r),atom) && Learn(t,r) != atom
  decreases r
{
  match r
    case Observe(i) => if i < |t| { WireSafe(t,i,atom); }
    case Guess(n) =>
    case Own(n) =>
    case Combine(a,b) =>
      NoDerivation(t,a,atom);
      NoDerivation(t,b,atom);
    case Project(a,f) => NoDerivation(t,a,atom);
    case Digest(a) =>
    case Authenticate(a,b) =>
    case Encrypt(keys,a) => NoDerivation(t,a,atom);
    case Decrypt(a,b) =>
      NoDerivation(t,a,atom);
      NoDerivation(t,b,atom);
      var x := Learn(t,a);
      var y := Learn(t,b);
      if x.Box? && y.Private? && y.k in x.slots {
        assert y.k.Foreign?;
        assert !LocalOnly(x.slots);
      }
}

lemma UnverifiedRecipientCanRead(t: Trace, i: nat, n: nat)
  requires i < |t| && t[i].Send? && t[i].letter.dest.keys.box == Foreign(n)
  ensures Learn(t,Decrypt(Project(Observe(i),false),Own(n))) == Content(i)
{
  assert Foreign(n) in Recipients(t[i]);
  assert Learn(t,Observe(i)) == Both(Public(i),Box(Recipients(t[i]),Content(i)));
  assert Learn(t,Project(Observe(i),false)) == Box(Recipients(t[i]),Content(i));
  assert Learn(t,Own(n)) == Private(Foreign(n));
}
