ghost function ExamplePeer(n: nat): Peer {
  Peer(At(1,n,1),Keys(Local(n),Local(n)))
}

lemma FirstContact() returns (t: Trace)
  ensures Run(t) && |t| == 3 && t[2].Send?
  ensures Learn(t,Decrypt(Project(Observe(2),false),Own(2))) == Content(2)
{
  var a := ExamplePeer(1);
  var b := Peer(At(1,2,1),Keys(Foreign(2),Foreign(2)));
  var m := Letter(1,1,a,b,0,0,Text,0);
  assert Run([]) by { reveal Run(); }
  Extend([],Install(a));
  var s: Trace := [] + [Install(a)];
  Extend(s,FirstUse(a,b));
  s := s + [FirstUse(a,b)];
  assert forall i: nat, p: Peer :: i < |s| ==> !PairEvidence(s[i],a,p) by {
    forall i: nat, p: Peer | i < |s| ensures !PairEvidence(s[i],a,p) {
      assert i == 0 || i == 1;
    }
  }
  Extend(s,Send(m));
  t := s + [Send(m)];
  UnverifiedRecipientCanRead(t,2,2);
}

ghost function ExampleTrace(kind: Kind, a: Approval): Trace {
  var x := ExamplePeer(1);
  var y := ExamplePeer(2);
  var l := Line(42,x,kind);
  [Install(x),Install(y),Invite(l),Ask(l,Request(42,y),x.keys,3),Consent(a),PinBeforeSend(a),Publish(a),Finish(a)]
}

lemma PairingExample(kind: Kind) returns (t: Trace, a: Approval)
  ensures Run(t) && Finish(a) in t && |t| == 8 && t == ExampleTrace(kind,a)
  ensures a.id == 3 && a.own == {ExamplePeer(1)} && a.req == Request(42,ExamplePeer(2))
  ensures t[3].Ask? && t[3].line.kind == kind
  ensures a.signer == ExamplePeer(1) && a.req.newcomer == ExamplePeer(2)
{
  var x := ExamplePeer(1);
  var y := ExamplePeer(2);
  var l := Line(42,x,kind);
  var q := Request(42,y);
  a := Approval(3,q,x,{x});
  t := [];
  assert Run(t) by { reveal Run(); }
  Extend(t,Install(x));
  t := t + [Install(x)];
  Extend(t,Install(y));
  t := t + [Install(y)];
  assert forall i: nat :: i < |t| ==> !t[i].Invite? by {
    forall i: nat | i < |t| ensures !t[i].Invite? { assert i == 0 || i == 1; }
  }
  Extend(t,Invite(l));
  t := t + [Invite(l)];
  Extend(t,Ask(l,q,x.keys,3));
  t := t + [Ask(l,q,x.keys,3)];
  Extend(t,Consent(a));
  t := t + [Consent(a)];
  assert Ask(l,q,x.keys,3) in t;
  assert Issued(t,q);
  assert HeldLine(t,a,l);
  assert !Used(t,42);
  assert CanPin(t,a);
  Extend(t,PinBeforeSend(a));
  t := t + [PinBeforeSend(a)];
  Extend(t,Publish(a));
  t := t + [Publish(a)];
  assert Ask(l,q,x.keys,3) in t;
  assert Pending(t,a);
  Extend(t,Finish(a));
  t := t + [Finish(a)];
}

lemma RoomExample() returns (t: Trace, post: RoomPost)
  ensures Run(t) && Broadcast(post) in t && |post.view| == 1
  ensures |Last(post.view).roster| == 2
{
  var x := ExamplePeer(1);
  var y := ExamplePeer(2);
  var w := End(x,1);
  var v := End(y,2);
  var roster := map[w := Admin,v := Member];
  assert |roster| == 2;
  var c := Change(1,Create,x,w,roster,Mention,false,3,{},Never);
  post := RoomPost([c],w,1,0,0);
  t := [];
  assert Run(t) by { reveal Run(); }
  Extend(t,Install(x));
  t := t + [Install(x)];
  Extend(t,Install(y));
  t := t + [Install(y)];
  Extend(t,SignChange([],c));
  t := t + [SignChange([],c)];
  assert HasRole(c,x,Admin);
  assert [c][..0] == [];
  assert ValidChange(t,[],c);
  assert Checked(t,[c]);
  assert ExtendsViews(t,x,[c]) by {
    forall i: nat | i < |t| ensures !t[i].Adopt? {
      assert i == 0 || i == 1 || i == 2;
    }
  }
  Extend(t,Adopt(x,[c]));
  t := t + [Adopt(x,[c])];
  assert ValidChange(t,[],c);
  assert ExtendsViews(t,x,[c]) by {
    forall i: nat | i < |t| && t[i].Adopt? ensures t[i].history == [c] {
      assert i == 0 || i == 1 || i == 2 || i == 3;
    }
  }
  Extend(t,Broadcast(post));
  t := t + [Broadcast(post)];
}

lemma PairToLaunch(kind: Kind, r: Recipe) returns (t: Trace)
  ensures Run(t) && |t| == 10
  ensures t[7].Finish? && t[8].Send? && t[9].Launch? && t[8].letter == t[9].letter
  ensures t[8].letter.dest == ExamplePeer(1)
  ensures t[8].letter == Letter(7,1,ExamplePeer(2),ExamplePeer(1),0,100,Start(1,2,false,3),8)
  ensures t[9].limits == Limits(true,false,0,0,101)
  ensures t[8].letter.from == t[7].approval.req.newcomer && t[8].letter.dest in t[7].approval.own
  ensures Learn(t,r) != Content(8)
  ensures t[..8] == ExampleTrace(kind,t[7].approval)
  ensures t[7].approval.id == 3 && t[7].approval.own == {ExamplePeer(1)}
  ensures t[7].approval.signer == ExamplePeer(1) && t[7].approval.req == Request(42,ExamplePeer(2))
{
  var s,a := PairingExample(kind);
  var x := ExamplePeer(1);
  var y := ExamplePeer(2);
  var m := Letter(7,1,y,x,0,100,Start(1,2,false,3),8);
  var limits := Limits(true,false,0,0,101);
  assert s[7] == Finish(a);
  assert PairEvidence(s[7],y,x);
  assert Recorded(s,y,x);
  forall i: nat, prior: Peer | i < |s| && PairEvidence(s[i],y,prior)
    ensures prior == x
  {
    assert i == 0 || i == 1 || i == 2 || i == 3 || i == 4 || i == 5 || i == 6 || i == 7;
  }
  assert Statement(s,x);
  assert !Blocked(s,y,x);
  assert CanLearn(s,y,x);
  Extend(s,Send(m));
  var u := s + [Send(m)];
  assert PairEvidence(u[5],x,y);
  assert Recorded(u,x,y);
  forall i: nat | i < |u|
    ensures !u[i].Launch?
  {
    assert i == 0 || i == 1 || i == 2 || i == 3 || i == 4 || i == 5 || i == 6 || i == 7 || i == 8;
  }
  assert CanLaunch(u,m,limits);
  Extend(u,Launch(m,limits));
  t := u + [Launch(m,limits)];
  assert t[..8] == s;
  PairedMessage(t,8,a,r);
}

lemma HiddenRetirement(r: Recipe) returns (t: Trace)
  ensures Run(t) && |t| == 5 && t[3].Retire? && t[4].Send?
  ensures t[4].letter.dest == t[3].p && !Live(t,t[3].p)
  ensures Learn(t,r) != Content(4)
{
  var p := ExamplePeer(1);
  var q := ExamplePeer(2);
  var m := Letter(1,2,p,q,0,3,Text,4);
  t := [];
  assert Run(t) by { reveal Run(); }
  Extend(t,Install(p));
  t := t + [Install(p)];
  Extend(t,Install(q));
  t := t + [Install(q)];
  Extend(t,Compare(p,q));
  t := t + [Compare(p,q)];
  Extend(t,Retire(q));
  t := t + [Retire(q)];
  forall i: nat, prior: Peer | i < |t| && PairEvidence(t[i],p,prior)
    ensures prior == q
  {
    assert i == 0 || i == 1 || i == 2 || i == 3;
  }
  assert PairEvidence(t[2],p,q);
  assert Recorded(t,p,q);
  assert !Blocked(t,p,q);
  assert Statement(t,q);
  Extend(t,Send(m));
  t := t + [Send(m)];
  assert Retire(q) in t;
  assert ProtectedSend(t[..4],t[4]);
  ModelhumSecurity(t,4,r,0);
}

lemma PacketExample(kind: Kind) returns (t: Trace, packets: seq<Recipe>)
  ensures PacketRun(t,packets) && |t| == 10 && t[7].Finish? && t[9].Launch?
  ensures t[5] == PinBeforeSend(t[7].approval) && t[3].Ask? && t[8].Send?
  ensures t[..8] == ExampleTrace(kind,t[7].approval)
  ensures t[7].approval.id == 3 && t[7].approval.own == {ExamplePeer(1)}
  ensures t[7].approval.signer == ExamplePeer(1) && t[7].approval.req == Request(42,ExamplePeer(2))
  ensures t[8].letter == Letter(7,1,ExamplePeer(2),ExamplePeer(1),0,100,Start(1,2,false,3),8)
  ensures t[8].letter == t[9].letter && t[9].limits == Limits(true,false,0,0,101)
  ensures Learn(t[..5],packets[5]) == Presented(t[3].line,3) && HeldLine(t[..5],t[7].approval,t[3].line)
  ensures packets[8] == Published(0)
  ensures t[8].Send? && t[8].letter.from == t[7].approval.req.newcomer && t[8].letter.dest in t[7].approval.own
  ensures t[3].Ask? && t[3].line.kind == kind
{
  t := PairToLaunch(kind,Guess(0));
  var g := Guess(0);
  packets := [g,g,g,g,g,Project(Observe(3),false),g,Published(6),Published(0),Published(8)];
  var a := t[7].approval;
  var l := Line(42,ExamplePeer(1),kind);
  assert t[3] == Ask(l,a.req,l.maker.keys,3);
  assert t[5] == PinBeforeSend(a);
  assert t[6] == Publish(a);
  assert t[..5][3] == t[3];
  assert Learn(t[..5],packets[5]) == Presented(l,3);
  assert t[..5] == t[..8][..5];
  assert t[..5][2] == Invite(l);
  assert HeldLine(t[..5],a,l);
  assert Decodes(t[..5],3,a.req);
  forall i: nat | i < |t|
    ensures PacketStep(t[..i],t[i],packets[i])
  {
    AtStep(t,i);
    if i == 5 {
      assert PacketStep(t[..5],t[5],packets[5]);
    } else if i == 7 {
      assert t[..i][6] == Publish(a);
      assert Learn(t[..i],packets[i]) == Signature(a.signer.keys.sign,Publish(a));
    } else if i == 8 {
      assert t[..i][0] == Install(t[i].letter.dest);
      assert SignedAddress(Learn(t[..i],packets[i]),t[i].letter.dest);
    } else if i == 9 {
      assert t[..i][8] == Send(t[i].letter);
      assert Learn(t[..i],packets[i]) == Signature(t[i].letter.from.keys.sign,Send(t[i].letter));
    } else {
      assert i == 0 || i == 1 || i == 2 || i == 3 || i == 4 || i == 6;
      assert !t[i].PinBeforeSend? && !t[i].Finish? && !t[i].Display? &&
             !t[i].Launch? && !t[i].ReadRoom? && !t[i].Notify?;
    }
  }
}
