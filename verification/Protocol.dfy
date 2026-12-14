ghost predicate Fresh(t: Trace, p: Peer) {
  forall i: nat :: (i < |t| && t[i].Install?) ==> t[i].p.keys != p.keys
}

ghost predicate UniqueLine(t: Trace, l: Line) {
  forall i: nat :: (i < |t| && t[i].Invite?) ==> t[i].line.secret != l.secret
}

ghost predicate MayBind(t: Trace, side: End, peer: Peer, c: nat) {
  Active(t,side.self) && Disconnect(side,c) !in t &&
  (forall i: nat :: (i < |t| && t[i].Bind? && t[i].side == side && t[i].channelId == c)
    ==> t[i].other == peer)
}

ghost predicate MayAdopt(t: Trace, p: Peer, h: Chain) {
  Checked(t,h) && LocalAdopt(t,p,h)
}

ghost predicate LocalAdopt(t: Trace, p: Peer, h: Chain) {
  |h| > 0 && Active(t,p) && ExtendsViews(t,p,h) &&
  (forall i: nat :: (i < |t| && t[i].Bind? && t[i].channelId == h[0].room &&
    t[i].side.self == p && h[0].action == Promote) ==>
    (|h[0].roster| == 2 &&
      (h[0].actor == p || h[0].actor == t[i].other) &&
      (exists a,b :: a != b && a in h[0].roster && b in h[0].roster &&
        a.self == p && b.self == t[i].other)))
}

ghost predicate LocalDisplay(t: Trace, m: Letter, side: End, reportedEnvelope: Envelope) {
  reportedEnvelope == Label(m) && m.dest == side.self && Active(t,side.self) &&
  Bound(t,side,m.from,m.thread) && !Blocked(t,m.dest,m.from) && Hold(m.dest,m.id) !in t
}

ghost predicate Enabled(t: Trace, e: Event) {
  match e
    case Install(p) => Genuine(p) && Fresh(t,p)
    case Rename(p,q,n) => Active(t,p) && p.keys == q.keys && p.addr.account == q.addr.account &&
      (forall j: nat :: (j < |t| && t[j].Rename? && t[j].p.keys == p.keys) ==> t[j].stamp <= n)
    case Retire(p) => Active(t,p)
    case SignOut(p) => Active(t,p)
    case Reset(p) => Active(t,p)
    case Login(p,reported) => Active(t,p)
    case FirstUse(p,q) => CanLearn(t,p,q)
    case Compare(p,q) => Active(t,p) && Active(t,q)
    case Distrust(p,q) => Active(t,p)
    case Invite(l) => Active(t,l.maker) && UniqueLine(t,l)
    case Cancel(l) => Invite(l) in t
    case Expire(l) => Invite(l) in t
    case Decline(l,id) => Invite(l) in t
    case Ask(l,r,k,id) => Invite(l) in t && l.secret == r.ticket &&
      Active(t,r.newcomer) && (l.kind == Legacy || AcceptKeys(l.maker.keys,k))
    case Consent(a) => Active(t,a.signer)
    case PinBeforeSend(a) => CanPin(t,a)
    case Publish(a) => PinBeforeSend(a) in t && Active(t,a.signer) && Publish(a) !in t
    case Finish(a) => CanFinish(t,a)
    case Bind(side,q,c,f) => MayBind(t,side,q,c)
    case Disconnect(side,c) => Active(t,side.self)
    case Send(m) => CanAddress(t,m.from,m.dest)
    case Unsigned(p,account,window) => Active(t,p) && LegacyDisplay(window,
      exists q: Peer :: q.addr.account == account && (Recorded(t,p,q) || FirstUse(p,q) in t))
    case Display(m,side,reportedEnvelope) => AuthenticSend(t,m) && LocalDisplay(t,m,side,reportedEnvelope)
    case Hold(p,id) => Active(t,p)
    case Dismiss(p,id,marked,harness) => Active(t,p) && Hold(p,id) in t && CanPutAway(marked,harness)
    case ViewHistory(p,marked,harness,json,terminal) => Active(t,p) && PersonView(marked,harness,json,terminal)
    case Launch(m,l) => CanLaunch(t,m,l)
    case Issue(g) => Active(t,g.issuer) && g.token.Local? && g.limit > 0 &&
      (forall n: nat :: n < |t| && t[n].Issue? ==> t[n].grant.token != g.token)
    case GiveSeed(k,id,x) => Active(t,x.self) &&
      (k.Foreign? || exists g: Grant :: Issue(g) in t && g.token == k && g.room == id)
    case ApplyToRoom(q) => Active(t,q.candidate.self) &&
      GiveSeed(q.token,q.target,q.candidate) in t &&
      (forall n: nat :: n < |t| && t[n].ApplyToRoom? ==> t[n].form.nonce != q.nonce)
    case UseSeed(h,c,k) => c.action == Add && c.subject.self == c.actor &&
      SignChange(h,c) in t && GiveSeed(k,c.room,c.subject) in t
    case SignChange(h,c) => Active(t,c.actor)
    case Adopt(p,h) => MayAdopt(t,p,h)
    case Broadcast(post) => Current(t,post.writer.self,post.view) &&
      CanPost(Last(post.view).closes,post.checkedAt) && post.writer in Last(post.view).roster
    case ReadRoom(post,side,h) => CanReadRoom(t,post,side,h)
    case Notify(post,side,w,h) => CanReadRoom(t,post,side,h) && CanWake(post,side,w,h)
    case Crash => true
    case Relay => true
}

opaque ghost predicate Run(t: Trace) {
  forall i: nat :: i < |t| ==> Enabled(t[..i],t[i])
}

lemma Prefix(t: Trace, n: nat)
  requires Run(t) && n <= |t|
  ensures Run(t[..n])
{
  reveal Run();
  forall i: nat | i < n
    ensures Enabled(t[..n][..i],t[..n][i])
  {
    assert t[..n][..i] == t[..i];
    assert Enabled(t[..i],t[i]);
  }
}

lemma Origin(t: Trace, e: Event) returns (i: nat)
  requires Run(t) && e in t
  ensures i < |t| && t[i] == e && Enabled(t[..i],e) && Run(t[..i])
{
  reveal Run();
  i :| i < |t| && t[i] == e;
  Prefix(t,i);
}

lemma LocalOrigin(t: Trace, p: Peer)
  requires Run(t) && Live(t,p)
  ensures Genuine(p)
  ensures exists original: Peer :: Install(original) in t && original.keys == p.keys && original.addr.account == p.addr.account
  decreases |t|
{
  if Install(p) in t {
    var i := Origin(t,Install(p));
    assert Genuine(p);
  } else {
    var a: Peer, n: nat :| Rename(a,p,n) in t;
    var i := Origin(t,Rename(a,p,n));
    LocalOrigin(t[..i],a);
    var root: Peer :| Install(root) in t[..i] && root.keys == a.keys &&
      root.addr.account == a.addr.account;
    assert Install(root) in t;
  }
}

lemma RequestOrigin(t: Trace, r: Request)
  requires Run(t) && Issued(t,r)
  ensures Genuine(r.newcomer)
  ensures exists l: Line, offered: Pair, id: nat :: (
    Ask(l,r,offered,id) in t && Invite(l) in t && Genuine(l.maker) &&
    l.secret == r.ticket && (l.kind == Encrypted ==> offered == l.maker.keys))
{
  var l: Line, k: Pair, id: nat :| Ask(l,r,k,id) in t && l.secret == r.ticket;
  var i := Origin(t,Ask(l,r,k,id));
  LocalOrigin(t[..i],r.newcomer);
  var j := Origin(t[..i],Invite(l));
  LocalOrigin(t[..i][..j],l.maker);
  assert Invite(l) in t;
  assert l.kind == Encrypted ==> k == l.maker.keys;
}

lemma PinOrigin(t: Trace, a: Approval)
  requires Run(t) && PinBeforeSend(a) in t
  ensures Consent(a) in t && Issued(t,a.req) && Genuine(a.req.newcomer)
  ensures a.signer in a.own && Genuine(a.signer)
  ensures forall q <- a.own :: Genuine(q) && q.addr.account == a.signer.addr.account
{
  var i := Origin(t,PinBeforeSend(a));
  assert CanPin(t[..i],a);
  RequestOrigin(t[..i],a.req);
  var l: Line, k: Pair, id: nat :| l.secret == a.req.ticket && Ask(l,a.req,k,id) in t[..i];
  assert Ask(l,a.req,k,id) in t;
  LocalOrigin(t[..i],a.signer);
  forall q | q in a.own
    ensures Genuine(q) && q.addr.account == a.signer.addr.account
  {
    LocalOrigin(t[..i],q);
  }
}

lemma MutualAuthentication(t: Trace, a: Approval)
  requires Run(t) && Finish(a) in t
  ensures Genuine(a.signer) && Genuine(a.req.newcomer)
  ensures Consent(a) in t && Issued(t,a.req)
  ensures forall q <- a.own :: Genuine(q) && q.addr.account == a.signer.addr.account
  ensures a.signer in a.own
  ensures exists i: nat, j: nat, k: nat :: i < j < k < |t| && t[i] == PinBeforeSend(a) && t[j] == Publish(a) && t[k] == Finish(a)
{
  var k := Origin(t,Finish(a));
  var l: Line, pair: Pair :| Ask(l,a.req,pair,a.id) in t[..k] && AcceptKeys(l.maker.keys,a.signer.keys);
  var ask := Origin(t,Ask(l,a.req,pair,a.id));
  var made := Origin(t[..ask],Invite(l));
  LocalOrigin(t[..ask][..made],l.maker);
  assert Genuine(a.signer);
  assert Publish(a) in t[..k];
  var j := Origin(t[..k],Publish(a));
  assert t[..k][..j] == t[..j];
  var i := Origin(t[..j],PinBeforeSend(a));
  assert t[i] == PinBeforeSend(a) && t[j] == Publish(a) && t[k] == Finish(a);
  assert PinBeforeSend(a) in t;
  PinOrigin(t,a);
}

lemma Extend(t: Trace, e: Event)
  requires Run(t) && Enabled(t,e)
  ensures Run(t + [e])
{
  reveal Run();
  var s := t + [e];
  forall j: nat | j < |s|
    ensures Enabled(s[..j],s[j])
  {
    if j == |t| {
      assert s[..j] == t && s[j] == e;
    } else {
      assert s[..j] == t[..j] && s[j] == t[j];
    }
  }
}
