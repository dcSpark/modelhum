lemma AtStep(t: Trace, i: nat)
  requires Run(t) && i < |t|
  ensures Enabled(t[..i],t[i]) && Run(t[..i])
{
  reveal Run();
  Prefix(t,i);
}

lemma TrustOrigin(t: Trace, p: Peer, q: Peer)
  requires Run(t) && Recorded(t,p,q)
  ensures Genuine(p) && Genuine(q)
  ensures Compare(p,q) in t ||
    (exists a: Approval :: Consent(a) in t &&
      ((PinBeforeSend(a) in t && a.signer == p && a.req.newcomer == q) ||
       (Finish(a) in t && a.req.newcomer == p && q in a.own)))
{
  var i: nat :| i < |t| && PairEvidence(t[i],p,q);
  AtStep(t,i);
  if t[i] == Compare(p,q) {
    LocalOrigin(t[..i],p);
    LocalOrigin(t[..i],q);
  } else {
    var a := t[i].approval;
    if t[i].PinBeforeSend? {
      assert PinBeforeSend(a) in t;
      PinOrigin(t,a);
    } else {
      assert Finish(a) in t;
      MutualAuthentication(t,a);
    }
    assert Consent(a) in t;
  }
}

ghost predicate UniqueApproval(t: Trace, a: Approval) {
  forall j: nat :: (j < |t| && t[j].PinBeforeSend?) ==> t[j].approval.req.ticket != a.req.ticket
}

ghost predicate StartSafe(t: Trace, m: Letter, f: Limits) {
  Send(m) in t && Genuine(m.from) && Genuine(m.dest) && Matched(t,m.dest,m.from) &&
  m.from.addr.account == m.dest.addr.account && m.from.addr.device != m.dest.addr.device &&
  m.body.Start? && m.thread != m.body.channel && f.on && (!m.body.wide || f.wide) &&
  Distance(f.now,m.sentAt) <= 300000 && f.running < 3 && f.hourly < 10 &&
  forall j: nat :: (j < |t| && t[j].Launch? && t[j].letter.dest.keys == m.dest.keys)
    ==> t[j].letter.id != m.id
}

ghost predicate StepOfGroup(t: Trace, h: Chain, c: Change) {
  (c.actor.keys.sign.Local? ==> SignChange(h,c) in t) &&
  (c.mode == Direct ==> |c.roster| <= 2) &&
  (|h| == 0 ==> HasRole(c,c.actor,Admin)) &&
  (|h| > 0 ==> (
    var a := Last(h);
    a.room == c.room &&
    (c.action == Add ==>
      (c.roster.Keys == a.roster.Keys + {c.subject} &&
       (AdminOf(a,c.actor) || (exists g: Grant :: Granted(t,h,c,g))))) &&
    (c.action == Remove ==> AdminOf(a,c.actor) && c.subject !in c.roster) &&
    (c.action == Leave ==> c.subject.self == c.actor && c.subject !in c.roster) &&
    (c.action == Policy ==> AdminOf(a,c.actor) && a.roster == c.roster) &&
    (c.action == Close ==> (AdminOf(a,c.actor) || (|a.roster| <= 2 && MemberSign(a,c.actor.keys.sign))))))
}

ghost predicate GroupSafe(t: Trace, h: Chain) {
  |h| > 0 && forall j: nat :: j < |h| ==> StepOfGroup(t,h[..j],h[j])
}

lemma Membership(t: Trace, h: Chain)
  requires Checked(t,h)
  ensures GroupSafe(t,h)
{
  forall j: nat | j < |h|
    ensures StepOfGroup(t,h[..j],h[j])
  {
    assert ValidChange(t,h[..j],h[j]);
    if j > 0 {
      assert Last(h[..j]) == h[j-1];
      if h[j].action == Add {
        var c := h[j];
        assert c.roster == h[j-1].roster[c.subject := c.roster[c.subject]];
      }
    }
  }
}

ghost predicate AllMembersMatched(t: Trace, post: RoomPost) {
  |post.view| > 0 &&
  forall side <- Last(post.view).roster.Keys ::
    side.self == post.writer.self || Matched(t,post.writer.self,side.self)
}

lemma RoomKeys(t: Trace, post: RoomPost)
  requires Run(t) && Current(t,post.writer.self,post.view) && AllMembersMatched(t,post)
  ensures LocalOnly(Recipients(Broadcast(post)))
{
  LocalOrigin(t,post.writer.self);
  forall k | k in Recipients(Broadcast(post))
    ensures k.Local?
  {
    var side :| side in Last(post.view).roster && side.self.keys.box == k;
    if side.self != post.writer.self {
      TrustOrigin(t,post.writer.self,side.self);
    }
  }
}

ghost predicate ProtectedSend(t: Trace, e: Event) {
  (e.Send? && Matched(t,e.letter.from,e.letter.dest)) ||
  (e.Broadcast? && AllMembersMatched(t,e.post)) ||
  (e.Ask? && e.line.kind == Encrypted)
}

ghost predicate SafeStep(t: Trace, e: Event) {
  (ProtectedSend(t,e) ==> LocalOnly(Recipients(e))) &&
  (e.Ask? && e.line.kind == Encrypted ==> e.offered == e.line.maker.keys) &&
  (e.PinBeforeSend? ==> UniqueApproval(t,e.approval) && Consent(e.approval) in t && Issued(t,e.approval.req)) &&
  (e.Publish? ==> PinBeforeSend(e.approval) in t && Publish(e.approval) !in t) &&
  (e.Finish? ==> (
    Publish(e.approval) in t &&
    PinBeforeSend(e.approval) in t &&
    Consent(e.approval) in t &&
    Genuine(e.approval.signer) &&
    Genuine(e.approval.req.newcomer))) &&
  (e.Send? ==> Active(t,e.letter.from) && Distrust(e.letter.from,e.letter.dest) !in t) &&
  (e.Unsigned? ==> e.window && (forall q: Peer :: q.addr.account == e.account ==> !Recorded(t,e.p,q))) &&
  (e.Display? ==> (
    e.reportedEnvelope == Label(e.letter) &&
    e.side.self == e.letter.dest &&
    Bound(t,e.side,e.letter.from,e.letter.thread) &&
    Hold(e.side.self,e.letter.id) !in t &&
    (Matched(t,e.letter.dest,e.letter.from) ==> Send(e.letter) in t))) &&
  (e.Dismiss? ==> !e.marked && !e.harness && Hold(e.p,e.mid) in t) &&
  (e.ViewHistory? ==> !e.marked && !e.harness && (e.json || e.terminal) && Active(t,e.p)) &&
  (e.Launch? ==> StartSafe(t,e.letter,e.limits)) &&
  (e.Adopt? ==> GroupSafe(t,e.history) && ExtendsViews(t,e.p,e.history)) &&
  (e.Broadcast? ==> (
    GroupSafe(t,e.post.view) &&
    e.post.writer in Last(e.post.view).roster &&
    CanPost(Last(e.post.view).closes,e.post.checkedAt) &&
    ExtendsViews(t,e.post.writer.self,e.post.view))) &&
  ((e.ReadRoom? || e.Notify?) ==> (
    GroupSafe(t,e.localView) && SameEpoch(e.post,e.localView) &&
    e.side in e.localView[|e.post.view|-1].roster && e.post.writer in e.localView[|e.post.view|-1].roster &&
    ExtendsViews(t,e.side.self,e.localView) &&
    (e.post.writer.self.keys.sign.Local? ==> Broadcast(e.post) in t))) &&
  (e.Notify? ==> |e.post.view| == |e.localView| && e.side != e.post.writer && !e.wake.silent && (e.wake.human || e.wake.remaining > 0))
}

lemma Preservation(t: Trace, e: Event)
  requires Run(t) && Enabled(t,e)
  ensures SafeStep(t,e)
{
  if e.Ask? && e.line.kind == Encrypted {
    var i := Origin(t,Invite(e.line));
    LocalOrigin(t[..i],e.line.maker);
    assert e.offered == e.line.maker.keys;
  }
  if e.PinBeforeSend? {
    assert !Used(t,e.approval.req.ticket);
    forall j: nat | j < |t| && t[j].PinBeforeSend?
      ensures t[j].approval.req.ticket != e.approval.req.ticket
    {
      assert PinBeforeSend(t[j].approval) in t;
    }
  }
  if e.Finish? {
    var a := e.approval;
    var l: Line, k: Pair :| Ask(l,a.req,k,a.id) in t && AcceptKeys(l.maker.keys,a.signer.keys);
    var j := Origin(t,Ask(l,a.req,k,a.id));
    var i := Origin(t[..j],Invite(l));
    LocalOrigin(t[..j][..i],l.maker);
    assert Genuine(a.signer);
    var pub := Origin(t,Publish(a));
    assert PinBeforeSend(a) in t;
    PinOrigin(t,a);
  }
  if e.Send? && Matched(t,e.letter.from,e.letter.dest) {
    TrustOrigin(t,e.letter.from,e.letter.dest);
  }
  if e.Display? && Matched(t,e.letter.dest,e.letter.from) {
    TrustOrigin(t,e.letter.dest,e.letter.from);
  }
  if e.Launch? {
    TrustOrigin(t,e.letter.dest,e.letter.from);
    assert StartSafe(t,e.letter,e.limits);
  }
  if e.Adopt? { Membership(t,e.history); }
  if e.Broadcast? {
    Membership(t,e.post.view);
    if AllMembersMatched(t,e.post) { RoomKeys(t,e.post); }
  }
  if e.ReadRoom? || e.Notify? { Membership(t,e.localView); }
}

lemma ModelhumSecurity(t: Trace, i: nat, r: Recipe, n: nat)
  requires Run(t) && i < |t|
  ensures SafeStep(t[..i],t[i])
  ensures Learn(t,r) != Private(Local(n)) && Learn(t,r) != Secret(n)
  ensures ProtectedSend(t[..i],t[i]) && t[i].Ask? ==> Learn(t,r) != RequestFields(i)
  ensures ProtectedSend(t[..i],t[i]) && !t[i].Ask? ==> Learn(t,r) != Content(i)
{
  AtStep(t,i);
  Preservation(t[..i],t[i]);
  NoDerivation(t,r,Private(Local(n)));
  NoDerivation(t,r,Secret(n));
  if ProtectedSend(t[..i],t[i]) {
    assert LocalOnly(Recipients(t[i]));
    if t[i].Ask? {
      NoDerivation(t,r,RequestFields(i));
    } else {
      NoDerivation(t,r,Content(i));
    }
  }
}

lemma PairedMessage(t: Trace, i: nat, a: Approval, r: Recipe)
  requires Run(t) && i < |t| && t[i].Send? && Finish(a) in t[..i]
  requires (t[i].letter.from == a.req.newcomer && t[i].letter.dest in a.own) ||
           (t[i].letter.from == a.signer && t[i].letter.dest == a.req.newcomer)
  ensures Learn(t,r) != Content(i)
{
  var m := t[i].letter;
  AtStep(t,i);
  MutualAuthentication(t[..i],a);
  var k := Origin(t[..i],Finish(a));
  if m.from == a.signer {
    var j := Origin(t[..i][..k],Publish(a));
    var pin := Origin(t[..i][..k][..j],PinBeforeSend(a));
    assert t[..i][pin] == PinBeforeSend(a);
    assert PairEvidence(t[..i][pin],m.from,m.dest);
  } else {
    assert PairEvidence(t[..i][k],m.from,m.dest);
  }
  assert Recorded(t[..i],m.from,m.dest);
  ModelhumSecurity(t,i,r,0);
}
