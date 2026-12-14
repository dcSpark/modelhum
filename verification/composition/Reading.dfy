// The comparison history is the reader's own account. Conflict detection
// also sees entries from other accounts. These are local inputs.
datatype Rules = Rules(grant: bool, compared: seq<C.Binding>, contacts: C.Book)
datatype ChannelPeer = ChannelPeer(known: bool, keys: C.Pair, eligible: bool)

ghost function Comparisons(a: Rules): C.Book {
  C.BookAt(map[],a.compared,|a.compared|)
}

ghost predicate CheckedPair(a: Rules, account: nat, keys: C.Pair) {
  var b := Comparisons(a);
  exists k <- b.Keys :: C.ClientMatchedPin(b[k].name.account == account,b[k].placed,
    b[k].status == C.Compared,k == keys)
}

lemma MatchedEntry(a: Rules, account: nat, keys: C.Pair)
  requires CheckedPair(a,account,keys)
  ensures C.VerifiedPeer(Comparisons(a),account,keys)
{
  var b := Comparisons(a);
  var k :| k in b && C.ClientMatchedPin(b[k].name.account == account,b[k].placed,
    b[k].status == C.Compared,k == keys);
  C.SourceMatchedPin(b[k].name.account == account,b[k].placed,b[k].status == C.Compared,k == keys);
}

ghost predicate DirectOrder(m: C.Letter, a: Rules, end: ChannelPeer) {
  C.ClientDirectInstruction(a.grant,m.from.addr.account == m.dest.addr.account,true,
    end.eligible,end.known,end.keys == m.from.keys,CheckedPair(a,m.dest.addr.account,m.from.keys))
}

ghost predicate OffersTrust(a: Rules, account: nat, end: ChannelPeer, room: bool,
                            named: bool, ours: bool, connecting: bool, signer: C.Pair) {
  var matched := C.ClientComparedChannelPeer(end.known,connecting,end.keys == signer,CheckedPair(a,account,end.keys));
  !C.ClientHideTrustOffer(a.grant,room,!named,ours,matched)
}

lemma ComparedOffer(t: C.Trace, reader: C.Peer, a: Rules, end: ChannelPeer, room: bool,
                    named: bool, ours: bool, connecting: bool, signer: C.Pair)
  requires C.Run(t) && C.PinSources(t,reader,a.compared)
  requires OffersTrust(a,reader.addr.account,end,room,named,ours,connecting,signer)
  ensures !a.grant && !room && named && ours && end.known
  ensures !connecting ==> end.keys == signer
  ensures C.VerifiedPeer(Comparisons(a),reader.addr.account,end.keys)
  ensures exists j: nat :: (j < |a.compared| && a.compared[j].peer.keys == end.keys &&
    C.Backed(t,reader,a.compared[j].peer))
  ensures forall m: C.Letter :: !DirectOrder(m,a,end)
{
  var checked := CheckedPair(a,reader.addr.account,end.keys);
  var matched := C.ClientComparedChannelPeer(end.known,connecting,end.keys == signer,checked);
  C.SourceHideTrustOffer(a.grant,room,!named,ours,matched);
  C.SourceComparedChannelPeer(end.known,connecting,end.keys == signer,checked);
  MatchedEntry(a,reader.addr.account,end.keys);
  var j := C.PinEvidence(t,reader,a.compared,|a.compared|,end.keys);
  forall m: C.Letter
    ensures !DirectOrder(m,a,end)
  {
    C.SourceDirectInstruction(a.grant,m.from.addr.account == m.dest.addr.account,true,
      end.eligible,end.known,end.keys == m.from.keys,CheckedPair(a,m.dest.addr.account,m.from.keys));
  }
}

lemma SelectHeldEnd(opener: nat, joiner: nat, session: nat, pick: nat)
  requires opener != joiner && opener != 0 && joiner != 0 && session != 0
  requires pick <= 2
  ensures var selected := if pick == 1 then opener else if pick == 2 then joiner else 0;
    C.ClientRejectHeldEnd(session == opener || session == joiner,selected != session) <==>
      (session == opener && pick != 1) || (session == joiner && pick != 2)
{
  var selected := if pick == 1 then opener else if pick == 2 then joiner else 0;
  C.SourceRejectHeldEnd(session == opener || session == joiner,selected != session);
}

ghost predicate RoomPolicy(a: Rules, account: nat, members: map<C.End,C.Role>) {
  C.ClientVerifiedRoster(C.FullRoom(a.grant,account,members),
    forall p <- members.Keys :: CheckedPair(a,account,p.self.keys) && !C.RosterConflict(a.contacts,p.self))
}

ghost predicate RoomOrder(post: C.RoomPost, view: C.Chain, reader: C.Peer, a: Rules) {
  C.SameEpoch(post,view) && C.ClientRoomInstruction(
    RoomPolicy(a,reader.addr.account,C.Last(view).roster),
    RoomPolicy(a,reader.addr.account,view[|post.view|-1].roster))
}

lemma VerifiedSeats(a: Rules, account: nat, members: map<C.End,C.Role>, other: map<C.End,C.Role>)
  requires RoomPolicy(a,account,members) && other.Keys == members.Keys
  ensures C.VerifiedMembers(Comparisons(a),account,other,a.grant)
  ensures forall p <- other.Keys :: !C.RosterConflict(a.contacts,p.self)
{
  C.SourceVerifiedRoster(C.FullRoom(a.grant,account,members),
    forall p <- members.Keys :: CheckedPair(a,account,p.self.keys) && !C.RosterConflict(a.contacts,p.self));
  forall p <- other.Keys
    ensures C.VerifiedPeer(Comparisons(a),account,p.self.keys) && p.self.addr.account == account
    ensures !C.RosterConflict(a.contacts,p.self)
  {
    assert p in members;
    MatchedEntry(a,account,p.self.keys);
  }
  assert |other| == |members| && C.FullRoom(a.grant,account,other);
}

lemma DirectOrigin(t: C.Trace, m: C.Letter, x: SealedLetter, r: C.Recipe, a: Rules, end: ChannelPeer)
  requires C.Run(t) && C.PinSources(t,m.dest,a.compared) && AcceptedLetter(t,m,r,x)
  requires DirectOrder(m,a,end)
  ensures a.grant && end.known && end.keys == m.from.keys && m.from.addr.account == m.dest.addr.account
  ensures C.Genuine(m.from) && C.Send(m) in t
  ensures C.VerifiedPeer(Comparisons(a),m.dest.addr.account,m.from.keys)
{
  DecodedLetter(t,m,r,x);
  C.SourceDirectInstruction(a.grant,m.from.addr.account == m.dest.addr.account,true,
    end.eligible,end.known,end.keys == m.from.keys,CheckedPair(a,m.dest.addr.account,m.from.keys));
  MatchedEntry(a,m.dest.addr.account,m.from.keys);
  C.DirectInstruction(t,m.dest,end.keys,m,a.grant,a.compared,r);
}

lemma GroupOrigin(t: C.Trace, post: C.RoomPost, view: C.Chain, side: C.End,
                  x: RoomPacket, r: C.Recipe, a: Rules)
  requires C.Run(t) && C.PinSources(t,side.self,a.compared) && C.LocalReader(t,post,side,view)
  requires AcceptedGroup(t,post,r,x) && RoomOrder(post,view,side.self,a)
  ensures a.grant && C.Broadcast(post) in t && C.Genuine(post.writer.self)
  ensures post.writer.self.addr.account == side.self.addr.account
  ensures forall p <- C.Last(view).roster.Keys + C.Last(post.view).roster.Keys ::
    C.Genuine(p.self) && p.self.addr.account == side.self.addr.account &&
    !C.RosterConflict(a.contacts,p.self)
{
  var account := side.self.addr.account;
  var current := C.Last(view).roster;
  var prior := view[|post.view|-1].roster;
  var original := C.Last(post.view).roster;
  C.SourceRoomInstruction(RoomPolicy(a,account,current),RoomPolicy(a,account,prior));
  VerifiedSeats(a,account,current,current);
  VerifiedSeats(a,account,prior,original);
  C.RoomInstruction(t,side.self,a.compared,current,post,a.grant,r);
  C.AuthenticatedRoster(t,side.self,a.compared,current,a.grant);
  C.AuthenticatedRoster(t,side.self,a.compared,original,a.grant);
}

ghost predicate Accountable(t: C.Trace, e: C.Event, w: Evidence) {
  if e.Display? then
    w.Show? && (DirectOrder(e.letter,w.rules,w.peer) ==>
      w.rules.grant && w.peer.known && w.peer.keys == e.letter.from.keys &&
      C.Genuine(e.letter.from) && C.Send(e.letter) in t &&
      C.Bind(e.side,e.letter.from,e.letter.thread,true) in t)
  else if e.ReadRoom? || e.Notify? then
    w.Group? && |e.post.view| > 0 && |e.localView| > 0 &&
    !C.RosterConflict(w.rules.contacts,e.post.writer.self) &&
    (e.post.writer.self.keys.sign.Local? ==> C.Broadcast(e.post) in t) &&
    (e.ReadRoom? && RoomOrder(e.post,e.localView,e.side.self,w.rules) ==>
      w.rules.grant && C.Broadcast(e.post) in t &&
      forall p <- C.Last(e.localView).roster.Keys + C.Last(e.post.view).roster.Keys ::
        C.Genuine(p.self) && p.self.addr.account == e.side.self.addr.account &&
        !C.RosterConflict(w.rules.contacts,p.self))
  else true
}

lemma ReadSafety(t: C.Trace, e: C.Event, r: C.Recipe, w: Evidence)
  requires C.Run(t) && Transition(t,e,r,w)
  ensures Accountable(t,e,w)
{
  if e.Display? {
    if DirectOrder(e.letter,w.rules,w.peer) {
      DirectOrigin(t,e.letter,w.direct,r,w.rules,w.peer);
    }
  } else if e.ReadRoom? || e.Notify? {
    var post := e.post; var h := e.localView;
    C.HistoricalReceipt(t,h,post,e.side,r,w.rules.contacts);
    if e.ReadRoom? && RoomOrder(post,h,e.side.self,w.rules) {
      GroupOrigin(t,post,h,e.side,w.group,r,w.rules);
    }
  }
}
