ghost function SmallRoom(): C.Change {
  var writer := C.End(C.ExamplePeer(2),7); var reader := C.End(C.ExamplePeer(1),5);
  C.Change(3,C.Create,writer.self,writer,map[writer:=C.Admin,reader:=C.Member],C.Mention,false,4,{},C.Never)
}

ghost function ExamplePost(): C.RoomPost {
  C.RoomPost([SmallRoom()],C.End(C.ExamplePeer(2),7),21,22,100)
}

ghost function ExampleWake(): C.Wake { C.Wake(false,false,true,false,4) }

ghost function GroupRun(compared: bool): C.Trace {
  var p := ExamplePost(); var h := p.view; var reader := C.End(C.ExamplePeer(1),5);
  InitialContact(compared) + [C.SignChange([],SmallRoom()),C.Adopt(p.writer.self,h),C.Adopt(reader.self,h),
    C.Broadcast(p),C.Notify(p,reader,ExampleWake(),h),C.ReadRoom(p,reader,h)]
}

lemma PrefixRoom(compared: bool, i: nat)
  requires 4 <= i <= 10
  ensures var t := GroupRun(compared)[..i];
    InitialContact(compared) <= t && NoRemoval(t) &&
    (forall j: nat :: j < i ==> (!t[j].Bind? && (t[j].Adopt? ==> t[j].history == [SmallRoom()])))
{
  var t := GroupRun(compared)[..i];
  forall j: nat | j < i
    ensures !t[j].Bind? && (t[j].Adopt? ==> t[j].history == [SmallRoom()])
    ensures !t[j].Reset? && !t[j].Retire? && !t[j].Rename? && !t[j].Distrust?
  {
    assert t[j] == GroupRun(compared)[j];
    assert j == 0 || j == 1 || j == 2 || j == 3 || j == 4 || j == 5 || j == 6 || j == 7 || j == 8 || j == 9;
  }
  forall e <- t ensures !e.Reset? && !e.Retire? && !e.Rename? && !e.Distrust? {
    var j :| 0 <= j < i && t[j] == e;
  }
}

lemma FirstRoster(compared: bool, i: nat)
  requires 5 <= i <= 10
  ensures var t := GroupRun(compared)[..i]; var h := [SmallRoom()];
    C.DeliveredChain(t,h) && C.Checked(t,h) && C.LocalAdopt(t,C.ExamplePeer(1),h) &&
    C.LocalAdopt(t,C.ExamplePeer(2),h)
{
  PrefixRoom(compared,i);
  var t := GroupRun(compared)[..i]; var c := SmallRoom(); var h := [c];
  InstalledPair(t,compared);
  assert t[4] == C.SignChange([],c);
  assert C.Learn(t,C.Published(4)) == C.Signature(c.actor.keys.sign,C.SignChange([],c));
  assert C.HasRole(c,c.actor,C.Admin);
  assert C.DeliveredChange(t,[],c) && C.ValidChange(t,[],c);
  assert h[..0] == [];
  forall j: nat | j < |h|
    ensures C.DeliveredChange(t,h[..j],h[j]) && C.ValidChange(t,h[..j],h[j])
  { assert j == 0; }
  assert C.ExtendsViews(t,C.ExamplePeer(1),h) && C.ExtendsViews(t,C.ExamplePeer(2),h);
}

lemma SendToRoom(compared: bool)
  ensures var t := GroupRun(compared);
    C.ProtectedSend(t[..7],t[7]) && Transition(t[..7],t[7],C.Guess(0),LocalInput)
{
  var xs := GroupRun(compared);
  var t := xs[..7]; var p := ExamplePost();
  PrefixRoom(compared,7);
  FirstRoster(compared,7);
  InstalledPair(t,compared);
  assert t[5] == C.Adopt(p.writer.self,p.view);
  assert C.Current(t,p.writer.self,p.view);
  assert p.writer in SmallRoom().roster;
  forall e <- SmallRoom().roster.Keys
    ensures e.self == p.writer.self || C.Matched(t,p.writer.self,e.self)
  {
    assert e == p.writer || e == C.End(C.ExamplePeer(1),5);
  }
  assert C.AllMembersMatched(t,p);
}

lemma ExampleEnvelope(t: C.Trace) returns (x: RoomPacket)
  requires 7 < |t| && t[7] == C.Broadcast(ExamplePost())
  ensures AcceptedGroup(t,ExamplePost(),C.Published(7),x)
{
  var p := ExamplePost();
  var raw := M.Group([21],[3],[1],[4],[2],[2],[],[1],[5],[22]);
  var slots := [M.Slot([1],[7]),M.Slot([2],[8])];
  var fields := C.SignedFields(p);
  x := RoomPacket(raw,raw,slots,slots,(m,ss) => fields);
  assert C.Learn(t,C.Published(7)) == C.Signature(p.writer.self.keys.sign,C.Broadcast(p));
  assert M.LinesOk(M.GroupRows(raw));
  assert forall k <- slots :: M.SlotOk(k);
}

lemma RoomSignal() returns (n: Notice)
  ensures WakeWith(ExamplePost(),C.End(C.ExamplePeer(1),5),[SmallRoom()],ExampleWake(),n)
{
  var p := G.Trigger(G.Mention,G.Member,false,false,false,false,true,false,false,false,4);
  n := Notice(G.Mark(1,0,0,map[]),1,0,p);
  G.SourceWake(p,4);
  assert G.Decide(p,4).wake;
  assert G.Eligible(n.mark,IdAt(ExamplePost(),n),0,G.Client(p,4).wake);
}

lemma RoomAccess(a: Rules, compared: bool)
  requires CheckedPair(a,1,C.ExamplePeer(1).keys) && CheckedPair(a,1,C.ExamplePeer(2).keys) == compared
  requires !C.RosterConflict(a.contacts,C.ExamplePeer(1)) && !C.RosterConflict(a.contacts,C.ExamplePeer(2))
  ensures RoomOrder(ExamplePost(),[SmallRoom()],C.ExamplePeer(1),a) == (a.grant && compared)
{
  var roster := SmallRoom().roster;
  assert C.FullRoom(a.grant,1,roster) == a.grant;
  if compared {
    forall p <- roster.Keys
      ensures CheckedPair(a,1,p.self.keys) && !C.RosterConflict(a.contacts,p.self)
    {
      assert p.self == C.ExamplePeer(1) || p.self == C.ExamplePeer(2);
    }
  } else { assert ExamplePost().writer in roster; }
  C.SourceVerifiedRoster(a.grant,compared);
  assert RoomPolicy(a,1,roster) == (a.grant && compared);
  C.SourceRoomInstruction(a.grant && compared,a.grant && compared);
}

lemma RoomReadStep(compared: bool, grant: bool, i: nat) returns (w: Evidence)
  requires i == 8 || i == 9
  ensures var t := GroupRun(compared);
    Transition(t[..i],t[i],C.Published(7),w)
  ensures w.Group? && RoomOrder(ExamplePost(),[SmallRoom()],C.ExamplePeer(1),w.rules) == (grant && compared)
{
  var xs := GroupRun(compared);
  var t := xs[..i]; var post := ExamplePost(); var side := C.End(C.ExamplePeer(1),5);
  PrefixRoom(compared,i);
  FirstRoster(compared,i);
  assert t[6] == C.Adopt(side.self,post.view);
  assert C.Current(t,side.self,post.view);
  assert C.LocalReader(t,post,side,post.view);
  assert t[7] == C.Broadcast(post);
  var packet := ExampleEnvelope(t);
  var rules := ExampleRules(t,grant,compared);
  RoomAccess(rules,compared);
  assert side in SmallRoom().roster;
  assert C.AcceptGroupText(rules.contacts,post.writer,side.self.keys,SmallRoom().roster,post.writer.session);
  var n := RoomSignal();
  w := Group(packet,n,rules);
  if i == 8 { assert xs[8].Notify?; } else { assert xs[9].ReadRoom?; }
}

lemma RoomReading(compared: bool, grant: bool, r: C.Recipe)
  returns (t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>)
  ensures t == GroupRun(compared)
  ensures Scheduled(t,packets,ws) && |t| == 10 && t[8].Notify? && t[9].ReadRoom? && ws[9].Group?
  ensures t[7] == C.Broadcast(t[9].post) && t[9].side.self.keys != t[9].post.writer.self.keys
  ensures Qualified(t[..9],t[9],ws[9]) && C.Learn(t,r) != C.Content(7)
  ensures RoomOrder(t[9].post,t[9].localView,t[9].side.self,ws[9].rules) == (grant && compared)
{
  t := GroupRun(compared);
  var g := C.Guess(0); var send := C.Published(7);
  var notice := RoomReadStep(compared,grant,8);
  var read := RoomReadStep(compared,grant,9);
  var l := LocalInput;
  ws := [l,l,l,l,l,l,l,l,notice,read];
  packets := [g,g,g,g,g,g,g,g,send,send];
  SendToRoom(compared);
  forall i: nat | i < |t|
    ensures !t[i].Launch? && Transition(t[..i],t[i],packets[i],ws[i])
  {
    if i < 4 {
      ContactStep(compared,i);
      assert t[..i] == InitialContact(compared)[..i] && t[i] == InitialContact(compared)[i];
      assert packets[i] == g && ws[i] == LocalInput;
    } else if i == 4 {
      PrefixRoom(compared,i);
      InstalledPair(t[..i],compared);
    } else if i == 5 || i == 6 {
      FirstRoster(compared,i);
      assert t[i].Adopt? && (t[i].p == C.ExamplePeer(1) || t[i].p == C.ExamplePeer(2));
    } else { assert i == 7 || i == 8 || i == 9; }
  }
  assert Scheduled(t,packets,ws);
  ScheduledSecurity(t,packets,ws,7,r,0);
  ScheduledSecurity(t,packets,ws,8,r,0);
  ScheduledSecurity(t,packets,ws,9,r,0);
}
