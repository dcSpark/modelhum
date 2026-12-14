datatype JoinRow = JoinRow(wireId: nat, wireRoom: nat, waiting: bool, form: Petition,
                                     applicant: Recipe, invite: Recipe, issuer: Recipe)
datatype Selection = Selection(room: nat, number: nat, approver: Peer, now: nat)

ghost predicate CanGrant(head: Change, g: Grant) {
  g.room == head.room && g.limit > 0 && (HasRole(head,g.issuer,Admin) ||
    (head.openInvite && MemberOf(head,g.issuer) && g.role == Member))
}

ghost predicate CertifiedApplication(t: Trace, head: Change, g: Grant, r: JoinRow) {
  var q := r.form;
  r.wireId == q.nonce && r.wireRoom == q.target && q.target == g.room && q.token == g.token &&
  CanGrant(head,g) &&
  Learn(t,r.issuer) == Signature(g.issuer.keys.sign,Issue(g)) &&
  Learn(t,r.applicant) == Signature(q.candidate.self.keys.sign,ApplyToRoom(q)) &&
  Learn(t,r.invite) == Signature(g.token,ApplyToRoom(q))
}

ghost predicate LocalAdmin(head: Change, p: Peer) {
  exists e <- head.roster :: e.self.keys == p.keys && head.roster[e] == Admin
}

ghost predicate Selected(t: Trace, head: Change, s: Selection, g: Grant, r: JoinRow) {
  r.waiting && r.wireId == s.number && r.wireRoom == s.room &&
  s.now < g.expires && CanPost(head.closes,s.now) && LocalAdmin(head,s.approver) &&
  CertifiedApplication(t,head,g,r) && r.form.candidate !in head.roster
}

ghost predicate SignedAdmission(c: Change, prior: Change, s: Selection, g: Grant, q: Petition) {
  c.room == prior.room && c.actor == s.approver && c.action == Add &&
  c.subject == q.candidate && c.roster == prior.roster[q.candidate := g.role]
}

lemma ApplicationOrigin(t: Trace, head: Change, g: Grant, r: JoinRow)
  requires Run(t) && CertifiedApplication(t,head,g,r)
  ensures g.issuer.keys.sign.Local? ==> Issue(g) in t
  ensures g.token.Local? || r.form.candidate.self.keys.sign.Local? ==>
    ApplyToRoom(r.form) in t && GiveSeed(g.token,g.room,r.form.candidate) in t &&
    Genuine(r.form.candidate.self)
{
  var q := r.form;
  if g.issuer.keys.sign.Local? {
    SignatureOrigin(t,r.issuer,g.issuer.keys.sign,Issue(g));
  }
  if g.token.Local? || q.candidate.self.keys.sign.Local? {
    if g.token.Local? {
      SignatureOrigin(t,r.invite,g.token,ApplyToRoom(q));
    } else {
      SignatureOrigin(t,r.applicant,q.candidate.self.keys.sign,ApplyToRoom(q));
    }
    var j := Origin(t,ApplyToRoom(q));
    assert GiveSeed(g.token,g.room,q.candidate) in t[..j];
    LocalOrigin(t[..j],q.candidate.self);
  }
}

lemma NonceUnique(t: Trace, a: Petition, b: Petition)
  requires Run(t) && ApplyToRoom(a) in t && ApplyToRoom(b) in t && a.nonce == b.nonce
  ensures a == b
{
  var i := Origin(t,ApplyToRoom(a));
  var j := Origin(t,ApplyToRoom(b));
  if i < j { assert t[..j][i] == ApplyToRoom(a); }
  if j < i { assert t[..i][j] == ApplyToRoom(b); }
}

lemma AdmitSelected(t: Trace, h: Change, s: Selection, g: Grant, r: JoinRow, c: Change)
  requires Run(t) && Selected(t,h,s,g,r) && SignedAdmission(c,h,s,g,r.form)
  requires g.issuer.keys.sign.Local?
  ensures Issue(g) in t && g.token.Local? && ApplyToRoom(r.form) in t
  ensures r.form.nonce == s.number && s.room == g.room == c.room && s.now < g.expires
  ensures GiveSeed(g.token,s.room,c.subject) in t && Genuine(c.subject.self)
  ensures c.roster.Keys - h.roster.Keys == {r.form.candidate} && c.roster[c.subject] == g.role
  ensures forall e <- h.roster.Keys :: e in c.roster && c.roster[e] == h.roster[e]
{
  ApplicationOrigin(t,h,g,r);
  var i := Origin(t,Issue(g));
}

lemma NoRelabel(t: Trace, h: Change, g: Grant, first: JoinRow, later: JoinRow)
  requires Run(t) && g.issuer.keys.sign.Local?
  requires CertifiedApplication(t,h,g,first) && CertifiedApplication(t,h,g,later)
  requires first.wireId == later.wireId
  ensures first.form == later.form
{
  ApplicationOrigin(t,h,g,first);
  ApplicationOrigin(t,h,g,later);
  var i := Origin(t,Issue(g));
  NonceUnique(t,first.form,later.form);
}

ghost predicate MySeat(current: Change, expected: End) {
  exists e <- current.roster.Keys :: e.self.addr == expected.self.addr &&
    e.session == expected.session && AcceptKeys(e.self.keys,expected.self.keys)
}

lemma AdmissionReceipt(t: Trace, h: Chain, expected: End)
  requires DeliveredChain(t,h) && MySeat(Last(h),expected)
  ensures Checked(t,h) && expected in Last(h).roster
  ensures Last(h).actor.keys.sign.Local? ==> SignChange(h[..|h|-1],Last(h)) in t
{
  AuthenticateChain(t,h);
  var e :| e in Last(h).roster && e.self.addr == expected.self.addr &&
    e.session == expected.session && AcceptKeys(e.self.keys,expected.self.keys);
  assert e == expected;
  assert ValidChange(t,h[..|h|-1],Last(h));
}

lemma FalseApproval(h: Change, seat: End, reported: bool)
  requires seat !in h.roster
  ensures !MySeat(h,seat)
{
  if MySeat(h,seat) {
    var e :| e in h.roster && e.self.addr == seat.self.addr && e.session == seat.session &&
              AcceptKeys(e.self.keys,seat.self.keys);
    assert e == seat;
  }
}

lemma SelfJoinOrigin(t: Trace, h: Chain, c: Change, g: Grant)
  requires Run(t) && |h| > 0 && DeliveredGrant(t,h,c,g) && g.issuer.keys.sign.Local?
  ensures Issue(g) in t && GiveSeed(g.token,c.room,c.subject) in t
  ensures c.actor == c.subject.self && Genuine(c.actor)
  ensures SignChange(h,c) in t && UseSeed(h,c,g.token) in t
  ensures c.subject in c.roster && c.roster[c.subject] == g.role
  ensures Uses(h+[c],g.token) == Uses(h,g.token) + 1 <= g.limit
{
  var issue: Recipe :| Learn(t,issue) == Signature(g.issuer.keys.sign,Issue(g));
  SignatureOrigin(t,issue,g.issuer.keys.sign,Issue(g));
  var i := Origin(t,Issue(g));
  var stamp: Recipe :| Learn(t,stamp) == Signature(g.token,UseSeed(h,c,g.token));
  SignatureOrigin(t,stamp,g.token,UseSeed(h,c,g.token));
  var j := Origin(t,UseSeed(h,c,g.token));
  assert GiveSeed(g.token,c.room,c.subject) in t[..j] && SignChange(h,c) in t[..j];
  var k := Origin(t,SignChange(h,c));
  LocalOrigin(t[..k],c.actor);
  assert (h+[c])[..|h|] == h && Last(h+[c]) == c;
  assert g.token in Last(h+[c]).via;
}

lemma ApplicationExample() returns (t: Trace, h: Change, g: Grant, s: Selection, r: JoinRow, next: Change)
  ensures Run(t) && Selected(t,h,s,g,r) && g.issuer.keys.sign.Local?
  ensures SignedAdmission(next,h,s,g,r.form) && MySeat(next,r.form.candidate)
  ensures ApplyToRoom(r.form) in t && GiveSeed(g.token,h.room,next.subject) in t
  ensures |t| == 6 && t[2] == SignChange([],h) && h.action == Create && h.closes.Never?
  ensures h.mode == Mention && HasRole(h,h.actor,Admin) && |h.roster| == 1
  ensures forall e <- h.roster :: Genuine(e.self)
  ensures Active(t,next.actor) && next.actor == h.actor && next.subject.self.addr.account != next.actor.addr.account
  ensures next.closes == h.closes && SamePolicy(next,h)
{
  var a := Peer(At(1,1,1),Keys(Local(1),Local(1)));
  var b := Peer(At(2,1,1),Keys(Local(2),Local(2)));
  var owner := End(a,1);
  var joiner := End(b,2);
  var k := Local(7);
  h := Change(9,Create,a,owner,map[owner := Admin],Mention,false,4,{},Never);
  g := Grant(9,a,k,1,Member,1,10);
  var q := Petition(9,17,joiner,k,3);
  t := [];
  assert Run(t) by { reveal Run(); }
  Extend(t,Install(a));
  t := t + [Install(a)];
  Extend(t,Install(b));
  t := t + [Install(b)];
  Extend(t,SignChange([],h));
  t := t + [SignChange([],h)];
  assert forall n: nat :: n < |t| ==> !t[n].Issue? by {
    forall n: nat | n < |t| ensures !t[n].Issue? { assert n == 0 || n == 1 || n == 2; }
  }
  Extend(t,Issue(g));
  t := t + [Issue(g)];
  assert Issue(g) in t;
  Extend(t,GiveSeed(k,9,joiner));
  t := t + [GiveSeed(k,9,joiner)];
  assert forall n: nat :: n < |t| ==> !t[n].ApplyToRoom? by {
    forall n: nat | n < |t| ensures !t[n].ApplyToRoom? { assert 0 <= n <= 4; }
  }
  Extend(t,ApplyToRoom(q));
  t := t + [ApplyToRoom(q)];
  s := Selection(9,17,a,4);
  r := JoinRow(17,9,true,q,Published(5),Observe(5),Published(3));
  assert Learn(t,r.issuer) == Signature(a.keys.sign,Issue(g));
  assert Learn(t,r.applicant) == Signature(b.keys.sign,ApplyToRoom(q));
  assert Learn(t,r.invite) == Signature(k,ApplyToRoom(q));
  assert HasRole(h,a,Admin) && CanGrant(h,g);
  assert CertifiedApplication(t,h,g,r);
  next := h.(action:=Add,subject:=joiner,roster:=h.roster[joiner:=Member]);
  assert next.roster[joiner] == Member && AcceptKeys(joiner.self.keys,b.keys);
  AdmitSelected(t,h,s,g,r,next);
}
