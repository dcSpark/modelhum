// Per account, a copy from a newer directory revision replaces the
// previous one atomically. A host clock bounds retries, not delivery.
datatype Copy = Copy(version: nat, tokens: set<nat>, deviceKeys: map<nat,nat>, contacts: set<nat>)
datatype Target = Missing | Mailbox(id: nat)
type Directory = map<nat,Copy>

function Replace(c: Copy, next: Copy): Copy {
  if c.version >= next.version then c else next
}

function Replicate(c: Copy, incoming: seq<Copy>): Copy
  decreases |incoming|
{
  if |incoming| == 0 then c else Replicate(Replace(c,incoming[0]),incoming[1..])
}

lemma Latest(c: Copy, incoming: seq<Copy>)
  ensures var top := Replicate(c,incoming);
    top.version >= c.version && (top == c || top in incoming) &&
    (forall item <- incoming :: top.version >= item.version)
  decreases |incoming|
{
  if |incoming| > 0 {
    var next := Replace(c,incoming[0]);
    Latest(next,incoming[1..]);
    assert incoming == [incoming[0]] + incoming[1..];
    forall item | item in incoming ensures Replicate(c,incoming).version >= item.version {
      if item != incoming[0] { assert item in incoming[1..]; }
    }
  }
}

lemma CopyRetry(c: Copy, newer: Copy, earlier: Copy)
  requires earlier.version <= newer.version
  ensures Replace(Replace(c,newer),earlier) == Replace(c,newer)
  ensures Replace(Replace(c,newer),newer) == Replace(c,newer)
{}

datatype Outcome = Applied | Waiting | TakenBack
function Finish(version: nat, installed: Copy, adding: bool): Outcome {
  if installed.version >= version then Applied else if adding then TakenBack else Waiting
}

lemma ReadAfterWrite(d: Copy, c: Copy, later: seq<Copy>, adding: bool, removed: nat)
  requires Finish(d.version,c,adding) == Applied
  requires c.version == d.version ==> c == d
  requires removed !in d.tokens && (c.version > d.version ==> removed !in c.tokens)
  requires forall x <- later :: x.version > d.version ==> removed !in x.tokens
  ensures Replicate(c,later).version >= d.version
  ensures removed !in Replicate(c,later).tokens
  decreases |later|
{
  if |later| != 0 {
    var next := Replace(c,later[0]);
    assert later[0] in later;
    assert forall x <- later[1..] :: x.version > d.version ==> removed !in x.tokens;
    ReadAfterWrite(d,next,later[1..],adding,removed);
  }
}

lemma WaitingForOwnCopy(c: Copy, desired: nat)
  requires desired > c.version
  ensures Finish(desired,c,true) == TakenBack && Finish(desired,c,false) == Waiting
{}

function Tries(answers: seq<nat>, wait: nat, left: nat): nat
  decreases left
{
  if left == 0 || |answers| == 0 || wait == 0 then 0
  else if answers[0] >= wait then wait
  else answers[0] + Tries(answers[1..],wait-answers[0],left-1)
}

lemma OneDeadline(delays: seq<nat>, wait: nat, left: nat)
  ensures Tries(delays,wait,left) <= wait
  decreases left
{
  if left > 0 && |delays| > 0 && delays[0] < wait {
    OneDeadline(delays[1..],wait-delays[0],left-1);
  }
}

lemma OwnCopyDeadline(delays: seq<nat>)
  ensures Tries(delays,15000,3) <= 15000 < 20000
{ OneDeadline(delays,15000,3); }

function Choose(cached: Target, header: Target): Target { if cached.Missing? then header else cached }

predicate Knows(boxes: Directory, m: Target, token: nat) {
  m.Mailbox? && m.id in boxes && token in boxes[m.id].tokens
}

datatype RouteResult = Path(selected: Target, asks: nat, lookups: nat)
function CheckOfficial(boxes: Directory, official: Target, token: nat, tried: nat): RouteResult {
  Path(if Knows(boxes,official,token) then official else Missing,
    tried + (if official.Mailbox? then 1 else 0),1)
}

function Locate(boxes: Directory, cached: Target, header: Target, official: Target, token: nat): RouteResult {
  var m := Choose(cached,header);
  if m.Missing? then CheckOfficial(boxes,official,token,0)
  else if Knows(boxes,m,token) then Path(m,1,0)
  else CheckOfficial(boxes,official,token,1)
}

lemma RouteIsHint(boxes: Directory, cached: Target, header: Target, official: Target, token: nat)
  ensures var result := Locate(boxes,cached,header,official,token);
    result.asks <= 2 && result.lookups <= 1 &&
    (result.selected.Mailbox? ==> Knows(boxes,result.selected,token)) &&
    (Knows(boxes,Choose(cached,header),token) ==> result.lookups == 0) &&
    (!Knows(boxes,Choose(cached,header),token) && Knows(boxes,official,token) ==> result.selected == official)
{}

datatype Verdict = BadProtocol | BadToken | BadShape | BadAddress | BadChannel | BadKeys | Allowed
function Refusal(protocol: bool, target: Target, shape: bool, address: bool, route: bool, keys: bool): Verdict {
  if !protocol then BadProtocol else if target.Missing? then BadToken else if !shape then BadShape
  else if !address then BadAddress else if !route then BadChannel else if !keys then BadKeys else Allowed
}

lemma EdgeChecks(boxes: Directory, cached: Target, header: Target, official: Target, token: nat,
                 protocol: bool, shape: bool, address: bool, route: bool, keys: bool)
  ensures var m := Locate(boxes,cached,header,official,token).selected;
    var answer := Refusal(protocol,m,shape,address,route,keys);
    (answer == Allowed ==> protocol && Knows(boxes,m,token) && shape && address && route && keys) &&
    (!protocol ==> answer == BadProtocol) &&
    (protocol && m.Missing? ==> answer == BadToken) &&
    (answer == BadKeys ==> address && route)
{ RouteIsHint(boxes,cached,header,official,token); }

predicate InTransit(outgoing: map<nat,nat>, sender: nat, since: nat, known: bool) {
  known && sender in outgoing && outgoing[sender] <= since
}

lemma ContactWindow(sent: map<nat,nat>, who: nat, at: nat, since: nat)
  ensures InTransit(sent[who:=at],who,since,true) <==> at <= since
  ensures !InTransit(sent,who,since,false)
  ensures at > since ==> !InTransit(sent[who:=at],who,since,true)
{}
