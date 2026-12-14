ghost predicate Live(t: Trace, p: Peer) {
  (Install(p) in t || (exists former: Peer, stamp: nat :: Rename(former,p,stamp) in t)) &&
  !(exists a: Peer :: a.keys == p.keys && (Retire(a) in t || Reset(a) in t))
}

ghost predicate Active(t: Trace, p: Peer) {
  Live(t,p) && !(exists q: Peer, stamp: nat :: Rename(p,q,stamp) in t)
}

ghost predicate Issued(t: Trace, r: Request) {
  exists l: Line, offered: Pair, id: nat :: l.secret == r.ticket && Ask(l,r,offered,id) in t
}

ghost predicate Pending(t: Trace, a: Approval) {
  exists l: Line, offered: Pair ::
    Ask(l,a.req,offered,a.id) in t && AcceptKeys(l.maker.keys,a.signer.keys)
}

ghost predicate Used(t: Trace, id: nat) {
  exists b: Approval :: b.req.ticket == id && PinBeforeSend(b) in t
}

// A MAC under a secret delivered only to an honest joiner can be replayed.
// Verification binds the canonical request, but not the relay-assigned join ID.
ghost predicate HeldLine(t: Trace, a: Approval, l: Line) {
  Invite(l) in t && l.secret == a.req.ticket &&
    l.maker.keys == a.signer.keys && Cancel(l) !in t && Expire(l) !in t && Decline(l,a.id) !in t
}

ghost predicate SignedApproval(t: Trace, a: Approval) {
  a.signer.keys.sign.Foreign? || Publish(a) in t
}

ghost predicate LocalPin(t: Trace, a: Approval) {
  Consent(a) in t && !Used(t,a.req.ticket) &&
  Active(t,a.signer) && a.signer in a.own &&
  a.signer.addr.account == a.req.newcomer.addr.account &&
  a.signer.addr.device != a.req.newcomer.addr.device &&
  (forall other <- a.own :: Active(t,other) &&
    other.addr.account == a.signer.addr.account && other.addr.device == a.signer.addr.device)
}

ghost predicate CanPin(t: Trace, a: Approval) {
  LocalPin(t,a) && Issued(t,a.req) && exists l: Line :: HeldLine(t,a,l)
}

ghost predicate CanFinish(t: Trace, a: Approval) {
  LocalFinish(t,a) && SignedApproval(t,a)
}

ghost predicate LocalFinish(t: Trace, a: Approval) {
  Pending(t,a) && a.signer in a.own &&
  Active(t,a.req.newcomer) && Finish(a) !in t
}

ghost predicate PairEvidence(e: Event, p: Peer, q: Peer) {
  e == Compare(p,q) ||
  (e.PinBeforeSend? && e.approval.signer == p && e.approval.req.newcomer == q) ||
  (e.Finish? && e.approval.req.newcomer == p && q in e.approval.own)
}

ghost predicate Recorded(t: Trace, p: Peer, q: Peer) {
  exists i: nat :: i < |t| && PairEvidence(t[i],p,q)
}

ghost predicate Matched(t: Trace, p: Peer, q: Peer) {
  Recorded(t,p,q) && Distrust(p,q) !in t
}

ghost predicate CanLearn(t: Trace, p: Peer, q: Peer) {
  Statement(t,q) && LocalPlacement(t,p,q)
}

ghost predicate LocalPlacement(t: Trace, p: Peer, q: Peer) {
  Active(t,p) && !Blocked(t,p,q) &&
  (forall i: nat, prior: Peer :: (i < |t| && PairEvidence(t[i],p,prior) && prior.addr == q.addr) ==>
    (prior.keys == q.keys || Left(t,prior)))
}

ghost predicate CanAddress(t: Trace, p: Peer, q: Peer) {
  CanLearn(t,p,q) && (Matched(t,p,q) || FirstUse(p,q) in t)
}

ghost predicate AuthenticSend(t: Trace, m: Letter) {
  m.from.keys.sign.Foreign? || Send(m) in t
}

ghost predicate Bound(t: Trace, s: End, peer: Peer, c: nat) {
  (Bind(s,peer,c,true) in t || Bind(s,peer,c,false) in t) && Disconnect(s,c) !in t
}

ghost predicate CanLaunch(t: Trace, m: Letter, l: Limits) {
  AuthenticSend(t,m) && LocalLaunch(t,m,l)
}

ghost predicate LocalLaunch(t: Trace, m: Letter, l: Limits) {
  Active(t,m.dest) && !Blocked(t,m.dest,m.from) && m.body.Start? && m.thread != m.body.channel &&
  CanStart(l.on,l.wide,m.from.addr.account == m.dest.addr.account,
           m.from.addr.device != m.dest.addr.device,Matched(t,m.dest,m.from),
           Distance(l.now,m.sentAt),m.body.wide,
           exists k: nat :: k < |t| && t[k].Launch? &&
             t[k].letter.dest.keys == m.dest.keys && t[k].letter.id == m.id,
           l.running,l.hourly)
}
