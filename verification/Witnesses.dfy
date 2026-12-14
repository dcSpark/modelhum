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

lemma PairingExample(kind: Kind) returns (t: Trace, a: Approval)
  ensures Run(t) && Finish(a) in t && |t| == 8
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
  assert ProofChecks(t,a);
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
  var c := Change(1,Create,x,w,roster,Mention,false,3,{});
  post := RoomPost([c],w,1,0);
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
