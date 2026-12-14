type Bytes = seq<nat>

function Power(n: nat): nat
  ensures Power(n) > 0
  decreases n
{
  if n == 0 then 1 else 2*Power(n-1)
}

function IndexValue(digits: Bytes, radix: nat): nat
  decreases |digits|
{
  if |digits| == 0 then 0
  else radix * IndexValue(digits[..|digits|-1],radix) + digits[|digits|-1]
}

lemma AppendDigit(xs: Bytes, d: nat, b: nat)
  ensures IndexValue(xs+[d],b) == b*IndexValue(xs,b) + d
{
  assert (xs+[d])[..|xs|] == xs;
}

lemma UniqueOctets(x: Bytes, y: Bytes)
  requires |x| == |y| && IndexValue(x,256) == IndexValue(y,256)
  requires forall i <- x :: i < 256
  requires forall i <- y :: i < 256
  ensures x == y
  decreases |x|
{
  if |x| > 0 {
    var j := |x|-1;
    assert x[j] in x && y[j] in y;
    assert x == x[..j]+[x[j]] && y == y[..j]+[y[j]];
    assert x[j] == y[j];
    forall i <- x[..j] ensures i < 256 { assert i in x; }
    forall i <- y[..j] ensures i < 256 { assert i in y; }
    UniqueOctets(x[..j],y[..j]);
  }
}

datatype Buffer = Buffer(value: nat, bits: nat, digits: Bytes)
function Push(b: Buffer, octet: nat): Buffer {
  var v := (b.value * 256 + octet) % 65536;
  var k := b.bits + 8;
  var first := v / Power(k-5) % 32;
  if k < 10 then Buffer(v,k-5,b.digits+[first])
  else Buffer(v,k-10,b.digits+[first]+[v / Power(k-10) % 32])
}

function Accumulate(xs: Bytes): Buffer
  decreases |xs|
{
  if |xs| == 0 then Buffer(0,0,[])
  else Push(Accumulate(xs[..|xs|-1]),xs[|xs|-1])
}

function Represented(b: Buffer): nat {
  IndexValue(b.digits,32)*Power(b.bits) + b.value % Power(b.bits)
}

lemma Shifts()
  ensures Power(0) == 1 && Power(1) == 2 && Power(2) == 4 && Power(3) == 8
  ensures Power(4) == 16 && Power(5) == 32 && Power(6) == 64 && Power(7) == 128
{
  assert Power(1) == 2;
  assert Power(2) == 4;
  assert Power(3) == 8;
  assert Power(4) == 16;
  assert Power(5) == 32;
  assert Power(6) == 64;
  assert Power(7) == 128;
}

lemma PushOctet(b: Buffer, octet: nat)
  requires b.bits < 5 && octet < 256
  ensures Push(b,octet).bits < 5
  ensures 5*|Push(b,octet).digits| + Push(b,octet).bits == 5*|b.digits| + b.bits + 8
  ensures Represented(Push(b,octet)) == Represented(b)*256+octet
  ensures forall d <- Push(b,octet).digits :: d in b.digits || d < 32
{
  Shifts();
  var v := (b.value * 256 + octet) % 65536;
  var k := b.bits+8;
  var a := v / Power(k-5) % 32;
  AppendDigit(b.digits,a,32);
  if k >= 10 { AppendDigit(b.digits+[a],v / Power(k-10) % 32,32); }
  forall d <- Push(b,octet).digits
    ensures d in b.digits || d < 32
  {
    if d !in b.digits && d != a {
      assert k >= 10 && d == v / Power(k-10) % 32;
    }
  }
  if b.bits == 0 {
    Carry0(b.value,octet);
    assert (v/8 % 32) * 8 + v % 8 == b.value%1*256+octet;
    assert Represented(Push(b,octet)) == Represented(b)*256+octet;
  } else if b.bits == 1 {
    Carry1(b.value,octet);
    assert (v/16 % 32) * 16 + v % 16 == b.value%2*256+octet;
    assert Represented(Push(b,octet)) == Represented(b)*256+octet;
  } else if b.bits == 2 {
    Carry2(b.value,octet);
    assert ((v/32 % 32) * 32 + v/1 % 32) * 1 + v % 1 == b.value%4*256+octet;
    assert Represented(Push(b,octet)) == Represented(b)*256+octet;
  } else if b.bits == 3 {
    Carry3(b.value,octet);
    assert ((v/64 % 32) * 32 + v/2 % 32) * 2 + v % 2 == b.value%8*256+octet;
    assert Represented(Push(b,octet)) == Represented(b)*256+octet;
  } else {
    assert b.bits == 4;
    Carry4(b.value,octet);
    assert ((v/128 % 32) * 32 + v/4 % 32) * 4 + v % 4 == b.value%16*256+octet;
    assert Represented(Push(b,octet)) == Represented(b)*256+octet;
  }
}

lemma BufferInvariant(xs: Bytes)
  requires forall i <- xs :: i < 256
  ensures var b := Accumulate(xs);
    b.bits < 5 && |xs| * 8 == |b.digits| * 5 + b.bits &&
    Represented(b) == IndexValue(xs,256) && (forall d <- b.digits :: d < 32)
  decreases |xs|
{
  if |xs| == 0 { Shifts(); }
  else {
    var j := |xs|-1;
    var prior := Accumulate(xs[..j]);
    assert xs[j] in xs;
    forall i <- xs[..j] ensures i < 256 { assert i in xs; }
    BufferInvariant(xs[..j]);
    PushOctet(prior,xs[j]);
    assert Accumulate(xs) == Push(prior,xs[j]);
  }
}

lemma TwentyBytes(xs: Bytes)
  requires |xs| == 20 && forall n <- xs :: n < 256
  ensures |Accumulate(xs).digits| == 32 && Accumulate(xs).bits == 0
  ensures IndexValue(Accumulate(xs).digits,32) == IndexValue(xs,256)
  ensures forall d <- Accumulate(xs).digits :: d < 32
{
  BufferInvariant(xs);
  Shifts();
}

lemma PreservesAllFingerprintBits(x: Bytes, y: Bytes)
  requires |x| == 20 && |y| == 20
  requires forall i <- x :: i < 256
  requires forall i <- y :: i < 256
  requires Accumulate(x).digits == Accumulate(y).digits
  ensures x == y
{
  TwentyBytes(x);
  TwentyBytes(y);
  UniqueOctets(x,y);
}

lemma Quotient(x: nat, base: nat, q: nat, r: nat)
  requires r < base && x == q*base + r
  ensures x/base == q && x%base == r
{
  var d := x/base;
  assert x == d*base + x%base;
  if d < q {
    assert (d+1)*base <= q*base;
    assert d*base + x%base < (d+1)*base;
  } else if d > q {
    assert (q+1)*base <= d*base;
    assert q*base + r < (q+1)*base;
  }
}

lemma CombineDigits(low: nat, high: nat, q: nat, r: nat, z: nat, d: nat)
  requires low > 0 && high > 0 && r < low && d < high && q == z*high+d
  ensures d*low+r < low*high
  ensures q*low+r == z*(low*high)+(d*low+r)
{
  assert d+1 <= high;
  assert d*low+r < (d+1)*low <= high*low;
  calc {
    q*low+r;
    == (z*high+d)*low+r;
    == (z*high)*low+(d*low+r);
    == z*(low*high)+(d*low+r);
  }
}

lemma DivideDigit(x: nat, base: nat)
  requires base > 0
  ensures x == (x/base)*base+x%base && x%base < base
{}

lemma SplitDigits(x: nat, low: nat, high: nat)
  requires low > 0 && high > 0
  ensures x % (low*high) == (x/low % high)*low + x%low
  ensures (x % (low*high)) % low == x % low
{
  var q := x/low;
  var r := x%low;
  var d := q%high;
  var z := q/high;
  var bits := d*low+r;
  DivideDigit(x,low);
  DivideDigit(q,high);
  CombineDigits(low,high,q,r,z,d);
  Quotient(x,low*high,z,bits);
  Quotient(bits,low,d,r);
}

lemma BufferedOctet(state: nat, octet: nat, keep: nat, discard: nat)
  requires octet < 256 && keep > 0 && discard > 0 && keep*discard == 256
  ensures (state*256+octet)%65536 % (256*keep) == state%keep*256 + octet
{
  var x := state*256+octet;
  Quotient(x,256,state,octet);
  SplitDigits(x,256,keep);
  SplitDigits(x,256*keep,discard);
  assert 256*keep*discard == 65536;
}

lemma Carry0(state: nat, octet: nat)
  requires octet < 256
  ensures var v := (state*256 + octet) % 65536;
    (v / 8 % 32) * 8 + v % 8 == state%1*256+octet
{
  var v := (state*256 + octet) % 65536;
  BufferedOctet(state,octet,1,256);
  SplitDigits(v,8,32);
  assert v % 256 == (v / 8 % 32) * 8 + v % 8;
}

lemma Carry1(state: nat, octet: nat)
  requires octet < 256
  ensures var v := (state*256 + octet) % 65536;
    (v / 16 % 32) * 16 + v % 16 == state%2*256+octet
{
  var v := (state*256 + octet) % 65536;
  BufferedOctet(state,octet,2,128);
  SplitDigits(v,16,32);
  assert v % 512 == (v / 16 % 32) * 16 + v % 16;
}

lemma Carry2(state: nat, octet: nat)
  requires octet < 256
  ensures var v := (state*256 + octet) % 65536;
    ((v / 32 % 32) * 32 + v / 1 % 32) * 1 + v % 1 == state%4*256+octet
{
  var v := (state*256 + octet) % 65536;
  BufferedOctet(state,octet,4,64);
  SplitDigits(v,32,32);
  SplitDigits(v,1,32);
  assert v % 1024 == ((v / 32 % 32) * 32 + v / 1 % 32) * 1 + v % 1;
}

lemma Carry3(state: nat, octet: nat)
  requires octet < 256
  ensures var v := (state*256 + octet) % 65536;
    ((v / 64 % 32) * 32 + v / 2 % 32) * 2 + v % 2 == state%8*256+octet
{
  var v := (state*256 + octet) % 65536;
  BufferedOctet(state,octet,8,32);
  SplitDigits(v,64,32);
  SplitDigits(v,2,32);
  assert v % 2048 == ((v / 64 % 32) * 32 + v / 2 % 32) * 2 + v % 2;
}

lemma Carry4(state: nat, octet: nat)
  requires octet < 256
  ensures var v := (state*256 + octet) % 65536;
    ((v / 128 % 32) * 32 + v / 4 % 32) * 4 + v % 4 == state%16*256+octet
{
  var v := (state*256 + octet) % 65536;
  BufferedOctet(state,octet,16,16);
  SplitDigits(v,128,32);
  SplitDigits(v,4,32);
  assert v % 4096 == ((v / 128 % 32) * 32 + v / 4 % 32) * 4 + v % 4;
}
