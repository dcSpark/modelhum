// Room invitations sign the address and signing key of the issuer.
// The encryption key comes from a separately checked membership.
datatype SignedGrant = SignedGrant(room: nat, name: Address, signer: Key, token: Key,
                                  autoAccount: nat, role: Role, limit: nat, expires: nat)

ghost function ProjectGrant(g: Grant): SignedGrant {
  SignedGrant(g.room,g.issuer.addr,g.issuer.keys.sign,g.token,g.account,g.role,g.limit,g.expires)
}

ghost predicate IssuerPolicy(c: Change, grant: SignedGrant, seat: End) {
  grant.room == c.room && grant.limit > 0 && seat in c.roster &&
  seat.self.addr == grant.name && seat.self.keys.sign == grant.signer &&
  (grant.autoAccount == 0 || grant.autoAccount == grant.name.account) &&
  (c.roster[seat] == Admin || (c.openInvite && grant.role == Member))
}

ghost predicate AuthenticRoster(c: Change) {
  forall seat <- c.roster :: Genuine(seat.self)
}

lemma IssuerKey(t: Trace, actual: Grant, proof: Recipe, wire: SignedGrant, seat: End, c: Change)
  requires Run(t) && AuthenticRoster(c) && IssuerPolicy(c,wire,seat)
  requires Learn(t,proof) == Signature(wire.signer,Issue(actual)) && ProjectGrant(actual) == wire
  ensures Issue(actual) in t && actual.issuer == seat.self && actual.token.Local?
  ensures actual.account == 0 || actual.account == actual.issuer.addr.account
  ensures CanGrant(c,actual) && (c.openInvite || HasRole(c,actual.issuer,Admin))
{
  assert Genuine(seat.self);
  SignatureOrigin(t,proof,wire.signer,Issue(actual));
  var i := Origin(t,Issue(actual));
  LocalOrigin(t[..i],actual.issuer);
  assert actual.issuer == seat.self;
  if c.roster[seat] == Admin { assert HasRole(c,actual.issuer,Admin); }
  assert MemberOf(c,actual.issuer);
}

lemma BoxNotInGrant(g: Grant, other: Key)
  requires other != g.issuer.keys.box
  ensures var changed := g.(issuer:=g.issuer.(keys:=Keys(g.issuer.keys.sign,other)));
    changed != g && ProjectGrant(g) == ProjectGrant(changed)
{}

lemma EligibleIssuer(c: Change, g: Grant)
  requires CanGrant(c,g)
  ensures MemberOf(c,g.issuer)
  ensures c.openInvite || HasRole(c,g.issuer,Admin)
  ensures !HasRole(c,g.issuer,Admin) ==> g.role == Member
{
  if HasRole(c,g.issuer,Admin) {
    var seat :| seat in c.roster && seat.self == g.issuer && c.roster[seat] == Admin;
    assert seat in c.roster.Keys;
  }
}

lemma SelfJoinAuthority(t: Trace, h: Chain, c: Change)
  requires Run(t) && |h| > 0 && AuthenticRoster(Last(h))
  requires DeliveredChange(t,h,c) && c.action == Add && !AdminOf(Last(h),c.actor)
  ensures Genuine(c.subject.self) && c.actor == c.subject.self && SignChange(h,c) in t
  ensures exists g: Grant :: (Issue(g) in t && MemberOf(Last(h),g.issuer) &&
    g.account == g.issuer.addr.account == c.actor.addr.account &&
    GiveSeed(g.token,c.room,c.subject) in t && c.subject in c.roster && c.roster[c.subject] == g.role)
{
  var g: Grant :| DeliveredGrant(t,h,c,g);
  if HasRole(Last(h),g.issuer,Admin) {
    var e :| e in Last(h).roster && e.self == g.issuer && Last(h).roster[e] == Admin;
    assert e in Last(h).roster.Keys;
  }
  assert MemberOf(Last(h),g.issuer);
  var issuer :| issuer in Last(h).roster.Keys && issuer.self == g.issuer;
  assert Genuine(issuer.self);
  SelfJoinOrigin(t,h,c,g);
}

// The local administrator signs a new seat for another agent through
// approveRoomJoin. An admin taking its own second seat is a different case.
ghost predicate Reviewed(t: Trace, h: Chain, c: Change)
  requires |h| > 0
{
  exists i: nat, s: Selection, g: Grant, row: JoinRow ::
    i < |t| && t[i] == SignChange(h,c) &&
    Selected(t[..i],Last(h),s,g,row) && SignedAdmission(c,Last(h),s,g,row.form)
}

ghost predicate ReviewDiscipline(t: Trace, h: Chain) {
  forall i: nat :: (0 < i < |h| && h[i].action == Add && h[i].subject.self != h[i].actor &&
    AdminOf(h[i-1],h[i].actor) && h[i].actor.keys.sign.Local?) ==> Reviewed(t,h[..i],h[i])
}

lemma ReviewedJoin(t: Trace, h: Chain, c: Change)
  requires Run(t) && |h| > 0 && AuthenticRoster(Last(h)) && Reviewed(t,h,c)
  ensures Genuine(c.subject.self) && SignChange(h,c) in t
  ensures exists i: nat, r: JoinRow, s: Selection, g: Grant :: (i < |t| &&
    t[i] == SignChange(h,c) && r.form.candidate == c.subject && ApplyToRoom(r.form) in t[..i] &&
    GiveSeed(g.token,c.room,c.subject) in t[..i] && s.number == r.form.nonce && s.now < g.expires)
{
  var i: nat, s: Selection, g: Grant, row: JoinRow :|
    i < |t| && t[i] == SignChange(h,c) &&
    Selected(t[..i],Last(h),s,g,row) && SignedAdmission(c,Last(h),s,g,row.form);
  EligibleIssuer(Last(h),g);
  var issuer :| issuer in Last(h).roster.Keys && issuer.self == g.issuer;
  assert Genuine(issuer.self);
  Prefix(t,i);
  AdmitSelected(t[..i],Last(h),s,g,row,c);
  assert t[i] in t;
}

lemma TrustedAddition(t: Trace, h: Chain, c: Change)
  requires Run(t) && |h| > 0 && AuthenticRoster(Last(h)) && DeliveredChange(t,h,c)
  requires c.action == Add
  requires AdminOf(Last(h),c.actor) && c.actor.keys.sign.Local? && c.subject.self != c.actor ==>
    Reviewed(t,h,c)
  ensures Genuine(c.subject.self) && SignChange(h,c) in t
  ensures c.subject.self.addr.account != c.actor.addr.account ==> Reviewed(t,h,c)
{
  if !AdminOf(Last(h),c.actor) {
    SelfJoinAuthority(t,h,c);
  } else {
    var admin :| admin in Last(h).roster.Keys && admin.self.keys.sign == c.actor.keys.sign &&
                 Last(h).roster[admin] == Admin;
    assert Genuine(admin.self);
    var r: Recipe :| Learn(t,r) == Signature(c.actor.keys.sign,SignChange(h,c));
    SignatureOrigin(t,r,c.actor.keys.sign,SignChange(h,c));
    if c.subject.self == c.actor {
      var i := Origin(t,SignChange(h,c));
      LocalOrigin(t[..i],c.actor);
    } else {
      ReviewedJoin(t,h,c);
    }
  }
}

lemma TrustedRosterStep(t: Trace, h: Chain, c: Change)
  requires Run(t) && |h| > 0 && AuthenticRoster(Last(h)) && DeliveredChange(t,h,c)
  requires c.action == Add && AdminOf(Last(h),c.actor) && c.actor.keys.sign.Local? && c.subject.self != c.actor ==>
    Reviewed(t,h,c)
  ensures AuthenticRoster(c) && SignChange(h,c) in t
  ensures c.action == Leave ==> c.closes == Last(h).closes
  ensures c.action == Close && |Last(h).roster| >= 3 ==> AdminOf(Last(h),c.actor)
{
  var a := Last(h);
  assert DeltaPolicy(h,c);
  if c.action == Add {
    TrustedAddition(t,h,c);
  } else {
    if AdminOf(a,c.actor) {
      var e :| e in a.roster.Keys && e.self.keys.sign == c.actor.keys.sign && a.roster[e] == Admin;
      assert Genuine(e.self);
    } else {
      if c.action == Leave { assert c.subject in a.roster.Keys && c.subject.self == c.actor; }
      assert MemberSign(a,c.actor.keys.sign);
      var e :| e in a.roster.Keys && e.self.keys.sign == c.actor.keys.sign;
      assert Genuine(e.self);
    }
    var r: Recipe :| Learn(t,r) == Signature(c.actor.keys.sign,SignChange(h,c));
    SignatureOrigin(t,r,c.actor.keys.sign,SignChange(h,c));
    assert c.roster.Keys <= a.roster.Keys;
  }
  forall e <- c.roster
    ensures Genuine(e.self)
  {
    if e !in a.roster { assert c.action == Add && e == c.subject; }
  }
}

lemma AnchoredMembership(t: Trace, h: Chain, i: nat)
  requires Run(t) && DeliveredChain(t,h) && ReviewDiscipline(t,h)
  requires AuthenticRoster(h[0]) && i < |h|
  ensures AuthenticRoster(h[i]) && SignChange(h[..i],h[i]) in t
  ensures h[i].action == Add && h[i].actor.addr.account != h[i].subject.self.addr.account ==>
    i > 0 && Reviewed(t,h[..i],h[i])
  decreases i
{
  var c := h[i];
  assert DeliveredChange(t,h[..i],c);
  if i == 0 {
    var e :| e in c.roster.Keys && e.self == c.actor && c.roster[e] == Admin;
    assert Genuine(e.self);
    var r: Recipe :| Learn(t,r) == Signature(c.actor.keys.sign,SignChange(h[..i],c));
    SignatureOrigin(t,r,c.actor.keys.sign,SignChange(h[..i],c));
  } else {
    AnchoredMembership(t,h,i-1);
    assert Last(h[..i]) == h[i-1];
    TrustedRosterStep(t,h[..i],c);
    if c.action == Add { TrustedAddition(t,h[..i],c); }
  }
}
