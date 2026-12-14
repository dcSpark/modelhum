// One account. Stable IDs are ranks in (created_at, rowid) order.
datatype Scope = Account | Device(name: nat)
datatype Name = Name(device: nat, agent: nat)
datatype Entry = Entry(address: Name, machine: nat, legacy: bool)
type Table = map<nat,Entry>
type Choices = map<Scope,nat>
datatype Answer = Absent | Found(id: nat)
datatype Query = Short(scope: Scope) | Exact(address: Name)

predicate Applies(e: Entry, scope: Scope) {
  scope.Account? || scope.name == e.address.device
}

ghost function Candidates(a: Table, q: Query): set<nat> {
  set i <- a | if q.Short? then Applies(a[i],q.scope) else a[i].address == q.address
}

lemma OldestExists(s: set<nat>) returns (x: nat)
  requires s != {}
  ensures x in s && forall y <- s :: x <= y
  decreases |s|
{
  var picked :| picked in s;
  var rest := s - {picked};
  if rest == {} {
    x := picked;
    assert s == {x};
    forall y | y in s ensures x <= y { assert x == y; }
  } else {
    var small := OldestExists(rest);
    x := if small < picked then small else picked;
    forall y | y in s ensures x <= y {
      if y != picked { assert y in rest && small <= y; }
    }
  }
}

lemma HasMinimum(s: set<nat>)
  requires s != {}
  ensures exists x <- s :: forall y <- s :: x <= y
{
  var x := OldestExists(s);
}

ghost function First(s: set<nat>): (out: nat)
  requires s != {}
  ensures out in s && forall y <- s :: out <= y
{
  HasMinimum(s);
  var x :| x in s && forall y <- s :: x <= y;
  x
}

ghost function Select(s: set<nat>, choice: Answer): Answer {
  if s == {} then Absent else
  if choice.Found? && choice.id in s then choice else Found(First(s))
}

ghost function Preferred(p: Choices, q: Query): Answer {
  if q.Short? && q.scope in p then Found(p[q.scope]) else Absent
}

ghost function Lookup(a: Table, p: Choices, q: Query): Answer {
  Select(Candidates(a,q),Preferred(p,q))
}

predicate Unique(a: Table) {
  forall i <- a, j <- a :: a[i].address == a[j].address ==> i == j
}

lemma Selection(s: set<nat>, preferred: Answer)
  ensures Select(s,preferred).Absent? <==> s == {}
  ensures Select(s,preferred).Found? ==> Select(s,preferred).id in s
  ensures preferred.Found? && preferred.id in s ==> Select(s,preferred) == preferred
  ensures s != {} && (preferred.Absent? || preferred.id !in s) ==>
    forall y <- s :: Select(s,preferred).id <= y
{}

lemma Resolution(a: Table, choices: Choices, q: Query)
  ensures Lookup(a,choices,q).Absent? <==> Candidates(a,q) == {}
  ensures Lookup(a,choices,q).Found? ==> Lookup(a,choices,q).id in a
  ensures Lookup(a,choices,q).Found? && q.Short? && q.scope.Device? ==>
    a[Lookup(a,choices,q).id].address.device == q.scope.name
  ensures Lookup(a,choices,q).Found? && q.Exact? ==>
    a[Lookup(a,choices,q).id].address == q.address
{
  Selection(Candidates(a,q),Preferred(choices,q));
}

lemma FullAddress(a: Table, p: Choices, i: nat)
  requires Unique(a) && i in a
  ensures Lookup(a,p,Exact(a[i].address)) == Found(i)
{
  var q := Exact(a[i].address);
  assert Candidates(a,q) == {i};
  Selection({i},Preferred(p,q));
}

lemma ChooseWithinScope(a: Table, p: Choices, scope: Scope, id: nat, q: Query)
  requires id in a && Applies(a[id],scope)
  ensures Lookup(a,p[scope:=id],Short(scope)) == Found(id)
  ensures q != Short(scope) ==> Lookup(a,p[scope:=id],q) == Lookup(a,p,q)
{
  assert id in Candidates(a,Short(scope));
}

lemma StableSelection(s: set<nat>, t: set<nat>, preferred: Answer)
  requires Select(s,preferred).Found? && Select(s,preferred).id in t
  requires preferred.Found? && preferred.id !in s ==> preferred.id !in t
  requires forall k <- t :: k !in s ==> Select(s,preferred).id < k
  ensures Select(s,preferred) == Select(t,preferred)
{
  Selection(s,preferred);
  Selection(t,preferred);
  if preferred.Absent? || preferred.id !in s {
    assert Select(t,preferred).Found?;
    var x := Select(s,preferred).id;
    var y := Select(t,preferred).id;
    assert y in t && y <= x;
    assert y in s;
    assert x <= y;
  }
}

lemma Addition(a: Table, p: Choices, q: Query, entry: Entry, k: nat)
  requires Unique(a) && (forall i <- a :: i < k && a[i].address != entry.address)
  requires forall scope <- p :: p[scope] != k
  ensures Unique(a[k:=entry])
  ensures Lookup(a,p,q).Found? ==> Lookup(a[k:=entry],p,q) == Lookup(a,p,q)
{
  var s := Candidates(a,q);
  var t := Candidates(a[k:=entry],q);
  assert k !in a;
  assert s <= t <= s + {k};
  if Lookup(a,p,q).Found? {
    var choice := Preferred(p,q);
    Selection(s,choice);
    assert Select(s,choice).id in a;
    StableSelection(s,t,choice);
  }
}

lemma Removal(a: Table, p: Choices, q: Query, removed: set<nat>)
  ensures Candidates(a-removed,q) == Candidates(a,q)-removed
  ensures Lookup(a,p,q).Found? && Lookup(a,p,q).id !in removed ==>
    Lookup(a-removed,p,q) == Lookup(a,p,q)
  ensures Lookup(a,p,q).Found? && Lookup(a,p,q).id in removed && Candidates(a-removed,q) != {} ==>
    Lookup(a-removed,p,q).Found? && Lookup(a-removed,p,q).id in Candidates(a-removed,q) &&
    (forall k <- Candidates(a-removed,q) :: Lookup(a-removed,p,q).id <= k)
{
  var s := Candidates(a,q);
  var t := Candidates(a-removed,q);
  var choice := Preferred(p,q);
  assert t == s-removed;
  Selection(s,choice);
  Selection(t,choice);
  if Select(s,choice).Found? && Select(s,choice).id !in removed {
    StableSelection(s,t,choice);
  }
}
