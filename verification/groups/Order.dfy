// A key is the sequence of UTF-16 code units used by the client comparator.
// Address input has already been lowercased and contains no '#'.
type Name = seq<nat>
function Label(address: Name, seat: Name): Name {
  address + [35] + seat
}

lemma SeatUnique(a: Name, b: Name, s: Name, t: Name)
  requires 35 !in a && 35 !in b && Label(a,s) == Label(b,t)
  ensures a == b && s == t
{
  if |a| < |b| {
    assert Label(a,s)[|a|] == 35 && Label(b,t)[|a|] == b[|a|];
    assert b[|a|] in b;
  } else if |b| < |a| {
    assert Label(b,t)[|b|] == 35 && Label(a,s)[|b|] == a[|b|];
    assert a[|b|] in a;
  }
  assert Label(a,s)[..|a|] == a && Label(b,t)[..|b|] == b;
  assert Label(a,s)[|a|+1..] == s && Label(b,t)[|b|+1..] == t;
}

predicate Before(a: Name, b: Name)
  decreases |a|
{
  if |a| == 0 then true
  else if |b| == 0 then false
  else a[0] < b[0] || (a[0] == b[0] && Before(a[1..],b[1..]))
}

lemma Total(a: Name, b: Name)
  ensures Before(a,b) || Before(b,a)
  ensures Before(a,b) && Before(b,a) ==> a == b
  decreases |a|
{
  if |a| > 0 && |b| > 0 && a[0] == b[0] {
    Total(a[1..],b[1..]);
    assert a == [a[0]]+a[1..] && b == [b[0]]+b[1..];
  }
}

lemma Transitive(a: Name, b: Name, c: Name)
  requires Before(a,b) && Before(b,c)
  ensures Before(a,c)
  decreases |a|
{
  if |a| > 0 && a[0] == c[0] { Transitive(a[1..],b[1..],c[1..]); }
}

ghost predicate Least(key: Name, names: set<Name>) {
  key in names && forall n <- names :: Before(key,n)
}

lemma FirstExists(names: set<Name>) returns (first: Name)
  requires names != {}
  ensures Least(first,names)
  decreases |names|
{
  var pick :| pick in names;
  var rest := names - {pick};
  Total(pick,pick);
  if rest == {} {
    first := pick;
    assert names == {pick};
  } else {
    var prior := FirstExists(rest);
    Total(pick,prior);
    first := if Before(pick,prior) then pick else prior;
    forall n | n in names ensures Before(first,n) {
      if n != pick {
        assert n in rest;
        if first == pick { Transitive(pick,prior,n); }
      }
    }
  }
}

lemma HasFirst(names: set<Name>)
  requires names != {}
  ensures exists n: Name :: Least(n,names)
{
  var n := FirstExists(names);
}

ghost function Minimum(names: set<Name>): Name
  requires names != {}
  ensures Least(Minimum(names),names)
{
  HasFirst(names);
  var key :| Least(key,names);
  key
}

datatype Role = Admin | Member | Coordinator
datatype Entry = Entry(sign: nat, box: nat, introducedBy: nat, role: Role)
type Roster = map<Name,Entry>

ghost predicate HasAdmin(r: Roster) {
  exists k <- r.Keys :: r[k].role == Admin
}

ghost function Succession(r: Roster): Roster {
  if r == map[] || HasAdmin(r) then r
  else var k := Minimum(r.Keys); r[k:=r[k].(role:=Admin)]
}

lemma Administrator(r: Roster)
  ensures Succession(r).Keys == r.Keys
  ensures r != map[] ==> HasAdmin(Succession(r))
  ensures HasAdmin(r) ==> Succession(r) == r
  ensures forall k <- r.Keys :: var a := Succession(r)[k];
    a.sign == r[k].sign && a.box == r[k].box && a.introducedBy == r[k].introducedBy
  ensures !HasAdmin(r) ==> (forall k <- r.Keys :: (Succession(r)[k].role == Admin <==> Least(k,r.Keys)))
{
  if r != map[] && !HasAdmin(r) {
    var first := Minimum(r.Keys);
    assert Succession(r)[first].role == Admin;
    forall k | k in r.Keys ensures Succession(r)[k].role == Admin <==> Least(k,r.Keys) {
      if Least(k,r.Keys) { Total(first,k); }
    }
  }
}

lemma RemoveOne(r: Roster, key: Name) returns (result: Roster)
  requires key in r
  ensures result.Keys == r.Keys - {key} && key !in result
  ensures |r| > 1 ==> HasAdmin(result)
  ensures forall k <- result.Keys ::
    result[k] == r[k] || (result[k] == r[k].(role:=Admin) && Least(k,result.Keys))
{
  var rest := r - {key};
  result := Succession(rest);
  Administrator(rest);
  assert |rest| + 1 == |r|;
  forall k | k in result.Keys
    ensures result[k] == r[k] || (result[k] == r[k].(role:=Admin) && Least(k,result.Keys))
  {
    assert rest[k] == r[k];
    if result[k] != r[k] { assert k == Minimum(rest.Keys); }
  }
}
