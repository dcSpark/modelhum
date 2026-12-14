// A-9 and A-10. The slots are stable across renames and interrupted moves.
ghost function Legacy(names: map<nat,nat>): Table {
  map i <- names :: Entry(Name(names[i],names[i]),0,true)
}

predicate Separated(a: Table) {
  Unique(a) && (forall i <- a, j <- a :: i != j && a[i].address.device == a[j].address.device ==>
    !a[i].legacy && !a[j].legacy &&
    (a[i].machine == 0 || a[j].machine == 0 || a[i].machine == a[j].machine))
}

lemma LegacyName(names: map<nat,nat>, i: nat, p: Choices)
  requires forall j <- names, k <- names :: names[j] == names[k] ==> j == k
  requires i in names
  ensures Separated(Legacy(names))
  ensures Lookup(Legacy(names),p,Short(Device(names[i]))) == Found(i)
  ensures Lookup(Legacy(names),p,Exact(Name(names[i],names[i]))) == Found(i)
{
  var a := Legacy(names);
  assert a.Keys == names.Keys;
  assert Separated(a);
  FullAddress(a,p,i);
  var q := Short(Device(names[i]));
  assert Candidates(a,q) == {i};
  Selection({i},Preferred(p,q));
}

ghost function Move(a: Table, ids: set<nat>, dest: nat, m: nat): Table {
  map i <- a :: if i in ids then Entry(Name(dest,a[i].address.agent),m,false) else a[i]
}

predicate Free(a: Table, ids: set<nat>, target: nat, m: nat) {
  m != 0 && ids <= a.Keys &&
  (forall i <- ids, j <- ids :: a[i].address.agent == a[j].address.agent ==> i == j) &&
  (forall i <- a :: a[i].address.device == target && i !in ids ==>
    !a[i].legacy && a[i].machine == m && (forall j <- ids :: a[i].address.agent != a[j].address.agent))
}

lemma Migration(a: Table, ids: set<nat>, target: nat, m: nat, p: Choices, prior: nat)
  requires Separated(a) && Free(a,ids,target,m)
  ensures var moved := Move(a,ids,target,m);
    Separated(moved) && a.Keys == moved.Keys &&
    Lookup(moved,p,Short(Account)) == Lookup(a,p,Short(Account)) &&
    (forall i <- ids :: i in moved && moved[i] == Entry(Name(target,a[i].address.agent),m,false) &&
       Lookup(moved,p,Exact(moved[i].address)) == Found(i)) &&
    ((prior != target && Candidates(a,Short(Device(prior))) <= ids) ==>
      Lookup(moved,p,Short(Device(prior))) == Absent)
{
  var b := Move(a,ids,target,m);
  assert a.Keys == b.Keys;
  forall i,j | i in b && j in b && i != j && b[i].address.device == b[j].address.device
    ensures b[i].address.agent != b[j].address.agent && !b[i].legacy && !b[j].legacy
    ensures b[i].machine == 0 || b[j].machine == 0 || b[i].machine == b[j].machine
  {
    if i in ids {
      if j !in ids {
        assert a[j].address.device == target;
        assert a[j].address.agent != a[i].address.agent;
      }
    } else if j in ids {
      assert a[i].address.device == target;
      assert a[i].address.agent != a[j].address.agent;
    } else { assert a[i].address != a[j].address; }
  }
  assert Separated(b);
  forall i | i in ids ensures Lookup(b,p,Exact(b[i].address)) == Found(i) {
    FullAddress(b,p,i);
  }
  assert Candidates(a,Short(Account)) == Candidates(b,Short(Account));
  if prior != target && Candidates(a,Short(Device(prior))) <= ids {
    assert Candidates(b,Short(Device(prior))) == {};
  }
}

lemma InterruptedMove(a: Table, already: set<nat>, all: set<nat>, target: nat, machine: nat)
  requires already <= all
  ensures Move(Move(a,already,target,machine),all,target,machine) == Move(a,all,target,machine)
  ensures Move(Move(a,already,target,machine),all-already,target,machine) == Move(a,all,target,machine)
{
  var partial := Move(a,already,target,machine);
  var again := Move(partial,all,target,machine);
  var rest := Move(partial,all-already,target,machine);
  var total := Move(a,all,target,machine);
  assert again.Keys == rest.Keys == total.Keys == a.Keys;
  forall i | i in a ensures again[i] == rest[i] == total[i] {}
}

datatype Destination = AllAgents | Outstanding | Fixed(id: nat)

ghost function DeliverOld(state: Destination, a: Table, p: Choices): Destination {
  var r := Lookup(a,p,Short(Account));
  if state.Outstanding? && r.Found? then Fixed(r.id) else state
}

lemma HistoricalMail(a: Table, p: Choices, future: Table, changed: Choices, chosen: nat)
  ensures DeliverOld(AllAgents,a,p) == AllAgents
  ensures DeliverOld(Fixed(chosen),future,changed) == Fixed(chosen)
  ensures a == map[] ==> DeliverOld(Outstanding,a,p) == Outstanding
  ensures a != map[] ==> (var dest := DeliverOld(Outstanding,a,p);
    dest.Fixed? && Found(dest.id) == Lookup(a,p,Short(Account)) &&
    DeliverOld(dest,future,changed) == dest)
{
  assert Candidates(a,Short(Account)) == a.Keys;
  Resolution(a,p,Short(Account));
}

lemma SentOnce(a: Table, p: Choices, q: Query, later: Table, pref: Choices, recipient: nat)
  requires Lookup(a,p,q) == Found(recipient)
  ensures recipient in a && DeliverOld(Fixed(recipient),later,pref) == Fixed(recipient)
{
  Resolution(a,p,q);
}

datatype Request = Read | Post | Version | FetchUpdate | Person
datatype Effect = RequireUpdate | ReadState | ChangeState | GiveRelease | PersonFlow

function Serve(verb: Request, program: nat, supported: nat): Effect {
  if verb.FetchUpdate? || verb.Version? then GiveRelease
  else if verb.Person? then PersonFlow
  else if program < supported then RequireUpdate
  else if verb.Post? then ChangeState else ReadState
}

lemma VersionBarrier(verb: Request, version: nat, minimum: nat)
  requires version < minimum
  ensures Serve(verb,version,minimum) != ChangeState && Serve(verb,version,minimum) != ReadState
  ensures Serve(FetchUpdate,version,minimum) == GiveRelease
  ensures verb.Read? || verb.Post? ==> Serve(verb,version,minimum) == RequireUpdate
{}
