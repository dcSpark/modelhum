function Spelling(ds: Bytes): Bytes
  requires forall d <- ds :: d < 32
{
  seq(|ds|,i requires 0 <= i < |ds| => Alphabet()[ds[i]%32])
}

lemma SpellsOneValue(xs: Bytes, ys: Bytes)
  requires forall i <- xs :: i < 32
  requires forall i <- ys :: i < 32
  requires Spelling(xs) == Spelling(ys)
  ensures xs == ys
{
  forall i | 0 <= i < |xs|
    ensures xs[i] == ys[i]
  {
    assert xs[i] in xs && ys[i] in ys;
    SourceAlphabet(xs[i]);
    SourceAlphabet(ys[i]);
    assert Spelling(xs)[i] == Spelling(ys)[i];
    assert xs[i]%32 == xs[i] && ys[i]%32 == ys[i];
    assert Alphabet()[xs[i]] == Alphabet()[ys[i]];
  }
}

lemma FingerprintEquality(x: Bytes, y: Bytes)
  requires |x| == 32 && |y| == 32
  requires forall i <- x :: i < 256
  requires forall i <- y :: i < 256
  ensures var a := Accumulate(x[..20]).digits; var b := Accumulate(y[..20]).digits;
    |a| == 32 && |b| == 32 &&
    (forall i <- a :: i < 32) && (forall i <- b :: i < 32) &&
    (Spelling(a) == Spelling(b) <==> x[..20] == y[..20])
{
  forall i <- x[..20] ensures i < 256 { assert i in x; }
  forall i <- y[..20] ensures i < 256 { assert i in y; }
  TwentyBytes(x[..20]);
  TwentyBytes(y[..20]);
  var a := Accumulate(x[..20]).digits;
  var b := Accumulate(y[..20]).digits;
  if Spelling(a) == Spelling(b) {
    SpellsOneValue(a,b);
    PreservesAllFingerprintBits(x[..20],y[..20]);
  }
}

function Quad(n: nat): Bytes {
  [n/10/10/10%10,n/10/10%10,n/10%10,n%10]
}
function Word(xs: Bytes, i: nat): nat
  requires 2*i+1 < |xs|
{
  256*xs[2*i]+xs[2*i+1]
}
function Code(xs: Bytes): Bytes
  requires |xs| == 32
{
  seq(4*Groups(),i requires 0 <= i < 4*Groups() => Quad(Word(xs,i/4)%10000)[i%4])
}
lemma QuadValue(n: nat)
  requires n < 10000
  ensures 1000*Quad(n)[0] + 100*Quad(n)[1] + 10*Quad(n)[2] + Quad(n)[3] == n
{
  var a := n/10;
  var b := a/10;
  var c := b/10;
  assert n == 10*a+n%10;
  assert a == 10*b+a%10;
  assert b == 10*c+b%10;
  assert c < 10 && c%10 == c;
}

lemma CodeEquality(x: Bytes, y: Bytes)
  requires |x| == 32 && |y| == 32
  ensures |Code(x)| == 40
  ensures Code(x) == Code(y) <==> (forall i: nat :: i < 10 ==> Word(x,i)%10000 == Word(y,i)%10000)
{
  if Code(x) == Code(y) {
    forall i: nat | i < 10
      ensures Word(x,i)%10000 == Word(y,i)%10000
    {
      var a := Word(x,i)%10000;
      var b := Word(y,i)%10000;
      forall j: nat | j < 4
        ensures Quad(a)[j] == Quad(b)[j]
      {
        assert Code(x)[4*i+j] == Code(y)[4*i+j];
      }
      QuadValue(a);
      QuadValue(b);
    }
  } else if forall i: nat :: i < 10 ==> Word(x,i)%10000 == Word(y,i)%10000 {
    forall j: nat | j < 40 ensures Code(x)[j] == Code(y)[j] {
      assert Word(x,j/4)%10000 == Word(y,j/4)%10000;
    }
    assert Code(x) == Code(y);
  }
}

// Digests, not public keys. These are witnesses to discarded bits only.
lemma ProjectionLimit()
  returns (x: Bytes, y: Bytes, z: Bytes)
  ensures |x| == 32 && |y| == 32 && |z| == 32
  ensures forall i <- x+y+z :: i < 256
  ensures x != y && x[..20] == y[..20]
  ensures x[..20] != z[..20] && Code(x) == Code(z)
{
  x := seq(32,i=>0);
  y := x[31:=1];
  z := x[0:=39][1:=16];
  assert x[0] == 0 && x[31] == 0;
  assert x[..20] == y[..20];
  assert x[..20][0] != z[..20][0];
  forall i <- x+y+z
    ensures i < 256
  {
    if i in x {
      var j :| 0 <= j < 32 && x[j] == i;
    } else if i in y {
      var j :| 0 <= j < 32 && y[j] == i;
    } else {
      var j :| 0 <= j < 32 && z[j] == i;
    }
  }
  forall i: nat | i < 10 ensures Word(x,i)%10000 == Word(z,i)%10000 {
    if i == 0 { assert Word(z,i) == 10000; }
  }
  CodeEquality(x,z);
}
