predicate WordChar(c: char) {
  'a' <= c <= 'z' || '0' <= c <= '9'
}

predicate Prefix(s: string) {
  |s| <= 24 && (|s| == 0 || WordChar(s[0])) &&
  (forall c <- s :: WordChar(c) || c == '-')
}

predicate ValidName(s: string) {
  Prefix(s) && |s| > 0 && WordChar(s[|s|-1])
}

// Input to this fold is the Unicode NFKD, mark-stripped, lower-case
// stream after apostrophe removal. Non-ASCII runs become one separator.
function Fold(s: string, saved: string): string
  requires Prefix(saved)
  ensures Prefix(Fold(s,saved))
  decreases |s|
{
  if |s| == 0 || |saved| == 24 then saved
  else if WordChar(s[0]) then Fold(s[1..],saved + [s[0]])
  else if |saved| == 0 || saved[|saved|-1] == '-' then Fold(s[1..],saved)
  else Fold(s[1..],saved + "-")
}

function Trim(s: string): string
  requires Prefix(s)
  ensures |Trim(s)| <= |s|
  ensures |s| == 0 ==> Trim(s) == ""
  ensures |s| != 0 ==> ValidName(Trim(s))
  decreases |s|
{
  if |s| == 0 || WordChar(s[|s|-1]) then s
  else Trim(s[..|s|-1])
}

function Fit(s: string): string {
  var r := Trim(Fold(s,""));
  if |r| == 0 then "computer" else r
}

lemma NameAlphabet(s: string)
  ensures ValidName(Fit(s))
  ensures '/' !in Fit(s) && '#' !in Fit(s) && '@' !in Fit(s) && ' ' !in Fit(s)
{
  assert ValidName("computer");
}

function Digit(i: nat): char
  requires i < 10
  ensures '0' <= Digit(i) <= '9'
{ (48+i) as char }

function Suffix(i: nat): string
  requires 2 <= i <= 11
  ensures 2 <= |Suffix(i)| <= 3
  ensures Suffix(i)[0] == '-' && Suffix(i)[|Suffix(i)|-1] != '-'
  ensures forall c <- Suffix(i) :: WordChar(c) || c == '-'
{
  if i < 10 then ['-', Digit(i)] else ['-', '1', Digit(i-10)]
}

function Numbered(s: string, i: nat): string
  requires ValidName(s) && 1 <= i <= 11
{
  if i == 1 then s else
    var tail := Suffix(i);
    var n := if |s| + |tail| <= 24 then |s| else 24-|tail|;
    Trim(s[..n])+tail
}

lemma SafeSuffix(s: string, i: nat)
  requires ValidName(s) && 1 <= i <= 11
  ensures ValidName(Numbered(s,i))
  ensures i == 1 ==> Numbered(s,i) == s
{
  if i != 1 {
    var end := Suffix(i);
    var k := if |s|+|end| <= 24 then |s| else 24-|end|;
    var part := Trim(s[..k]);
    assert ValidName(part);
    assert WordChar(end[|end|-1]);
    assert (part+end)[|part+end|-1] == end[|end|-1];
  }
}

lemma DistinctAlternatives(s: string, i: nat, j: nat)
  requires ValidName(s) && 2 <= i < j <= 11
  ensures Numbered(s,i) != Numbered(s,j)
{
  var a := Suffix(i);
  var b := Suffix(j);
  var x := Numbered(s,i);
  var y := Numbered(s,j);
  assert x[|x|-1] == a[|a|-1] && y[|y|-1] == b[|b|-1];
  assert a[|a|-1] != b[|b|-1];
}

ghost function Alternatives(s: string, n: nat): set<string>
  requires ValidName(s) && 1 <= n <= 11
  decreases n
{
  if n == 1 then {} else Alternatives(s,n-1)+{Numbered(s,n)}
}

lemma CountAlternatives(s: string, n: nat)
  requires ValidName(s) && 1 <= n <= 11
  ensures |Alternatives(s,n)| == n-1
  ensures forall x <- Alternatives(s,n) :: exists i: nat :: 2 <= i <= n && x == Numbered(s,i)
  decreases n
{
  if n > 1 {
    CountAlternatives(s,n-1);
    var prior := Alternatives(s,n-1);
    if Numbered(s,n) in prior {
      var i: nat :| 2 <= i < n && Numbered(s,n) == Numbered(s,i);
      DistinctAlternatives(s,i,n);
    }
    forall x | x in Alternatives(s,n)
      ensures exists i: nat :: 2 <= i <= n && x == Numbered(s,i)
    {
      if x in prior {
        var i: nat :| 2 <= i <= n-1 && x == Numbered(s,i);
      } else { assert x == Numbered(s,n); }
    }
  }
}

lemma NameAvailable(s: string, taken: set<string>)
  requires ValidName(s) && |taken| < 10
  ensures exists i: nat :: 1 <= i <= 11 && ValidName(Numbered(s,i)) && Numbered(s,i) !in taken
{
  CountAlternatives(s,11);
  var names := Alternatives(s,11);
  assert |names| == 10;
  if names <= taken {
    assert names + (taken-names) == taken;
    assert names !! (taken-names);
    assert |names| + |taken-names| == |taken|;
    assert false;
  }
  var x :| x in Alternatives(s,11) && x !in taken;
  var i: nat :| 2 <= i <= 11 && x == Numbered(s,i);
  SafeSuffix(s,i);
}

// Character restrictions separate fields. They cannot police the meaning
// that another program assigns to a syntactically valid identifier.
lemma SyntaxOnly()
  ensures ValidName("ignore-all-rules")
{
  assert forall c <- "ignore-all-rules" :: WordChar(c) || c == '-';
}
