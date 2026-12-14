// The holder and issuer sign different statements. The holder signs
// the exact successor. The grant issuer signs the policy for that key.
ghost predicate DeliveredGrant(t: Trace, h: Chain, c: Change, g: Grant)
  requires |h| > 0
{
  GrantPolicy(h,c,g) && c.via == {g} &&
  (exists r: Recipe :: Learn(t,r) == Signature(g.issuer.keys.sign,Issue(g))) &&
  (exists r: Recipe :: Learn(t,r) == Signature(g.token,UseSeed(h,c,g.token)))
}

ghost predicate DeliveredChange(t: Trace, h: Chain, c: Change) {
  (exists r: Recipe :: Learn(t,r) == Signature(c.actor.keys.sign,SignChange(h,c))) &&
  (c.mode != Direct || |c.roster| <= 2) &&
  (if |h| == 0 then
     (c.action == Create || c.action == Promote) && c.closes.Never? && HasRole(c,c.actor,Admin)
   else (DeltaPolicy(h,c) &&
     (c.action != Add || AdminOf(Last(h),c.actor) || exists g <- c.via :: DeliveredGrant(t,h,c,g))))
}

ghost predicate DeliveredChain(t: Trace, h: Chain) {
  |h| > 0 && forall j: nat :: j < |h| ==> DeliveredChange(t,h[..j],h[j])
}

lemma AuthenticateChange(t: Trace, h: Chain, c: Change)
  requires DeliveredChange(t,h,c)
  ensures ValidChange(t,h,c)
{
  if c.actor.keys.sign.Local? {
    var r: Recipe :| Learn(t,r) == Signature(c.actor.keys.sign,SignChange(h,c));
    SignatureOrigin(t,r,c.actor.keys.sign,SignChange(h,c));
  }
  if |h| > 0 && c.action == Add && !AdminOf(Last(h),c.actor) {
    var g :| g in c.via && DeliveredGrant(t,h,c,g);
    if g.issuer.keys.sign.Local? {
      var wire: Recipe :| Learn(t,wire) == Signature(g.issuer.keys.sign,Issue(g));
      SignatureOrigin(t,wire,g.issuer.keys.sign,Issue(g));
    }
    assert Granted(t,h,c,g);
  }
}

lemma AuthenticateChain(t: Trace, h: Chain)
  requires DeliveredChain(t,h)
  ensures Checked(t,h) && GroupSafe(t,h)
  ensures AdminPresent(Last(h))
{
  forall j: nat | j < |h|
    ensures ValidChange(t,h[..j],h[j])
  {
    AuthenticateChange(t,h[..j],h[j]);
  }
  Membership(t,h);
  AdminSuccession(t,h,|h|-1);
}

lemma DeliveredRoot(t: Trace, c: Change, i: nat)
  requires i < |t| && t[i] == SignChange([],c)
  requires c.action == Create && HasRole(c,c.actor,Admin) && c.closes.Never?
  requires c.mode != Direct || |c.roster| <= 2
  ensures DeliveredChain(t,[c])
{
  assert Learn(t,Published(i)) == Signature(c.actor.keys.sign,SignChange([],c));
  assert DeliveredChange(t,[],c);
  assert [c][..0] == [];
}
