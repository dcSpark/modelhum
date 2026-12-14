// Canonical member order is supplied by the caller. Injectivity holds even
// before restricting the tree to sorted, distinct field names. Atom contains
// the normalized spelling of a finite number, null, true or false.
datatype Value = Text(raw: Bytes) | Atom(literal: Bytes) | Object(fields: Fields) | Array(entries: Entries)
datatype Fields = EmptyFields | Field(name: Bytes, item: Value, rest: Fields)
datatype Entries = EmptyArray | Element(item: Value, rest: Entries)

predicate AtomByte(c: nat) {
  48 <= c <= 57 || 97 <= c <= 122 || c == 45 || c == 43 || c == 46
}

ghost predicate WellFormed(v: Value)
  decreases v
{
  match v
    case Text(_) => true
    case Atom(b) => |b| > 0 && (forall c <- b :: AtomByte(c))
    case Array(a) => ValidItems(a)
    case Object(f) => ValidFields(f)
}

ghost predicate ValidItems(a: Entries)
  decreases a
{ a.EmptyArray? || (WellFormed(a.item) && ValidItems(a.rest)) }

ghost predicate ValidFields(f: Fields)
  decreases f
{ f.EmptyFields? || (WellFormed(f.item) && ValidFields(f.rest)) }

ghost function Serialize(v: Value): Bytes
  decreases v
{
  match v
    case Text(b) => QuotedString(b)
    case Atom(b) => b
    case Array(a) => [91] + ListBytes(a)
    case Object(f) => [123] + FieldBytes(f)
}

ghost function ListBytes(a: Entries): Bytes
  decreases a
{
  if a.EmptyArray? then [93] else
    Serialize(a.item) + (if a.rest.EmptyArray? then [93] else [44]+ListBytes(a.rest))
}

ghost function FieldBytes(f: Fields): Bytes
  decreases f
{
  if f.EmptyFields? then [125] else
    QuotedString(f.name) + [58] + Serialize(f.item) +
      (if f.rest.EmptyFields? then [125] else [44]+FieldBytes(f.rest))
}

ghost function Height(v: Value): nat
  decreases v
{
  match v
    case Text(_) => 1
    case Atom(_) => 1
    case Array(a) => 1+ListHeight(a)
    case Object(f) => 1+FieldHeight(f)
}

ghost function ListHeight(a: Entries): nat
  decreases a
{ if a.EmptyArray? then 1 else 1+Height(a.item)+ListHeight(a.rest) }

ghost function FieldHeight(f: Fields): nat
  decreases f
{ if f.EmptyFields? then 1 else 1+Height(f.item)+FieldHeight(f.rest) }

datatype Parsed = Invalid | Parsed(value: Value, remaining: Bytes)
datatype ReadList = InvalidList | ReadList(items: Entries, remaining: Bytes)
datatype ReadObject = InvalidObject | ReadObject(fields: Fields, remaining: Bytes)

function Width(s: Bytes): nat
  ensures Width(s) <= |s|
  decreases |s|
{
  if |s| == 0 || !AtomByte(s[0]) then 0 else 1 + Width(s[1..])
}

predicate Boundary(tail: Bytes) {
  |tail| == 0 || !AtomByte(tail[0])
}

lemma AtomEnd(s: Bytes, tail: Bytes)
  requires forall c <- s :: AtomByte(c)
  requires Boundary(tail)
  ensures Width(s+tail) == |s|
  decreases |s|
{
  if |s| != 0 {
    assert s == [s[0]] + s[1..];
    assert (s+tail)[1..] == s[1..]+tail;
    AtomEnd(s[1..],tail);
  }
}

opaque ghost function Read(s: Bytes, fuel: nat): Parsed
  decreases fuel
{
  if fuel == 0 || |s| == 0 then Invalid
  else if s[0] == 34 then
    var q := ScanString(s[1..]);
    if q.StringValue? then Parsed(Text(q.content),q.tail) else Invalid
  else if s[0] == 91 then
    var l := ReadItems(s[1..],fuel-1);
    if l.ReadList? then Parsed(Array(l.items),l.remaining) else Invalid
  else if s[0] == 123 then
    var f := ReadFields(s[1..],fuel-1);
    if f.ReadObject? then Parsed(Object(f.fields),f.remaining) else Invalid
  else if Width(s) == 0 then Invalid
  else Parsed(Atom(s[..Width(s)]),s[Width(s)..])
}

opaque ghost function ReadItems(s: Bytes, fuel: nat): ReadList
  decreases fuel
{
  if fuel == 0 || |s| == 0 then InvalidList
  else if s[0] == 93 then ReadList(EmptyArray,s[1..])
  else
    var first := Read(s,fuel-1);
    if first.Invalid? || |first.remaining| == 0 then InvalidList
    else var end := first.remaining;
      if end[0] == 93 then ReadList(Element(first.value,EmptyArray),end[1..])
      else if end[0] != 44 then InvalidList
      else var next := ReadItems(end[1..],fuel-1);
        if next.InvalidList? || next.items.EmptyArray? then InvalidList
        else ReadList(Element(first.value,next.items),next.remaining)
}

opaque ghost function ReadFields(s: Bytes, fuel: nat): ReadObject
  decreases fuel
{
  if fuel == 0 || |s| == 0 then InvalidObject
  else if s[0] == 125 then ReadObject(EmptyFields,s[1..])
  else if s[0] != 34 then InvalidObject
  else
    var name := ScanString(s[1..]);
    if name.BadQuote? || |name.tail| == 0 || name.tail[0] != 58 then InvalidObject
    else var first := Read(name.tail[1..],fuel-1);
      if first.Invalid? || |first.remaining| == 0 then InvalidObject
      else var end := first.remaining;
        if end[0] == 125 then ReadObject(Field(name.content,first.value,EmptyFields),end[1..])
        else if end[0] != 44 then InvalidObject
        else var next := ReadFields(end[1..],fuel-1);
          if next.InvalidObject? || next.fields.EmptyFields? then InvalidObject
          else ReadObject(Field(name.content,first.value,next.fields),next.remaining)
}
