// Octets after UTF-8 conversion. The lexer accepts the canonical escapes
// emitted by JSON.stringify. Unpaired UTF-16 surrogates are represented
// by their code unit above byte range and emitted with four hex digits.
type Bytes = seq<nat>
datatype Unit = Unit(count: nat, byte: nat)
datatype Quoted = BadQuote | StringValue(content: Bytes, tail: Bytes)

function Hex(n: nat): nat
  requires n < 16
{ if n < 10 then n+48 else n+87 }

function Nibble(b: nat): nat {
  if 48 <= b <= 57 then b-48 else if 97 <= b <= 102 then b-87 else 0
}

function EscapeByte(b: nat): Bytes {
  if b == 34 || b == 92 then [92,b]
  else if b == 8 then [92,98]
  else if b == 9 then [92,116]
  else if b == 10 then [92,110]
  else if b == 12 then [92,102]
  else if b == 13 then [92,114]
  else if b < 32 || 55296 <= b <= 57343 then
    [92,117,Hex(b/4096),Hex((b/256)%16),Hex((b/16)%16),Hex(b%16)]
  else [b]
}

function ReadUnit(s: Bytes): Unit
  requires |s| > 0
  ensures 1 <= ReadUnit(s).count <= |s|
{
  if s[0] != 92 || |s| < 2 then Unit(1,s[0])
  else if s[1] == 117 && |s| >= 6 then Unit(6,Nibble(s[2])*4096 + Nibble(s[3])*256 + Nibble(s[4])*16 + Nibble(s[5]))
  else Unit(2,if s[1] == 98 then 8 else if s[1] == 116 then 9 else if s[1] == 110 then 10
    else if s[1] == 102 then 12 else if s[1] == 114 then 13 else s[1])
}

lemma OneByte(b: nat, rest: Bytes)
  ensures |EscapeByte(b)| >= 1 && EscapeByte(b)[0] != 34
  ensures ReadUnit(EscapeByte(b)+rest) == Unit(|EscapeByte(b)|,b)
{
  if b < 32 || 55296 <= b <= 57343 {
    assert Nibble(Hex(b/4096)) == b/4096;
    assert Nibble(Hex((b/256)%16)) == (b/256)%16;
    assert Nibble(Hex((b/16)%16)) == (b/16)%16;
    assert Nibble(Hex(b%16)) == b%16;
    assert b/4096 == (b/256)/16;
    assert b/256 == (b/16)/16;
    assert (b/16)*16 + b%16 == b;
  }
}

function Escape(s: Bytes): Bytes
  decreases |s|
{
  if |s| == 0 then [] else EscapeByte(s[0])+Escape(s[1..])
}

function QuotedString(s: Bytes): Bytes { [34]+Escape(s)+[34] }

function ScanString(s: Bytes): Quoted
  decreases |s|
{
  if |s| == 0 then BadQuote
  else if s[0] == 34 then StringValue([],s[1..])
  else
    var u := ReadUnit(s);
    var later := ScanString(s[u.count..]);
    if later.BadQuote? then BadQuote else StringValue([u.byte]+later.content,later.tail)
}

lemma ScanEscapes(s: Bytes, tail: Bytes)
  ensures ScanString(Escape(s)+[34]+tail) == StringValue(s,tail)
  decreases |s|
{
  if |s| > 0 {
    var bytes := EscapeByte(s[0]);
    var suffix := Escape(s[1..])+[34]+tail;
    var full := Escape(s)+[34]+tail;
    OneByte(s[0],suffix);
    assert full == bytes+suffix;
    assert full[0] != 34;
    assert full[ReadUnit(full).count..] == suffix;
    ScanEscapes(s[1..],tail);
    assert s == [s[0]]+s[1..];
  }
}

lemma QuotedRoundTrip(s: Bytes, tail: Bytes)
  ensures |QuotedString(s)| >= 2 && QuotedString(s)[0] == 34
  ensures ScanString((QuotedString(s)+tail)[1..]) == StringValue(s,tail)
{
  assert (QuotedString(s)+tail)[1..] == Escape(s)+[34]+tail;
  ScanEscapes(s,tail);
}

lemma QuoteInjective(x: Bytes, u: Bytes, y: Bytes, v: Bytes)
  requires QuotedString(x)+u == QuotedString(y)+v
  ensures x == y && u == v
{
  QuotedRoundTrip(x,u);
  QuotedRoundTrip(y,v);
}
