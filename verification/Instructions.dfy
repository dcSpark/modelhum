// A qualified instruction requires a local grant and the particular key
// pair, including its box key. Reports of account ownership play no role.
ghost predicate Backed(t: Trace, viewer: Peer, candidate: Peer) {
  Recorded(t,viewer,candidate) ||
    (Active(t,candidate) && candidate.addr.account == viewer.addr.account &&
     candidate.addr.device == viewer.addr.device)
}

ghost predicate PinSources(t: Trace, viewer: Peer, changes: seq<Binding>) {
  PinHistory(map[],changes) &&
  (forall i: nat :: i < |changes| ==> (
    changes[i].peer.addr.account == viewer.addr.account &&
    (changes[i].basis in {Agree,Vouched} ==> Backed(t,viewer,changes[i].peer))))
}

ghost predicate VerifiedPeer(book: Book, account: nat, keys: Pair) {
  keys in book && book[keys].placed && book[keys].name.account == account && book[keys].status == Compared
}

ghost predicate VerifiedMembers(book: Book, account: nat, roster: map<End,Role>, explicit: bool) {
  FullRoom(explicit,account,roster) &&
  forall e <- roster.Keys :: VerifiedPeer(book,account,e.self.keys)
}

lemma ComparedIndex(changes: seq<Binding>, n: nat, k: Pair) returns (j: nat)
  requires n <= |changes|
  requires k in BookAt(map[],changes,n) && BookAt(map[],changes,n)[k].status == Compared
  ensures j < n && changes[j].peer.keys == k && changes[j].basis in {Agree,Vouched}
  decreases n
{
  if n == 0 { assert BookAt(map[],changes,0) == map[]; assert false; }
  var i := n-1;
  var state := BookAt(map[],changes,i);
  var s := changes[i];
  assert BookAt(map[],changes,n) == Place(state,s.peer,s.at,s.basis);
  if s.peer.keys == k && s.basis in {Agree,Vouched} {
    j := i;
  } else {
    assert k in state && state[k].status == Compared;
    j := ComparedIndex(changes,i,k);
  }
}

lemma PinEvidence(t: Trace, viewer: Peer, changes: seq<Binding>, n: nat, k: Pair) returns (j: nat)
  requires Run(t) && PinSources(t,viewer,changes) && n <= |changes|
  requires k in BookAt(map[],changes,n) && BookAt(map[],changes,n)[k].status == Compared
  ensures k.sign.Local? && k.sign == k.box
  ensures j < n && changes[j].peer.keys == k && changes[j].basis in {Agree,Vouched}
  ensures Backed(t,viewer,changes[j].peer)
{
  j := ComparedIndex(changes,n,k);
  var q := changes[j].peer;
  assert Backed(t,viewer,q);
  if Recorded(t,viewer,q) { TrustOrigin(t,viewer,q); }
  else { LocalOrigin(t,q); }
}

ghost predicate DirectPermission(b: Book, reader: Peer, bound: Pair, m: Letter, explicit: bool) {
  explicit && m.from.addr.account == reader.addr.account && bound == m.from.keys &&
  VerifiedPeer(b,reader.addr.account,m.from.keys)
}

lemma DirectInstruction(t: Trace, reader: Peer, bound: Pair, m: Letter, optIn: bool,
                        changes: seq<Binding>, evidence: Recipe)
  requires Run(t) && PinSources(t,reader,changes)
  requires DirectPermission(BookAt(map[],changes,|changes|),reader,bound,m,optIn)
  requires Learn(t,evidence) == Signature(m.from.keys.sign,Send(m))
  ensures optIn && bound == m.from.keys && m.from.addr.account == reader.addr.account
  ensures Genuine(m.from) && Send(m) in t
  ensures exists j: nat :: (j < |changes| && changes[j].peer.keys == m.from.keys &&
          changes[j].basis in {Agree,Vouched})
{
  var j := PinEvidence(t,reader,changes,|changes|,m.from.keys);
  SignatureOrigin(t,evidence,m.from.keys.sign,Send(m));
}

lemma AuthenticatedRoster(t: Trace, reader: Peer, changes: seq<Binding>, roster: map<End,Role>, explicit: bool)
  requires Run(t) && PinSources(t,reader,changes)
  requires VerifiedMembers(BookAt(map[],changes,|changes|),reader.addr.account,roster,explicit)
  ensures explicit && roster != map[]
  ensures forall e <- roster.Keys :: Genuine(e.self) && e.self.addr.account == reader.addr.account
{
  forall e | e in roster ensures Genuine(e.self) && e.self.addr.account == reader.addr.account {
    var j := PinEvidence(t,reader,changes,|changes|,e.self.keys);
  }
}

lemma RoomInstruction(t: Trace, reader: Peer, changes: seq<Binding>, current: map<End,Role>,
                      post: RoomPost, explicit: bool, evidence: Recipe)
  requires Run(t) && PinSources(t,reader,changes) && |post.view| > 0
  requires post.writer in Last(post.view).roster
  requires VerifiedMembers(BookAt(map[],changes,|changes|),reader.addr.account,current,explicit)
  requires VerifiedMembers(BookAt(map[],changes,|changes|),reader.addr.account,Last(post.view).roster,explicit)
  requires Learn(t,evidence) == Signature(post.writer.self.keys.sign,Broadcast(post))
  ensures explicit && post.writer.self.addr.account == reader.addr.account
  ensures Broadcast(post) in t && Genuine(post.writer.self)
  ensures forall e <- current.Keys :: Genuine(e.self)
  ensures forall e <- Last(post.view).roster.Keys :: Genuine(e.self)
{
  AuthenticatedRoster(t,reader,changes,current,explicit);
  AuthenticatedRoster(t,reader,changes,Last(post.view).roster,explicit);
  SignatureOrigin(t,evidence,post.writer.self.keys.sign,Broadcast(post));
}

lemma NoFirstUseAuthority(b: Book, k: Pair, account: nat)
  requires k !in b || b[k].status != Compared || !b[k].placed
  ensures !VerifiedPeer(b,account,k)
{}

lemma EmailCounterexampleBlocked(t: Trace, reader: Peer, steps: seq<Binding>)
  requires Run(t) && PinSources(t,reader,steps) && reader.addr.account == 1
  ensures exists roster: map<End,Role> :: (FullRoom(true,1,roster) &&
    !VerifiedMembers(BookAt(map[],steps,|steps|),1,roster,true))
{
  var roster, guest := SameEmailAlone();
  if VerifiedMembers(BookAt(map[],steps,|steps|),1,roster,true) {
    AuthenticatedRoster(t,reader,steps,roster,true);
  }
}
