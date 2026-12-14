// Code points after the JavaScript string decoder. Removed is generated
// from the production invisible-character regex and CR removal.
type Text = seq<nat>

predicate Hazard(c: nat) {
  (c < 32 && c != 9 && c != 10) || 127 <= c <= 159 ||
  c == 1564 || 8203 <= c <= 8207 || 8232 <= c <= 8238 || 8288 <= c <= 8303
}

function Strip(s: Text): Text
  decreases |s|
{
  if |s| == 0 then [] else
    (if Removed(s[0]) then [] else [s[0]]) + Strip(s[1..])
}

lemma Terminal(s: Text)
  ensures forall c <- Strip(s) :: !Hazard(c) && !Removed(c) && c in s
  ensures 27 !in Strip(s) && 13 !in Strip(s) && 155 !in Strip(s)
  decreases |s|
{
  if |s| > 0 {
    Terminal(s[1..]);
    assert s == [s[0]] + s[1..];
    forall c | c in Strip(s) ensures !Hazard(c) && !Removed(c) && c in s {
      if c !in Strip(s[1..]) { assert c == s[0] && !Removed(c); }
    }
  }
}

function PrefixLines(s: Text): Text
  decreases |s|
{
  if |s| == 0 then [] else
    (if s[0] == 10 then [10,32,32,124,32] else [s[0]]) + PrefixLines(s[1..])
}

lemma Quoted(s: Text)
  ensures forall i: nat :: i < |PrefixLines(s)| && PrefixLines(s)[i] == 10 ==>
    i+5 <= |PrefixLines(s)| && PrefixLines(s)[i..i+5] == [10,32,32,124,32]
  decreases |s|
{
  if |s| > 0 {
    Quoted(s[1..]);
    var pre := if s[0] == 10 then [10,32,32,124,32] else [s[0]];
    var rest := PrefixLines(s[1..]);
    var text := PrefixLines(s);
    assert text == pre + rest;
    forall i: nat | i < |text| && text[i] == 10
      ensures i+5 <= |text| && text[i..i+5] == [10,32,32,124,32]
    {
      if i < |pre| {
        assert pre[i] == 10;
        assert i == 0 && text[..5] == pre;
      } else {
        var j := i-|pre|;
        assert rest[j] == 10;
        assert j+5 <= |rest| && rest[j..j+5] == [10,32,32,124,32];
        assert text[|pre|..] == rest;
        assert rest[j..j+5] == text[i..i+5];
      }
    }
  }
}

datatype Row = Row(device: nat, id: nat, version: nat, title: Text, body: Text, held: bool)
datatype AgentView = Unavailable | Data(title: Text, body: Text)

function ForAgent(r: Row): AgentView {
  if r.held then Unavailable else Data(r.title,r.body)
}

lemma VersionProjection(r: Row, different: nat, title: Text, text: Text)
  ensures ForAgent(r) == ForAgent(r.(version:=different))
  ensures r.held ==> ForAgent(r.(title:=title,body:=text)) == Unavailable
{}

// The history input is in display order. Zero means no reported client.
function Versions(rows: seq<Row>): map<nat,nat>
  decreases |rows|
{
  if |rows| == 0 then map[] else
    var newest := rows[|rows|-1];
    var prev := Versions(rows[..|rows|-1]);
    if newest.version == 0 || newest.held then prev else prev[newest.device:=newest.version]
}

predicate VersionFor(r: Row, device: nat) {
  r.device == device && r.version != 0 && !r.held
}

lemma NewestSeen(rows: seq<Row>, device: nat)
  ensures device in Versions(rows) <==> exists r <- rows :: VersionFor(r,device)
  ensures device in Versions(rows) ==> (exists i: nat :: (i < |rows| && VersionFor(rows[i],device) &&
    rows[i].version == Versions(rows)[device] && (forall j: nat :: i < j < |rows| ==> !VersionFor(rows[j],device))))
  decreases |rows|
{
  if |rows| != 0 {
    var n := |rows|-1;
    var prev := rows[..n];
    var last := rows[n];
    NewestSeen(prev,device);
    assert rows == prev+[last];
    if VersionFor(last,device) {
      assert n < |rows| && Versions(rows)[device] == rows[n].version;
      assert forall j: nat :: n < j < |rows| ==> !VersionFor(rows[j],device);
    } else if device in Versions(prev) {
      var i: nat :| i < n && VersionFor(prev[i],device) &&
        prev[i].version == Versions(prev)[device] && (forall j: nat :: i < j < n ==> !VersionFor(prev[j],device));
      assert rows[i] == prev[i];
      forall j: nat | i < j < |rows| ensures !VersionFor(rows[j],device) {
        if j < n { assert rows[j] == prev[j]; }
      }
    }
  }
}
