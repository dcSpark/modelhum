// Per-transmission payload atoms exclude copies deliberately sent again.
// Public metadata is unrestricted. A Box abstracts the AEAD and every
// recipient's HPKE wrap of the fresh content key, including the sender's.
datatype Term = Public(n: nat) | Secret(n: nat) | Private(k: Key)
  | Signature(key: Key, claim: Event)
  | Content(n: nat) | RequestFields(n: nat)
  | Hash(arg: Term) | Mac(arg: Term, data: Term)
  | Both(left: Term, right: Term) | Box(slots: set<Key>, data: Term)

datatype Recipe = Observe(index: nat) | Guess(n: nat) | Own(serial: nat)
  | Published(index: nat) | Sign(left: Recipe, claim: Event)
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
  else if e.ApplyToRoom? then Signature(e.form.token,e)
  else if e.Ask? then
    var proof := Mac(Secret(e.request.ticket),RequestFields(i));
    var req := Both(RequestFields(i),proof);
    Both(Hash(Secret(e.request.ticket)), if e.line.kind == Encrypted then Box(Recipients(e),req) else req)
  else if e.Send? || e.Broadcast? then Both(Public(i),Box(Recipients(e),Content(i)))
  else Public(i)
}

ghost predicate SignedWith(e: Event, k: Key) {
  (e.Publish? && e.approval.signer.keys.sign == k) ||
  (e.Send? && e.letter.from.keys.sign == k) ||
  (e.Broadcast? && e.post.writer.self.keys.sign == k) ||
  (e.SignChange? && e.change.actor.keys.sign == k) ||
  (e.Issue? && e.grant.issuer.keys.sign == k) ||
  (e.ApplyToRoom? && (e.form.candidate.self.keys.sign == k || e.form.token == k)) ||
  (e.UseSeed? && e.token == k) ||
  ((e.Install? || e.Rename?) && e.p.keys.sign == k)
}

ghost function PublishedTerm(e: Event): Term {
  if e.Publish? then Signature(e.approval.signer.keys.sign,e)
  else if e.Send? then Signature(e.letter.from.keys.sign,e)
  else if e.Broadcast? then Signature(e.post.writer.self.keys.sign,e)
  else if e.SignChange? then Signature(e.change.actor.keys.sign,e)
  else if e.Issue? then Signature(e.grant.issuer.keys.sign,e)
  else if e.ApplyToRoom? then Signature(e.form.candidate.self.keys.sign,e)
  else if e.UseSeed? then Signature(e.token,e)
  else if e.Install? || e.Rename? then Signature(e.p.keys.sign,e)
  else Public(0)
}

ghost function Learn(t: Trace, r: Recipe): Term
  decreases r
{
  match r
    case Observe(i) => if i < |t| then Wire(t[i],i) else Public(0)
    case Published(i) => if i < |t| then PublishedTerm(t[i]) else Public(0)
    case Sign(a,e) =>
      var key := Learn(t,a);
      if key.Private? then Signature(key.k,e) else Public(0)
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
  (atom.Signature? && atom.key.Local? && (atom.claim !in t || !SignedWith(atom.claim,atom.key))) ||
  (atom.Mac? && atom.arg.Secret? && atom.data.RequestFields? &&
    (atom.data.n >= |t| || !t[atom.data.n].Ask? ||
     t[atom.data.n].request.ticket != atom.arg.n ||
     (t[atom.data.n].line.kind == Encrypted && LocalOnly(Recipients(t[atom.data.n]))))) ||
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
  if e.ApplyToRoom? { assert e in t && SignedWith(e,e.form.token); }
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
    case Published(i) =>
      if i < |t| {
        var x := PublishedTerm(t[i]);
        if x.Signature? {
          assert SignedWith(t[i],x.key);
          assert t[i] in t;
        }
      }
    case Sign(a,e) =>
      NoDerivation(t,a,atom);
    case Guess(n) =>
    case Own(n) =>
    case Combine(a,b) =>
      NoDerivation(t,a,atom);
      NoDerivation(t,b,atom);
    case Project(a,f) => NoDerivation(t,a,atom);
    case Digest(a) =>
    case Authenticate(a,b) =>
      if atom.Mac? && atom.arg.Secret? {
        NoDerivation(t,a,atom.arg);
      }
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

lemma SignatureOrigin(t: Trace, r: Recipe, k: Key, e: Event)
  requires k.Local? && Learn(t,r) == Signature(k,e)
  ensures e in t && SignedWith(e,k)
{
  if e !in t || !SignedWith(e,k) {
    NoDerivation(t,r,Signature(k,e));
  }
}

lemma ProofOrigin(t: Trace, r: Recipe, n: nat, i: nat)
  requires Run(t) && Learn(t,r) == Mac(Secret(n),RequestFields(i))
  ensures i < |t| && t[i].Ask? && t[i].request.ticket == n && t[i].line.kind == Legacy
{
  var atom := Mac(Secret(n),RequestFields(i));
  if Protected(t,atom) { NoDerivation(t,r,atom); }
  if t[i].line.kind == Encrypted {
    AtStep(t,i);
    Preservation(t[..i],t[i]);
    assert LocalOnly(Recipients(t[i]));
  }
}

// The relay can deliver a box without decrypting it. Check tags inside it too.
ghost predicate TagsIssued(t: Trace, x: Term)
  decreases x
{
  (x.Mac? && x.arg.Secret? ==> (x.data.RequestFields? && x.data.n < |t| &&
                              t[x.data.n].Ask? && t[x.data.n].request.ticket == x.arg.n)) &&
  (x.Both? ==> TagsIssued(t,x.left) && TagsIssued(t,x.right)) &&
  (x.Box? ==> TagsIssued(t,x.data))
}

lemma RelayTags(t: Trace, r: Recipe)
  ensures TagsIssued(t,Learn(t,r))
  decreases r
{
  match r
    case Observe(i) =>
      if i < |t| && t[i].Ask? {
        var tag := Mac(Secret(t[i].request.ticket),RequestFields(i));
        assert TagsIssued(t,tag);
        assert TagsIssued(t,Both(RequestFields(i),tag));
      }
    case Published(i) =>
    case Guess(n) =>
    case Own(n) =>
    case Combine(a,b) => RelayTags(t,a); RelayTags(t,b);
    case Project(a,f) => RelayTags(t,a);
    case Encrypt(keys,a) => RelayTags(t,a);
    case Decrypt(a,b) => RelayTags(t,a);
    case Digest(a) =>
    case Sign(a,e) =>
    case Authenticate(a,b) =>
      if Learn(t,a).Secret? {
        NoDerivation(t,a,Learn(t,a));
      }
}

lemma DeliveredJoinOrigin(t: Trace, r: Recipe, k: Key, i: nat, ticket: nat)
  requires Run(t)
  requires Learn(t,r) == Box({k},Both(RequestFields(i),Mac(Secret(ticket),RequestFields(i))))
  ensures i < |t| && t[i].Ask? && t[i].request.ticket == ticket
  ensures Issued(t,t[i].request) && Genuine(t[i].request.newcomer)
{
  RelayTags(t,r);
  assert TagsIssued(t,Both(RequestFields(i),Mac(Secret(ticket),RequestFields(i))));
  assert TagsIssued(t,Mac(Secret(ticket),RequestFields(i)));
  AtStep(t,i);
  var e := t[i];
  assert Ask(e.line,e.request,e.offered,e.joinId) in t;
  assert Issued(t,e.request);
  RequestOrigin(t,e.request);
}

lemma DeliveredApprovalOrigin(t: Trace, r: Recipe, a: Approval)
  requires Run(t) && Pending(t,a)
  requires Learn(t,r) == Signature(a.signer.keys.sign,Publish(a))
  ensures Publish(a) in t && PinBeforeSend(a) in t
  ensures Consent(a) in t && Genuine(a.req.newcomer) && Genuine(a.signer)
  ensures forall q <- a.own :: Genuine(q)
{
  var l: Line, k: Pair :| Ask(l,a.req,k,a.id) in t && AcceptKeys(l.maker.keys,a.signer.keys);
  var i := Origin(t,Ask(l,a.req,k,a.id));
  var j := Origin(t[..i],Invite(l));
  LocalOrigin(t[..i][..j],l.maker);
  SignatureOrigin(t,r,a.signer.keys.sign,Publish(a));
  var pub := Origin(t,Publish(a));
  assert PinBeforeSend(a) in t;
  PinOrigin(t,a);
}
