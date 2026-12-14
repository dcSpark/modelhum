lemma Leading(v: Value)
  requires WellFormed(v)
  ensures |Serialize(v)| > 0 && Serialize(v)[0] != 93
{
  match v {
    case Text(b) => QuotedRoundTrip(b,[]);
    case Atom(b) => assert AtomByte(b[0]);
    case Array(_) =>
    case Object(_) =>
  }
}

lemma JsonRoundTrip(v: Value, tail: Bytes, fuel: nat)
  requires WellFormed(v) && Boundary(tail) && fuel >= Height(v)
  ensures Read(Serialize(v)+tail,fuel) == Parsed(v,tail)
  decreases v
{
  reveal Read();
  var input := Serialize(v)+tail;
  match v {
    case Text(raw) =>
      QuotedRoundTrip(raw,tail);
      assert input[0] == 34;
    case Atom(raw) =>
      AtomEnd(raw,tail);
      assert AtomByte(raw[0]);
      assert input[0] == raw[0];
      assert input[..|raw|] == raw && input[|raw|..] == tail;
    case Array(a) =>
      ArrayRoundTrip(a,tail,fuel-1);
      assert input[1..] == ListBytes(a)+tail;
    case Object(f) =>
      ObjectRoundTrip(f,tail,fuel-1);
      assert input[1..] == FieldBytes(f)+tail;
  }
}

lemma ArrayRoundTrip(a: Entries, tail: Bytes, fuel: nat)
  requires ValidItems(a) && fuel >= ListHeight(a)
  ensures ReadItems(ListBytes(a)+tail,fuel) == ReadList(a,tail)
  decreases a
{
  reveal ReadItems();
  var input := ListBytes(a)+tail;
  if a.EmptyArray? {
    assert input[0] == 93 && input[1..] == tail;
  } else {
    var end := (if a.rest.EmptyArray? then [93] else [44]+ListBytes(a.rest))+tail;
    Leading(a.item);
    assert input == Serialize(a.item)+end && input[0] != 93;
    assert Boundary(end);
    JsonRoundTrip(a.item,end,fuel-1);
    if a.rest.EmptyArray? {
      assert end[0] == 93 && end[1..] == tail;
    } else {
      assert end[0] == 44 && end[1..] == ListBytes(a.rest)+tail;
      ArrayRoundTrip(a.rest,tail,fuel-1);
    }
  }
}

lemma ObjectRoundTrip(f: Fields, tail: Bytes, fuel: nat)
  requires ValidFields(f) && fuel >= FieldHeight(f)
  ensures ReadFields(FieldBytes(f)+tail,fuel) == ReadObject(f,tail)
  decreases f
{
  reveal ReadFields();
  var input := FieldBytes(f)+tail;
  if f.EmptyFields? {
    assert input[0] == 125 && input[1..] == tail;
  } else {
    var end := (if f.rest.EmptyFields? then [125] else [44]+FieldBytes(f.rest))+tail;
    var right := [58] + Serialize(f.item)+end;
    QuotedRoundTrip(f.name,right);
    assert input == QuotedString(f.name)+right && input[0] == 34;
    assert ScanString(input[1..]) == StringValue(f.name,right);
    assert right[0] == 58 && right[1..] == Serialize(f.item)+end;
    assert Boundary(end);
    JsonRoundTrip(f.item,end,fuel-1);
    if f.rest.EmptyFields? {
      assert end[0] == 125 && end[1..] == tail;
    } else {
      assert end[0] == 44 && end[1..] == FieldBytes(f.rest)+tail;
      ObjectRoundTrip(f.rest,tail,fuel-1);
    }
  }
}

lemma UniqueDocument(x: Value, y: Value, xs: Bytes, ys: Bytes)
  requires WellFormed(x) && WellFormed(y) && Boundary(xs) && Boundary(ys)
  requires Serialize(x)+xs == Serialize(y)+ys
  ensures x == y && xs == ys
{
  var depth := Height(x)+Height(y);
  JsonRoundTrip(x,xs,depth);
  JsonRoundTrip(y,ys,depth);
}
