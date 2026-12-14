// Bytes following UTF-8 encoding. Each accepted field excludes its delimiter.
type Bytes = seq<int>
type Fields = seq<Bytes>

ghost predicate Clean(xs: Fields, sep: int) {
  forall i: nat :: i < |xs| ==> sep !in xs[i]
}

ghost function Encode(xs: Fields, sep: int): Bytes
  decreases |xs|
{
  if |xs| == 0 then [] else xs[0] + [sep] + Encode(xs[1..],sep)
}

lemma Delimited(xs: Fields, ys: Fields, sep: int)
  requires Clean(xs,sep) && Clean(ys,sep) && Encode(xs,sep) == Encode(ys,sep)
  ensures xs == ys
  decreases |xs|
{
  if |xs| == 0 || |ys| == 0 {
    assert |xs| == |ys|;
  } else {
    var x := xs[0];
    var y := ys[0];
    var data := Encode(xs,sep);
    assert data[|x|] == sep && data[|y|] == sep;
    if |x| < |y| {
      assert y[|x|] == sep;
      assert sep in ys[0];
    }
    if |y| < |x| {
      assert x[|y|] == sep;
      assert sep in xs[0];
    }
    assert x == data[..|x|] == y;
    assert Encode(xs[1..],sep) == data[|x|+1..] == Encode(ys[1..],sep);
    assert Clean(xs[1..],sep) by {
      forall i: nat | i < |xs|-1 ensures sep !in xs[1..][i] { assert xs[1..][i] == xs[i+1]; }
    }
    assert Clean(ys[1..],sep) by {
      forall i: nat | i < |ys|-1 ensures sep !in ys[1..][i] { assert ys[1..][i] == ys[i+1]; }
    }
    Delimited(xs[1..],ys[1..],sep);
    assert xs == [x]+xs[1..] && ys == [y]+ys[1..];
  }
}

lemma SlotUnique(box: Bytes, wrap: Bytes, otherBox: Bytes, otherWrap: Bytes)
  requires 58 !in box && 58 !in otherBox && 58 !in wrap && 58 !in otherWrap
  requires box + [58] + wrap == otherBox + [58] + otherWrap
  ensures box == otherBox && wrap == otherWrap
{
  var a := [box,wrap];
  var b := [otherBox,otherWrap];
  assert a[1..] == [wrap] && b[1..] == [otherWrap];
  assert [wrap][1..] == [] && [otherWrap][1..] == [];
  assert Encode([],58) == [];
  assert Encode([wrap],58) == wrap + [58] && Encode([otherWrap],58) == otherWrap + [58];
  assert Encode(a,58) == (box + [58] + wrap) + [58];
  assert Encode(b,58) == (otherBox + [58] + otherWrap) + [58];
  Delimited(a,b,58);
}

lemma DifferentDomains(x: Fields, y: Fields)
  requires |x| > 0 && |y| > 0 && x[0] != y[0] && Clean(x,10) && Clean(y,10)
  ensures Encode(x,10) != Encode(y,10)
{
  if Encode(x,10) == Encode(y,10) { Delimited(x,y,10); }
}
