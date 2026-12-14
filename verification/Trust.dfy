// depth is the number of components supplied by the caller, after normalization.
predicate Reaches(asked: Address, depth: nat, offered: Address) {
  1 <= depth <= 3 && asked.account == offered.account &&
  (depth >= 2 ==> asked.device == offered.device) &&
  (depth == 3 ==> asked.agent == offered.agent)
}

predicate MayPlace(reaches: bool, signed: bool, writerMatches: bool, known: bool,
                   timeOK: bool, blocked: bool, occupied: bool, left: bool, optIn: bool) {
  reaches && signed && writerMatches && (!known || (timeOK && !blocked)) &&
  (!occupied || left) && (known || optIn)
}

predicate LegacyDisplay(window: bool, knownIdentity: bool) {
  window && !knownIdentity
}

datatype Envelope = Envelope(mid: nat, thread: nat, reply: nat, source: nat, target: nat)

function Label(m: Letter): Envelope {
  Envelope(m.id,m.thread,m.reply,m.from.addr.account,m.dest.addr.account)
}

ghost predicate Statement(t: Trace, q: Peer) {
  q.keys.sign.Foreign? || Install(q) in t ||
  (exists p: Peer, stamp: nat :: Rename(p,q,stamp) in t)
}

ghost predicate Left(t: Trace, p: Peer) {
  exists q: Peer, stamp: nat :: Rename(p,q,stamp) in t && q.addr != p.addr
}

ghost predicate Blocked(t: Trace, p: Peer, q: Peer) {
  exists x: Peer :: Distrust(p,x) in t && x.keys == q.keys && x.addr.account == q.addr.account
}

lemma StatementOrigin(t: Trace, q: Peer)
  requires Run(t) && Statement(t,q) && q.keys.sign.Local?
  ensures Genuine(q)
{
  if Install(q) in t {
    var i := Origin(t,Install(q));
  } else {
    var p: Peer, stamp: nat :| Rename(p,q,stamp) in t;
    var i := Origin(t,Rename(p,q,stamp));
    LocalOrigin(t[..i],p);
  }
}

lemma PinContinuity(t: Trace, i: nat, prior: Peer)
  requires Run(t) && i < |t| && t[i].Send?
  requires Recorded(t[..i],t[i].letter.from,prior) && t[i].letter.dest.addr == prior.addr
  ensures t[i].letter.dest.keys == prior.keys || Left(t[..i],prior)
  ensures !Blocked(t[..i],t[i].letter.from,t[i].letter.dest)
{
  AtStep(t,i);
  var j: nat :| j < i && PairEvidence(t[..i][j],t[i].letter.from,prior);
}

lemma LocalErasure(t: Trace, i: nat, j: nat, p: Peer)
  requires Run(t) && i < j < |t| && (t[i] == Retire(p) || t[i] == Reset(p))
  ensures forall q: Peer :: q.keys == p.keys ==> !Live(t[..j],q)
  ensures t[j].Install? ==> t[j].p.keys != p.keys
  ensures t[j].Send? ==> t[j].letter.from.keys != p.keys
  ensures t[j].Display? || t[j].Launch? ==> t[j].letter.dest.keys != p.keys
  ensures t[j].Broadcast? ==> t[j].post.writer.self.keys != p.keys
  ensures t[j].Notify? || t[j].ReadRoom? ==> t[j].side.self.keys != p.keys
{
  AtStep(t,i);
  AtStep(t,j);
  assert t[..j][i] == t[i];
  assert t[i] in t[..j];
  LocalOrigin(t[..i],p);
  var q: Peer :| Install(q) in t[..i] && q.keys == p.keys && q.addr.account == p.addr.account;
  var k := Origin(t[..i],Install(q));
  assert t[..j][k] == Install(q);
}

lemma LocalRollback(t: Trace, i: nat, j: nat)
  requires Run(t) && i < j < |t| && t[i].Adopt? && t[j].Adopt? && t[i].p == t[j].p
  requires |t[i].history| > 0 && |t[j].history| > 0
  requires Last(t[i].history).room == Last(t[j].history).room
  ensures t[i].history <= t[j].history
{
  AtStep(t,j);
  assert t[..j][i] == t[i];
}

lemma FullTrustRequiresLocalConsent(flag: bool, account: nat, roster: map<End,Role>, viewer: End)
  requires FullRoom(flag,account,roster) && viewer in roster
  ensures flag && viewer.self.addr.account == account && account != 0
{
}

// An address signature covers one full name. For a shorter lookup the relay
// can choose between two authentic statements under the same prefix.
lemma AmbiguousDefault(depth: nat) returns (t: Trace, a: Peer, b: Peer)
  requires depth == 1 || depth == 2
  ensures Run(t) && Statement(t,a) && Statement(t,b)
  ensures Genuine(a) && Genuine(b) && a.keys != b.keys
  ensures Reaches(a.addr,depth,b.addr) && Reaches(a.addr,depth,a.addr) && !Reaches(a.addr,3,b.addr)
{
  a := Peer(At(1,1,1),Keys(Local(10),Local(10)));
  b := Peer(At(1,1,2),Keys(Local(11),Local(11)));
  t := [];
  assert Run(t) by { reveal Run(); }
  Extend(t,Install(a));
  t := t + [Install(a)];
  Extend(t,Install(b));
  t := t + [Install(b)];
}

lemma LoginCannotCompare(t: Trace, p: Peer, q: Peer, account: nat)
  ensures Recorded(t + [Login(p,account)],p,q) <==> Recorded(t,p,q)
{
  var u := t + [Login(p,account)];
  if Recorded(u,p,q) {
    var i: nat :| i < |u| && PairEvidence(u[i],p,q);
    assert i < |t| && u[i] == t[i];
  }
  if Recorded(t,p,q) {
    var i: nat :| i < |t| && PairEvidence(t[i],p,q);
    assert u[i] == t[i];
  }
}
