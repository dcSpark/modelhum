type Rows = seq<Bytes>
datatype Slot = Slot(digest: Bytes, wrapped: Bytes)

predicate LinesOk(rows: Rows) { forall s <- rows :: 10 !in s }
predicate SlotOk(k: Slot) {
  10 !in k.digest && 58 !in k.digest && 10 !in k.wrapped && 58 !in k.wrapped
}

ghost function Frame(rows: Rows): Bytes
  decreases |rows|
{
  if |rows| == 0 then [] else rows[0]+[10]+Frame(rows[1..])
}

function UntilSeparator(s: Bytes, delim: nat): nat
  ensures UntilSeparator(s,delim) <= |s|
  decreases |s|
{
  if |s| == 0 || s[0] == delim then 0 else 1 + UntilSeparator(s[1..],delim)
}

ghost function Lines(s: Bytes): Rows
  decreases |s|
{
  var n := UntilSeparator(s,10);
  if n == |s| then [] else [s[..n]] + Lines(s[n+1..])
}

lemma FirstField(x: Bytes, tail: Bytes, delim: nat)
  requires delim !in x
  ensures var text := x+[delim]+tail;
    UntilSeparator(text,delim) == |x| && text[..|x|] == x && text[|x|+1..] == tail
  decreases |x|
{
  if |x| > 0 {
    assert x == [x[0]]+x[1..];
    FirstField(x[1..],tail,delim);
    assert (x+[delim]+tail)[1..] == x[1..]+[delim]+tail;
  }
}

lemma LineRoundTrip(rows: Rows)
  requires LinesOk(rows)
  ensures Lines(Frame(rows)) == rows
  decreases |rows|
{
  if |rows| > 0 {
    var rest := rows[1..];
    assert rows == [rows[0]]+rest;
    FirstField(rows[0],Frame(rest),10);
    LineRoundTrip(rest);
    assert UntilSeparator(Frame(rows),10) == |rows[0]| < |Frame(rows)|;
  }
}

ghost function SlotLine(k: Slot): Bytes {
  k.digest+[58]+k.wrapped
}

lemma SlotBinding(a: Slot, b: Slot)
  requires SlotOk(a) && SlotOk(b)
  requires SlotLine(a) == SlotLine(b)
  ensures a == b
{
  FirstField(a.digest,a.wrapped,58);
  FirstField(b.digest,b.wrapped,58);
}

ghost function SlotLines(slots: seq<Slot>): Rows
  decreases |slots|
{
  if |slots| == 0 then [] else [SlotLine(slots[0])]+SlotLines(slots[1..])
}

lemma SlotProjection(xs: seq<Slot>)
  requires forall x <- xs :: SlotOk(x)
  ensures |SlotLines(xs)| == |xs| && LinesOk(SlotLines(xs))
  ensures forall i: nat :: i < |xs| ==> SlotLines(xs)[i] == SlotLine(xs[i])
  decreases |xs|
{
  if |xs| != 0 {
    assert xs == [xs[0]]+xs[1..];
    SlotProjection(xs[1..]);
    assert xs[0] in xs && SlotOk(xs[0]);
    assert 10 !in SlotLine(xs[0]);
    forall i: nat | i < |xs| ensures SlotLines(xs)[i] == SlotLine(xs[i]) {
      if i != 0 { assert xs[i] == xs[1..][i-1]; }
    }
  }
}

lemma FramedSlots(xs: seq<Slot>, ys: seq<Slot>)
  requires forall x <- xs :: SlotOk(x)
  requires forall y <- ys :: SlotOk(y)
  requires SlotLines(xs) == SlotLines(ys)
  ensures xs == ys
{
  SlotProjection(xs);
  SlotProjection(ys);
  forall i: nat | i < |xs| ensures xs[i] == ys[i] {
    SlotBinding(xs[i],ys[i]);
  }
}

lemma ReorderedSafe(xs: seq<Slot>, ys: seq<Slot>)
  requires multiset(xs) == multiset(ys)
  requires forall k <- xs :: SlotOk(k)
  ensures forall k <- ys :: SlotOk(k)
{
  forall k | k in ys ensures SlotOk(k) {
    assert k in multiset(ys);
    assert k in multiset(xs) && k in xs;
  }
}

lemma AppendLines(a: Rows, b: Rows)
  requires LinesOk(a) && LinesOk(b)
  ensures LinesOk(a+b)
{
  forall x | x in a+b ensures 10 !in x { assert x in a || x in b; }
}

lemma SplitHeaders(a: Rows, b: Rows, x: Rows, y: Rows)
  requires LinesOk(a) && LinesOk(b) && LinesOk(x) && LinesOk(y)
  requires |a| == |b| && Frame(a+x) == Frame(b+y)
  ensures a == b && x == y
{
  AppendLines(a,x);
  AppendLines(b,y);
  LineRoundTrip(a+x);
  LineRoundTrip(b+y);
  assert a+x == b+y;
  assert a == (a+x)[..|a|] == b;
  assert x == (a+x)[|a|..] == y;
}

lemma NormalizedAgreement(a: Rows, b: Rows, x: seq<Slot>, y: seq<Slot>)
  requires LinesOk(a) && LinesOk(b) && |a| == |b|
  requires forall k <- x :: SlotOk(k)
  requires forall k <- y :: SlotOk(k)
  requires Frame(a + SlotLines(x)) == Frame(b + SlotLines(y))
  ensures a == b && x == y
{
  SlotProjection(x);
  SlotProjection(y);
  SplitHeaders(a,b,SlotLines(x),SlotLines(y));
  FramedSlots(x,y);
}

// A signer and verifier may receive different permutations. No property of
// the host sort is needed beyond preserving the multiset of key slots.
lemma RoomRecipients(header: Rows, other: Rows, xs: seq<Slot>, ys: seq<Slot>,
                     sortedX: seq<Slot>, sortedY: seq<Slot>)
  requires LinesOk(header) && LinesOk(other) && |header| == |other|
  requires multiset(xs) == multiset(sortedX) && multiset(ys) == multiset(sortedY)
  requires forall k <- xs :: SlotOk(k)
  requires forall k <- ys :: SlotOk(k)
  requires Frame(header + SlotLines(sortedX)) == Frame(other + SlotLines(sortedY))
  ensures header == other && multiset(xs) == multiset(ys)
  ensures forall k <- xs :: k in ys
{
  ReorderedSafe(xs,sortedX);
  ReorderedSafe(ys,sortedY);
  NormalizedAgreement(header,other,sortedX,sortedY);
  assert sortedX == sortedY;
  forall k | k in xs ensures k in ys {
    assert k in multiset(xs) && k in multiset(ys);
  }
}

lemma NoRewrap(xs: seq<Slot>, ys: seq<Slot>, x: Slot, y: Slot)
  requires multiset(xs) == multiset(ys)
  requires x in xs && y in ys && x.digest == y.digest
  requires forall a <- xs, b <- xs :: a.digest == b.digest ==> a == b
  ensures x.wrapped == y.wrapped
{
  assert y in multiset(ys) && y in multiset(xs);
  assert y in xs;
}
