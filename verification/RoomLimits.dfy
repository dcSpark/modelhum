// A verified prefix is sufficient. A directory report alone is not.
ghost predicate KnownFirst(t: Trace, reader: Peer, root: Change) {
  forall e <- root.roster :: e.self == reader || Matched(t,reader,e.self)
}

lemma AnchoredGroup(t: Trace, reader: Peer, h: Chain)
  requires Run(t) && Active(t,reader) && DeliveredChain(t,h)
  requires KnownFirst(t,reader,h[0]) && ReviewDiscipline(t,h)
  ensures Checked(t,h) && GroupSafe(t,h)
  ensures forall i: nat :: i < |h| ==> AuthenticRoster(h[i]) && SignChange(h[..i],h[i]) in t
  ensures forall i: nat :: (i < |h| && h[i].action == Add &&
    h[i].actor.addr.account != h[i].subject.self.addr.account) ==> i > 0 && Reviewed(t,h[..i],h[i])
{
  AuthenticateChain(t,h);
  LocalOrigin(t,reader);
  forall e <- h[0].roster
    ensures Genuine(e.self)
  {
    if e.self != reader { TrustOrigin(t,reader,e.self); }
  }
  assert AuthenticRoster(h[0]);
  forall i: nat | i < |h|
    ensures AuthenticRoster(h[i]) && SignChange(h[..i],h[i]) in t
    ensures h[i].action == Add && h[i].actor.addr.account != h[i].subject.self.addr.account ==>
      i > 0 && Reviewed(t,h[..i],h[i])
  {
    AnchoredMembership(t,h,i);
  }
}

lemma HistoricalSender(t: Trace, reader: Peer, h: Chain, m: RoomPost, evidence: Recipe)
  requires Run(t) && Active(t,reader) && DeliveredChain(t,h)
  requires KnownFirst(t,reader,h[0]) && ReviewDiscipline(t,h)
  requires SameEpoch(m,h) && m.writer in h[|m.view|-1].roster
  requires Learn(t,evidence) == Signature(m.writer.self.keys.sign,Broadcast(m))
  ensures Genuine(m.writer.self) && Broadcast(m) in t
{
  AnchoredGroup(t,reader,h);
  assert AuthenticRoster(h[|m.view|-1]);
  SignatureOrigin(t,evidence,m.writer.self.keys.sign,Broadcast(m));
}

lemma ReviewedExample() returns (t: Trace, h: Chain)
  ensures Run(t) && DeliveredChain(t,h) && ReviewDiscipline(t,h)
  ensures |h| == 2 && AuthenticRoster(h[0]) && AuthenticRoster(h[1])
  ensures h[1].action == Add && h[1].actor.addr.account != h[1].subject.self.addr.account
  ensures Reviewed(t,h[..1],h[1])
{
  var before,first,g,s,r,c := ApplicationExample();
  h := [first,c];
  var signer := SignChange([first],c);
  Extend(before,signer);
  t := before+[signer];
  assert t[..6] == before && t[6] == signer;
  assert HasRole(first,c.actor,Admin);
  var admin :| admin in first.roster.Keys && admin.self == c.actor && first.roster[admin] == Admin;
  assert AdminOf(first,c.actor);
  assert DeltaPolicy([first],c);
  assert Learn(t,Published(6)) == Signature(c.actor.keys.sign,signer);
  assert DeliveredChange(t,[first],c);
  DeliveredRoot(t,first,2);
  assert h[..1] == [first] && h[..0] == [];
  forall i: nat | i < |h| ensures DeliveredChange(t,h[..i],h[i]) {
    assert i == 0 || i == 1;
  }
  assert Reviewed(t,[first],c);
  assert ReviewDiscipline(t,h);
  AnchoredMembership(t,h,1);
}

lemma UnanchoredRoot() returns (t: Trace, reader: Peer, h: Chain, grant: SignedGrant, signer: End)
  ensures Run(t) && Active(t,reader) && DeliveredChain(t,h) && Checked(t,h)
  ensures |h| == 1 && ReviewDiscipline(t,h) && !AuthenticRoster(h[0]) && !KnownFirst(t,reader,h[0])
  ensures IssuerPolicy(h[0],grant,signer) && signer.self.keys.sign.Foreign?
  ensures grant.name == ExamplePeer(2).addr && grant.token.Local?
  ensures exists g: Grant, r: Recipe ::
    ProjectGrant(g) == grant && Learn(t,r) == Signature(grant.signer,Issue(g))
{
  reader := ExamplePeer(1);
  var a := Peer(ExamplePeer(2).addr,Keys(Foreign(2),Foreign(2)));
  signer := End(a,0);
  var root := Change(1,Create,a,signer,map[signer:=Admin],Mention,false,6,{},Never);
  h := [root];
  assert Run([]) by { reveal Run(); }
  Extend([],Install(reader));
  t := []+[Install(reader)];
  assert Run(t);
  assert Active(t,reader);
  assert HasRole(root,a,Admin);
  var publication := SignChange([],root);
  assert Learn(t,Sign(Own(2),publication)) == Signature(a.keys.sign,publication);
  assert DeliveredChange(t,[],root) && h[..0] == [];
  assert DeliveredChain(t,h);
  AuthenticateChain(t,h);
  assert !Genuine(signer.self) && signer in h[0].roster;
  if KnownFirst(t,reader,h[0]) { TrustOrigin(t,reader,a); }
  var g := Grant(1,a,Local(7),a.addr.account,Member,1,100);
  grant := ProjectGrant(g);
  assert Learn(t,Sign(Own(2),Issue(g))) == Signature(grant.signer,Issue(g));
}

lemma MentionPath(a: Change, b: Change, h: Chain, t: Trace, m: RoomPost, side: End, w: Wake)
  requires |h| > 0 && Last(h) == a && a.mode == Direct && |a.roster| == 2
  requires DeliveredChange(t,h,b) && b.action == Add
  requires SameEpoch(m,h+[b]) && side in (h+[b])[|m.view|-1].roster
  requires CanWake(m,side,w,h+[b])
  ensures b.mode == Mention && w.mentioned && side != m.writer
  ensures w.human || w.remaining > 0
{
  assert DeltaPolicy(h,b);
  assert |m.view| == |h|+1;
  assert (h+[b])[|m.view|-1] == b;
}

lemma DifferentModes()
  returns (w: Wake)
  ensures !w.mentioned && WakeAllowed(Coordinator,false,true,true,false,w)
  ensures WakeAllowed(Pipeline,false,false,false,false,w)
  ensures !WakeAllowed(Mention,false,false,false,false,w)
{
  w := Wake(false,false,false,true,1);
}

lemma NonAdminInvitation()
  returns (head: Change, g: Grant)
  ensures CanGrant(head,g) && !HasRole(head,g.issuer,Admin) && MemberOf(head,g.issuer)
  ensures head.openInvite && g.role == Member
  ensures !CanGrant(head,g.(role:=Admin))
{
  var owner := End(ExamplePeer(1),1);
  var member := End(ExamplePeer(2),2);
  head := Change(1,Promote,owner.self,owner,map[owner:=Admin,member:=Member],Mention,true,1,{},Never);
  g := Grant(1,member.self,Local(6),1,Member,1,199);
  assert MemberOf(head,g.issuer);
  if HasRole(head,g.issuer,Admin) {
    var e :| e in head.roster.Keys && e.self == member.self && head.roster[e] == Admin;
    assert e == owner || e == member;
  }
}

lemma TwoPartyClose()
  returns (before: Change, change: Change)
  ensures |before.roster| == 2 && !AdminOf(before,change.actor)
  ensures change.action == Close && DeltaPolicy([before],change)
  ensures MemberSign(before,change.actor.keys.sign) && change.closes.AtTime?
{
  var a := End(ExamplePeer(1),1);
  var b := End(ExamplePeer(2),2);
  before := Change(1,Promote,a.self,a,map[a:=Admin,b:=Member],Direct,false,3,{},Never);
  change := before.(actor:=b.self,action:=Close,closes:=AtTime(10.0));
  assert b in before.roster.Keys && MemberSign(before,b.self.keys.sign);
  if AdminOf(before,b.self) {
    var e :| e in before.roster.Keys && e.self.keys.sign == b.self.keys.sign && before.roster[e] == Admin;
    assert e == a || e == b;
  }
}

lemma LeaveMaintainsDeadline(t: Trace, h: Chain, c: Change, now: nat)
  requires |h| > 0 && DeliveredChange(t,h,c) && c.action == Leave
  ensures c.closes == Last(h).closes && CanPost(c.closes,now) == CanPost(Last(h).closes,now)
  ensures c.subject !in c.roster && c.subject in Last(h).roster
{}
