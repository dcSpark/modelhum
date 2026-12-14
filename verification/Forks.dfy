ghost predicate Redeems(t: Trace, h: Chain, x: Change, g: Grant) {
  |h| > 0 && DeliveredChange(t,h,x) && x.action == Add &&
  !AdminOf(Last(h),x.actor) && DeliveredGrant(t,h,x,g)
}

lemma UsageGrows(h: Chain, k: Key, i: nat, n: nat)
  requires i <= n <= |h|
  ensures Uses(h[..i],k) <= Uses(h[..n],k)
  decreases n-i
{
  if i < n {
    UsageGrows(h,k,i,n-1);
    assert h[..n][..n-1] == h[..n-1];
  }
}

lemma SingleLineage(t: Trace, h: Chain, g: Grant, i: nat, j: nat)
  requires i < j < |h|
  requires Redeems(t,h[..i],h[i],g) && Redeems(t,h[..j],h[j],g)
  ensures 2 <= g.limit
{
  assert Last(h[..i+1]) == h[i];
  assert g.token in h[i].via;
  assert g.token in Last(h[..i+1]).via;
  assert h[..i+1][..i] == h[..i];
  assert Uses(h[..i+1],g.token) == 1 + Uses(h[..i],g.token);
  UsageGrows(h,g.token,i+1,j);
}

ghost function Addition(h: Change, e: End, g: Grant): Change {
  h.(actor := e.self, action := Add, subject := e,
    roster := h.roster[e:=g.role], via := {g.token})
}

ghost function RootRoom(): Change {
  var a := ExamplePeer(1);
  var o := End(a,0);
  Change(10,Create,a,o,map[o:=Admin],Mention,false,4,{},Never)
}

ghost function SingleGrant(): Grant { Grant(10,ExamplePeer(1),Local(8),1,Member,1,10) }

lemma ShowBranch(t: Trace, key: nat, pos: nat)
  requires key == 2 || key == 3
  requires 4 < pos && pos+1 < |t|
  requires t[3] == SignChange([],RootRoom()) && t[4] == Issue(SingleGrant())
  requires t[pos] == SignChange([RootRoom()],Addition(RootRoom(),End(ExamplePeer(key),0),SingleGrant()))
  requires t[pos+1] == UseSeed([RootRoom()],t[pos].change,SingleGrant().token)
  ensures DeliveredChain(t,[RootRoom(),t[pos].change])
  ensures Redeems(t,[RootRoom()],t[pos].change,SingleGrant())
{
  var root := RootRoom();
  var g := SingleGrant();
  var c := t[pos].change;
  assert HasRole(root,root.actor,Admin);
  DeliveredRoot(t,root,3);
  assert Uses([root],g.token) == 0;
  assert GrantPolicy([root],c,g);
  assert Learn(t,Published(4)) == Signature(g.issuer.keys.sign,Issue(g));
  assert Learn(t,Published(pos)) == Signature(c.actor.keys.sign,SignChange([root],c));
  assert Learn(t,Published(pos+1)) == Signature(g.token,UseSeed([root],c,g.token));
  assert DeliveredGrant(t,[root],c,g);
  assert !AdminOf(root,c.actor);
  assert DeltaPolicy([root],c);
  assert g.token in c.via;
  assert DeliveredChange(t,[root],c);
  var v := [root,c];
  assert v[..0] == [] && v[..1] == [root];
  forall i: nat | i < |v| ensures DeliveredChange(t,v[..i],v[i]) {
    assert i == 0 || i == 1;
  }
}

ghost function GrantStart(): Trace {
  var x := End(ExamplePeer(2),0);
  var y := End(ExamplePeer(3),0);
  var g := SingleGrant();
  [Install(ExamplePeer(1)),Install(x.self),Install(y.self),SignChange([],RootRoom()),
   Issue(g),GiveSeed(g.token,10,x),GiveSeed(g.token,10,y)]
}

lemma SplitInvitation()
  ensures Run(GrantStart())
{
  var a := ExamplePeer(1);
  var x := End(ExamplePeer(2),0);
  var y := End(ExamplePeer(3),0);
  var g := SingleGrant();
  var t: Trace := [];
  assert Run(t) by { reveal Run(); }
  Extend(t,Install(a));
  t := t+[Install(a)];
  Extend(t,Install(x.self));
  t := t+[Install(x.self)];
  assert Fresh(t,y.self) by {
    forall i:nat | i < |t| && t[i].Install? ensures t[i].p.keys != y.self.keys {
      assert i == 0 || i == 1;
    }
  }
  Extend(t,Install(y.self));
  t := t+[Install(y.self)];
  Extend(t,SignChange([],RootRoom()));
  t := t+[SignChange([],RootRoom())];
  assert forall i:nat :: i < |t| ==> !t[i].Issue? by {
    forall i:nat | i < |t| ensures !t[i].Issue? { assert i <= 3; }
  }
  Extend(t,Issue(g));
  t := t+[Issue(g)];
  assert Issue(g) in t;
  Extend(t,GiveSeed(g.token,10,x));
  t := t+[GiveSeed(g.token,10,x)];
  Extend(t,GiveSeed(g.token,10,y));
  assert t+[GiveSeed(g.token,10,y)] == GrantStart();
}

ghost function RedeemAt(key: nat): Trace {
  var g := SingleGrant();
  var c := Addition(RootRoom(),End(ExamplePeer(key),0),g);
  [SignChange([RootRoom()],c),UseSeed([RootRoom()],c,g.token)]
}

lemma AppendRedeem(t: Trace, key: nat)
  requires Run(t) && GrantStart() <= t && (key == 2 || key == 3) && Active(t,ExamplePeer(key))
  ensures Run(t+RedeemAt(key))
{
  var x := End(ExamplePeer(key),0);
  var g := SingleGrant();
  var c := Addition(RootRoom(),x,g);
  var sign := SignChange([RootRoom()],c);
  Extend(t,sign);
  assert GiveSeed(g.token,10,x) == t[if key == 2 then 5 else 6];
  assert sign in t+[sign];
  Extend(t+[sign],UseSeed([RootRoom()],c,g.token));
  assert t+[sign]+[UseSeed([RootRoom()],c,g.token)] == t+RedeemAt(key);
}

ghost predicate AlsoRedeemed(t: Trace) {
  var c := Addition(RootRoom(),End(ExamplePeer(3),0),SingleGrant());
  UseSeed([RootRoom()],c,SingleGrant().token) in t
}

lemma ForkedUse(observer: (Trace, nat) -> bool, tape: nat) returns (one: Trace, two: Trace)
  ensures Run(one) && Run(two) && |one| <= |two| && one == two[..|one|]
  ensures DeliveredChain(one,[RootRoom(),Addition(RootRoom(),End(ExamplePeer(2),0),SingleGrant())])
  ensures DeliveredChain(two,[RootRoom(),Addition(RootRoom(),End(ExamplePeer(2),0),SingleGrant())])
  ensures DeliveredChain(two,[RootRoom(),Addition(RootRoom(),End(ExamplePeer(3),0),SingleGrant())])
  ensures !AlsoRedeemed(one) && AlsoRedeemed(two) && SingleGrant().limit == 1
  ensures observer(one,tape) != AlsoRedeemed(one) || observer(two[..|one|],tape) != AlsoRedeemed(two)
{
  SplitInvitation();
  var a := GrantStart();
  assert Active(a,ExamplePeer(2));
  AppendRedeem(a,2);
  one := a+RedeemAt(2);
  assert Active(one,ExamplePeer(3));
  AppendRedeem(one,3);
  two := one+RedeemAt(3);
  ShowBranch(one,2,7);
  ShowBranch(two,2,7);
  ShowBranch(two,3,9);
  if AlsoRedeemed(one) {
    var other := Addition(RootRoom(),End(ExamplePeer(3),0),SingleGrant());
    var i:nat :| i < |one| && one[i] == UseSeed([RootRoom()],other,SingleGrant().token);
    assert i <= 8;
    assert i == 8;
    assert false;
  }
}
