// The line gives a room, an address and a secret whose public verification
// key is also present at the relay. It does not contain an issuer key.
ghost function MadeBySender(w: World): bool {
  B() in w.owners && w.owners[B()] == Bob
}

lemma GroupRootPair(room: nat, name: nat, token: nat) returns (a: World, b: World)
  ensures Opposite(a,b,MadeBySender) && MadeBySender(a)
  ensures Checked(InviteGrant(B(),room,name,token)) in a.seen &&
          Checked(Roster(B(),room,0,{B()})) in a.seen
  ensures Possible(a.(seen:=a.seen+[Compared(B(),Bob)]))
  ensures !Possible(b.(seen:=b.seen+[Compared(B(),Bob)]))
{
  var grant := InviteGrant(B(),room,name,token);
  var root := Roster(B(),room,0,{B()});
  var view := [Local(Invite,room),Local(Resolve,name),Local(Invite,token),Checked(root),Checked(grant)];
  a := World(Keys(),{grant,root},[],view);
  b := a.(owners:=a.owners[B():=Service]);
  assert Possible(a) && Possible(b);
  assert Compared(B(),Bob) in b.seen+[Compared(B(),Bob)];
}

lemma GroupIssuerLimit(room: nat, name: nat, token: nat, observer: Observer, tapes: seq<nat>)
  returns (a: World,b: World)
  ensures Possible(a) && Possible(b) && a.seen == b.seen
  ensures MadeBySender(a) && !MadeBySender(b)
  ensures Checked(InviteGrant(B(),room,name,token)) in a.seen
  ensures Errors(observer,MadeBySender,a,tapes) + Errors(observer,MadeBySender,b,tapes) == |tapes|
  ensures 2*Errors(observer,MadeBySender,a,tapes) >= |tapes| ||
          2*Errors(observer,MadeBySender,b,tapes) >= |tapes|
{
  a,b := GroupRootPair(room,name,token);
  RandomizedLowerBound(a,b,MadeBySender,observer,tapes);
}
