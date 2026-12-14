ghost predicate RosterConflict(b: Book, p: Peer) {
  exists k <- b.Keys ::
    var shared := k.sign == p.keys.sign || k.box == p.keys.box;
    (b[k].status == Mismatch && shared) ||
    ((HoldsAt(b,k,p.addr) || shared) && (k != p.keys || b[k].name.account != p.addr.account))
}

ghost predicate AcceptGroupText(b: Book, sender: End, reader: Pair, members: map<End,Role>, seat: nat) {
  sender in members && sender.session == seat && !RosterConflict(b,sender.self) &&
  exists e <- members.Keys :: e.self.keys == reader
}

lemma RoomContinuity(b: Book, sender: End, reader: Pair, members: map<End,Role>, seat: nat)
  requires AcceptGroupText(b,sender,reader,members,seat)
  ensures sender.session == seat && sender in members
  ensures forall k <- b.Keys :: HoldsAt(b,k,sender.self.addr) ==> k == sender.self.keys
  ensures forall k <- b.Keys :: k.sign == sender.self.keys.sign || k.box == sender.self.keys.box ==>
    k == sender.self.keys && b[k].status != Mismatch && b[k].name.account == sender.self.addr.account
{}

lemma RoomHold(reader: Pair, members: map<End,Role>, seat: nat, b: Book, p: End, k: Pair)
  requires k in b && b[k].status == Mismatch
  requires p.self.keys.sign == k.sign || p.self.keys.box == k.box
  ensures !AcceptGroupText(b,p,reader,members,seat)
  ensures RosterConflict(b,p.self)
{}

lemma HistoricalReceipt(t: Trace, h: Chain, post: RoomPost, side: End, r: Recipe, pins: Book)
  requires Run(t) && Current(t,side.self,h) && SameEpoch(post,h)
  requires AcceptGroupText(pins,post.writer,side.self.keys,h[|post.view|-1].roster,post.writer.session)
  requires Learn(t,r) == Signature(post.writer.self.keys.sign,Broadcast(post))
  ensures exists seat <- Last(post.view).roster.Keys :: seat.self.keys == side.self.keys
  ensures post.writer in Last(post.view).roster
  ensures post.writer.self.keys.sign.Local? ==> Broadcast(post) in t
  ensures forall k <- pins.Keys :: HoldsAt(pins,k,post.writer.self.addr) ==> k == post.writer.self.keys
  ensures post.writer.self.keys in pins ==> pins[post.writer.self.keys].status != Mismatch
{
  var roster := h[|post.view|-1].roster;
  RoomContinuity(pins,post.writer,side.self.keys,roster,post.writer.session);
  if post.writer.self.keys.sign.Local? {
    SignatureOrigin(t,r,post.writer.self.keys.sign,Broadcast(post));
  }
}

datatype PostFields = Fields(room: nat, epoch: nat, seats: set<End>, writer: End, id: nat, payload: nat, at: nat)
ghost function SignedFields(p: RoomPost): PostFields
  requires |p.view| > 0
{
  Fields(Last(p.view).room,|p.view|,Last(p.view).roster.Keys,p.writer,p.id,p.payload,p.checkedAt)
}

lemma SameSignedFields(p: RoomPost, q: RoomPost)
  requires |p.view| > 0 && |q.view| > 0 && SignedFields(p) == SignedFields(q)
  ensures SameEpoch(p,q.view) && SameEpoch(q,p.view)
  ensures p.id == q.id && p.writer == q.writer && p.payload == q.payload
  ensures Recipients(Broadcast(p)) == Recipients(Broadcast(q))
{
  forall k | k in Recipients(Broadcast(p)) + Recipients(Broadcast(q))
    ensures k in Recipients(Broadcast(p)) && k in Recipients(Broadcast(q))
  {
    if k in Recipients(Broadcast(p)) {
      var x :| x in Last(p.view).roster && x.self.keys.box == k;
      assert x in Last(q.view).roster;
    } else {
      var x :| x in Last(q.view).roster && x.self.keys.box == k;
      assert x in Last(p.view).roster;
    }
  }
}

ghost function CommonRoom(): Change {
  var a := ExamplePeer(1);
  var b := ExamplePeer(2);
  Change(8,Create,a,End(a,0),map[End(a,0):=Admin,End(b,0):=Member],Mention,false,3,{},Never)
}

ghost function Branch(mode: Mode): Chain {
  var c := CommonRoom();
  [c,c.(mode := mode,action := Policy)]
}

ghost function SignedPolicies(): Trace {
  var h := CommonRoom();
  [Install(ExamplePeer(1)),Install(ExamplePeer(2)),SignChange([],h),
   SignChange([h],Branch(Direct)[1]),SignChange([h],Branch(Mention)[1])]
}

lemma TwoPolicies(mode: Mode)
  requires mode == Direct || mode == Mention
  ensures DeliveredChain(SignedPolicies(),Branch(mode))
{
  var t := SignedPolicies();
  var h := CommonRoom();
  DeliveredRoot(t,h,2);
  var c := Branch(mode)[1];
  var i := if mode == Direct then 3 else 4;
  assert Learn(t,Published(i)) == Signature(c.actor.keys.sign,SignChange([h],c));
  assert AdminOf(h,c.actor);
  assert DeliveredChange(t,[h],c);
  var v := Branch(mode);
  assert v[..0] == [] && v[..1] == [h];
  forall j: nat | j < |v| ensures DeliveredChange(t,v[..j],v[j]) {
    assert j == 0 || j == 1;
  }
}

lemma PolicyIsHidden(observer: (PostFields,Chain,nat) -> bool, tape: nat)
  returns (a: RoomPost,b: RoomPost,reader: End,w: Wake)
  ensures Run(SignedPolicies())
  ensures DeliveredChain(SignedPolicies(),a.view) && DeliveredChain(SignedPolicies(),b.view)
  ensures SameEpoch(a,b.view) && SignedFields(a) == SignedFields(b)
  ensures reader in Last(a.view).roster && reader in Last(b.view).roster
  ensures CanWake(a,reader,w,a.view) && !CanWake(b,reader,w,b.view)
  ensures observer(SignedFields(a),b.view,tape) != CanWake(a,reader,w,a.view) ||
          observer(SignedFields(b),b.view,tape) != CanWake(b,reader,w,b.view)
{
  var t: Trace := [];
  assert Run(t) by { reveal Run(); }
  Extend(t,Install(ExamplePeer(1)));
  t := t + [Install(ExamplePeer(1))];
  Extend(t,Install(ExamplePeer(2)));
  t := t + [Install(ExamplePeer(2))];
  Extend(t,SignChange([],CommonRoom()));
  t := t + [SignChange([],CommonRoom())];
  Extend(t,SignChange([CommonRoom()],Branch(Direct)[1]));
  t := t + [SignChange([CommonRoom()],Branch(Direct)[1])];
  Extend(t,SignChange([CommonRoom()],Branch(Mention)[1]));
  assert t + [SignChange([CommonRoom()],Branch(Mention)[1])] == SignedPolicies();
  TwoPolicies(Direct);
  TwoPolicies(Mention);
  reader := End(ExamplePeer(1),0);
  var writer := End(ExamplePeer(2),0);
  a := RoomPost(Branch(Direct),writer,1,8,1);
  b := a.(view := Branch(Mention));
  w := Wake(false,false,false,false,1);
  assert SignedFields(a) == SignedFields(b);
  SameSignedFields(a,b);
}
