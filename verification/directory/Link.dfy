// Position returns -1 for a missing agent. Valid selection scans the reply
// in order, exactly as link.ts does on the requesting device.
function Position(request: seq<nat>, name: nat): int
  decreases |request|
{
  if |request| == 0 then -1
  else if request[0] == name then 0
  else var p := Position(request[1..],name); if p == -1 then -1 else p+1
}

lemma IndexOf(request: seq<nat>, name: nat)
  ensures -1 <= Position(request,name) < |request|
  ensures Position(request,name) == -1 <==> name !in request
  ensures Position(request,name) >= 0 ==> (request[Position(request,name)] == name &&
    name !in request[..Position(request,name)])
  decreases |request|
{
  if |request| != 0 {
    assert request == [request[0]] + request[1..];
    if request[0] != name {
      IndexOf(request[1..],name);
      var p := Position(request[1..],name);
      if p >= 0 { assert request[..p+1] == [request[0]] + request[1..][..p]; }
    }
  }
}

datatype Selected = Selected(device: nat, agent: nat, token: nat)
predicate Scan(request: seq<nat>, reply: seq<Selected>, device: nat, previous: int, tokens: set<nat>)
  decreases |reply|
{
  |reply| == 0 || (var a := reply[0];
    a.device == device && a.token !in tokens && Position(request,a.agent) > previous &&
    Scan(request,reply[1..],device,Position(request,a.agent),tokens + {a.token}))
}

lemma Subsequence(request: seq<nat>, reply: seq<Selected>, device: nat, previous: int, tokens: set<nat>)
  requires previous >= -1 && Scan(request,reply,device,previous,tokens)
  ensures forall a <- reply :: (a.device == device && a.token !in tokens && a.agent in request &&
          previous < Position(request,a.agent) < |request|)
  ensures forall i: nat, j: nat :: i < j < |reply| ==>
          reply[i].token != reply[j].token && reply[i].agent != reply[j].agent &&
          Position(request,reply[i].agent) < Position(request,reply[j].agent)
  decreases |reply|
{
  if |reply| > 0 {
    var a := reply[0];
    var index := Position(request,a.agent);
    IndexOf(request,a.agent);
    Subsequence(request,reply[1..],device,index,tokens+{a.token});
    assert reply == [a] + reply[1..];
    forall i: nat,j: nat | i < j < |reply|
      ensures reply[i].token != reply[j].token && reply[i].agent != reply[j].agent
      ensures Position(request,reply[i].agent) < Position(request,reply[j].agent)
    {
      assert reply[j] == reply[1..][j-1] && reply[j] in reply[1..];
      if i != 0 { assert reply[i] == reply[1..][i-1]; }
    }
  }
}

datatype Login = Login(service: nat, user: nat, machine: nat, device: nat)
datatype Local = Blank | SetUp(active: Login)
predicate AcceptLink(local: Local, offered: Login, wanted: seq<nat>, selected: seq<Selected>, candidates: set<nat>,
  started: nat, expiry: nat, now: nat) {
  1 <= |wanted| <= 6 && 1 <= |selected| <= |wanted| &&
  offered.device in candidates && (local.Blank? || local.active == offered) &&
  Scan(wanted,selected,offered.device,-1,{}) &&
  expiry <= started + 600000 && now <= expiry + 600000
}

lemma LocalLink(local: Local, offered: Login, wanted: seq<nat>, selected: seq<Selected>, candidates: set<nat>,
  started: nat, expiry: nat, now: nat, explicitName: nat)
  requires AcceptLink(local,offered,wanted,selected,candidates,started,expiry,now)
  ensures now <= started + 1200000
  ensures candidates == {explicitName} ==> offered.device == explicitName
  ensures local.SetUp? ==> local.active == offered
  ensures 1 <= |selected| <= 6 && forall a <- selected :: a.agent in wanted && a.device == offered.device
  ensures forall i: nat, j: nat :: i < j < |selected| ==>
    selected[i].token != selected[j].token && selected[i].agent != selected[j].agent &&
    Position(wanted,selected[i].agent) < Position(wanted,selected[j].agent)
{
  Subsequence(wanted,selected,offered.device,-1,{});
}

datatype LinkStatus = Asking | Denied | Granted(person: nat, seen: nat, at: nat, selected: seq<nat>)
datatype Code = Code(start: nat, pollSecret: nat, machine: nat, state: LinkStatus)
datatype Caller = AgentToken | PersonToken(account: nat)

function AnswerCode(c: Code, who: Caller, displayed: nat, current: nat, selected: seq<nat>,
                    now: nat, misses: nat, approve: bool): Code {
  if !c.state.Asking? || !who.PersonToken? || misses >= 10 || now < c.start || now > c.start + 600000 then c
  else if !approve then c.(state := Denied)
  else if displayed != current || |selected| == 0 || |selected| > 6 then c
  else c.(state := Granted(who.account,displayed,now,selected))
}

predicate CanCollect(c: Code, poll: nat, now: nat) {
  c.state.Granted? && c.pollSecret == poll && c.state.at <= now <= c.state.at + 600000
}

lemma LinkAuthority(c: Code, who: Caller, displayed: nat, current: nat, selected: seq<nat>,
                    now: nat, misses: nat, approve: bool, poll: nat, at: nat)
  requires c.state.Asking?
  ensures var next := AnswerCode(c,who,displayed,current,selected,now,misses,approve);
    (CanCollect(next,poll,at) ==> (who.PersonToken? && next.state.Granted? && next.state.person == who.account &&
       approve && next.state.seen == displayed == current && next.state.selected == selected &&
       misses < 10 && poll == c.pollSecret && c.start <= now <= c.start+600000 && now <= at <= now+600000))
  ensures who.AgentToken? || misses >= 10 || now > c.start+600000 ==>
    AnswerCode(c,who,displayed,current,selected,now,misses,approve) == c
{}

lemma SingleAnswer(c: Code, who: Caller, displayed: nat, current: nat, selected: seq<nat>,
                    now: nat, misses: nat, approve: bool)
  requires !c.state.Asking?
  ensures AnswerCode(c,who,displayed,current,selected,now,misses,approve) == c
{}

function Rotate(tokens: map<nat,nat>, created: set<nat>, replacements: map<nat,nat>): map<nat,nat> {
  tokens + (map i <- replacements | i in created && i in tokens :: replacements[i])
}

lemma RetryPoll(tokens: map<nat,nat>, created: set<nat>, replacements: map<nat,nat>)
  requires replacements.Keys == created * tokens.Keys
  requires replacements.Values !! tokens.Values
  ensures var after := Rotate(tokens,created,replacements);
    after.Keys == tokens.Keys &&
    (forall i <- tokens :: i in created ==> after[i] != tokens[i] && after[i] == replacements[i]) &&
    (forall i <- tokens :: i !in created ==> after[i] == tokens[i])
{
  var changed := map i <- replacements | i in created && i in tokens :: replacements[i];
  assert changed == replacements;
  forall i | i in tokens && i in created
    ensures replacements[i] != tokens[i]
  {
    assert replacements[i] in replacements.Values;
    assert tokens[i] in tokens.Values;
  }
}

function FromNet(waiting: map<nat,nat>, net: nat): set<nat> {
  set i <- waiting | waiting[i] == net
}

predicate CanWait(waiting: map<nat,nat>, net: nat) {
  |waiting| < 1000 && (net == 0 || |FromNet(waiting,net)| < 5)
}

lemma LimitWaiters(waiting: map<nat,nat>, net: nat, code: nat, any: nat)
  requires code !in waiting && CanWait(waiting,net)
  requires any != 0 && |FromNet(waiting,any)| <= 5
  ensures var later := waiting[code:=net]; |later| <= 1000 && |FromNet(later,any)| <= 5
{
  var later := waiting[code:=net];
  var next := FromNet(later,any);
  var earlier := FromNet(waiting,any);
  if net == any { assert code !in earlier && next == earlier + {code}; }
  else { assert next == earlier; }
}
