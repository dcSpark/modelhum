function A(): PublicKey { Key(1,101) }
function B(): PublicKey { Key(2,102) }
function C(): PublicKey { Key(3,103) }
function R(): PublicKey { Key(4,104) }

ghost function Keys(): map<PublicKey,Principal> { map[A() := Alice,B() := Bob,C() := Bob,R() := Service] }
ghost function Statement(): Certificate { AtAddress(B(),20,10) }
ghost function Sent(): Certificate { Message(A(),7,8,B()) }
ghost function Root(): Certificate { Roster(A(),8,0,{A(),B()}) }
ghost function Known(): set<Certificate> { {Statement(),AtAddress(C(),21,10),Sent(),Root()} }
ghost function Setup(): View {
  [Compared(A(),Alice),Compared(B(),Bob),Checked(Statement()),Checked(AtAddress(C(),21,10))]
}

ghost function Normal(events: seq<Hidden>, log: View): World {
  World(Keys(),Known(),events,Setup()+log)
}

ghost predicate ActionPossible(h: Hidden) {
  (h.Opened? ==> h.to == B() && h.id == 7) &&
  (h.Deliver? ==> h.id == 7) &&
  (h.Bind? || h.SetDefault? || h.Retire? || h.Admit? ==> h.key in Keys())
}

lemma Realize(events: seq<Hidden>, log: View)
  requires forall x <- events :: ActionPossible(x)
  requires forall j: nat :: j < |events| && events[j].Opened? ==> Deliver(events[j].to,events[j].id) in events[..j]
  requires forall x <- log :: !x.Compared? && (x.Checked? ==> x.document in Known())
  ensures Possible(Normal(events,log))
{
  assert forall c <- Known() :: c.key in Keys();
  assert Sent() in Known();
  forall x | x in events
    ensures x.Opened? ==> (
      x.to in Keys() && (exists c <- Known() :: c.Message? && c.id == x.id && c.destination == x.to))
    ensures x.Deliver? ==> (exists c <- Known() :: c.Message? && c.id == x.id)
    ensures x.Bind? || x.SetDefault? || x.Retire? || x.Admit? ==> x.key in Keys()
  {
    assert ActionPossible(x);
  }
  forall x | x in Setup()+log
    ensures x.Checked? ==> x.document in Known()
    ensures x.Compared? ==> x.key in Keys() && Keys()[x.key] == x.owner
  {
    assert x in Setup() || x in log;
  }
}

lemma FirstUsePair() returns (a: World, b: World)
  ensures Possible(a) && Possible(b) && a.seen == b.seen
  ensures Checked(Statement()) in a.seen && Checked(Statement()) in b.seen
  ensures B() in a.owners && B() in b.owners
  ensures a.owners[B()] == Bob && b.owners[B()] == Service
  ensures !Possible(b.(seen := b.seen + [Compared(B(),Bob)]))
{
  var log := [Local(Resolve,20),Report(Resolve,[20]),Checked(Statement())];
  a := World(Keys(),{Statement()},[Bind(20,2,B())],log);
  b := a.(owners := a.owners[B() := Service]);
  assert Compared(B(),Bob) in b.seen + [Compared(B(),Bob)];
}

lemma FreshStatementPair() returns (a: World, b: World)
  ensures Possible(a) && Possible(b) && a.seen == b.seen
  ensures a.issued == Known()
  ensures Statement() in a.issued && Statement() in b.issued
  ensures AtAddress(B(),22,11) !in a.issued && AtAddress(B(),22,11) in b.issued
  ensures Compared(B(),Bob) in a.seen
{
  var log := [Local(Resolve,20),Checked(Statement()),Clock(12)];
  Realize([Bind(20,2,B())],log);
  a := Normal([Bind(20,2,B())],log);
  b := a.(issued := a.issued + {AtAddress(B(),22,11)},hidden := [Bind(22,2,B())]);
  assert forall c <- b.issued :: c.key in b.owners;
}

lemma WithheldRemovalPair() returns (a: World, b: World)
  ensures Possible(a) && Possible(b) && a.seen == b.seen
  ensures a.issued == Known()
  ensures Root() in a.issued && Root() in b.issued
  ensures Roster(A(),8,1,{A()}) !in a.issued && Roster(A(),8,1,{A()}) in b.issued
  ensures Checked(Root()) in a.seen && Checked(Root()) in b.seen
{
  // The reader is a member on another machine. Both reads start at epoch 1.
  var log := [Local(Room,8),Checked(Root()),Report(Room,[1])];
  Realize([],log);
  a := Normal([],log);
  b := a.(issued := a.issued + {Roster(A(),8,1,{A()})},hidden := [HideRoom(8,B())]);
  assert forall c <- b.issued :: c.key in b.owners;
}

lemma DeliveryPair(delivered: bool) returns (a: World, b: World)
  ensures Possible(a) && Possible(b) && a.seen == b.seen && Sent() in a.issued && Sent() in b.issued
  ensures Deliver(B(),7) in a.hidden && Opened(B(),7) in a.hidden
  ensures (Deliver(B(),7) in b.hidden) == delivered && Opened(B(),7) !in b.hidden
  ensures Report(Read,[7,1]) in a.seen && Report(Read,[7,1]) in b.seen
{
  var log := [Local(Post,7),Checked(Sent()),Local(Status,7),Report(Read,[7,1])];
  var received := [Store(7),Deliver(B(),7),Opened(B(),7)];
  var lost := if delivered then [Store(7),Deliver(B(),7)] else [Store(7)];
  forall i: nat | i < |received| && received[i].Opened?
    ensures Deliver(received[i].to,received[i].id) in received[..i]
  {
    assert i == 0 || i == 1 || i == 2;
    assert received[..i][1] == Deliver(B(),7);
  }
  Realize(received,log);
  Realize(lost,log);
  a := Normal(received,log);
  b := Normal(lost,log);
}

lemma AfterRemovalPair() returns (a: World, b: World)
  ensures Possible(a) && Possible(b) && a.seen == b.seen
  ensures Sent() in a.issued && Sent() in b.issued
  ensures a.hidden == [Store(7),Retire(B())]
  ensures b.hidden == a.hidden + [Deliver(B(),7),Opened(B(),7)]
{
  var log := [Checked(Sent()),Local(Remove,20),Report(Remove,[20,1]),Report(Status,[7,0])];
  var clean := [Store(7),Retire(B())];
  var leaked := clean + [Deliver(B(),7),Opened(B(),7)];
  Realize(clean,log);
  forall i: nat | i < |leaked| && leaked[i].Opened?
    ensures Deliver(leaked[i].to,leaked[i].id) in leaked[..i]
  {
    assert i == 0 || i == 1 || i == 2 || i == 3;
    assert leaked[..i][2] == Deliver(B(),7);
  }
  Realize(leaked,log);
  a := Normal(clean,log);
  b := Normal(leaked,log);
}

lemma RemoteNamePair() returns (a: World, b: World)
  ensures Possible(a) && Possible(b) && a.seen == b.seen
  ensures a.issued == b.issued && a.owners == b.owners
  ensures Bind(25,2,B()) in a.hidden && Bind(25,2,B()) in b.hidden
  ensures Authorize(Bob,25) in a.hidden && Authorize(Bob,25) !in b.hidden
{
  var view := [Local(Status,20),Report(Status,[2,25]),Clock(15)];
  var approved := [Bind(20,2,B()),Authorize(Bob,25),Bind(25,2,B())];
  var unrequested := [Bind(20,2,B()),Bind(25,2,B())];
  Realize(approved,view);
  Realize(unrequested,view);
  a := Normal(approved,view);
  b := Normal(unrequested,view);
}
