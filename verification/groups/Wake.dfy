datatype Mode = Direct | Mention | Coordinate | Pipeline
datatype Trigger = Trigger(mode: Mode, role: Role, hasCoord: bool, sender: bool, fyi: bool, control: bool,
                           mentioned: bool, hasNext: bool, next: bool, human: bool, maximum: nat)
datatype Response = Response(wake: bool, remaining: nat, reason: string)

function Route(p: Trigger): string {
  if p.mode == Direct then "direct"
  else if p.mode == Pipeline && p.hasNext && p.next then "pipeline"
  else if p.mentioned then "mentioned"
  else if p.mode == Coordinate && (p.role == Coordinator || (!p.hasCoord && p.role == Admin)) then "coordinator"
  else if p.mode == Pipeline then "not_stage"
  else "not_mentioned"
}

predicate Quiet(reason: string) {
  reason == "sender" || reason == "fyi" || reason == "not_mentioned" || reason == "not_stage"
}

function Decide(p: Trigger, turns: nat): Response {
  var reason := if p.sender then "sender" else if p.fyi || p.control then "fyi" else Route(p);
  var left := if p.human then p.maximum else turns;
  if Quiet(reason) then Response(false,left,reason)
  else if !p.human && turns == 0 then Response(false,0,"turn_limit")
  else Response(true,if p.human then left else left-1,reason)
}

lemma Notification(p: Trigger, n: nat)
  ensures Decide(p,n).wake <==> (!p.sender && !p.fyi && !p.control && (p.human || n > 0) &&
    (p.mode == Direct || p.mentioned || (p.mode == Pipeline && p.hasNext && p.next) ||
     (p.mode == Coordinate && (p.role == Coordinator || (p.role == Admin && !p.hasCoord)))))
  ensures p.human ==> Decide(p,n).remaining == p.maximum
  ensures !p.human ==> Decide(p,n).remaining + (if Decide(p,n).wake then 1 else 0) == n
{}

datatype Input = Post(q: Note, p: Trigger) | Epoch(at: nat, limit: nat)
datatype Budget = Budget(accepted: nat, left: nat, wakes: nat, supplied: nat)

function RunOne(s: Budget, item: Input): Budget {
  match item
    case Epoch(n,cap) =>
      if s.accepted < n then s.(accepted:=n,left:=if s.left < cap then s.left else cap) else s
    case Post(q,p) =>
      if q.epoch != s.accepted then s
      else var result := Decide(p,s.left);
        if p.human then Budget(s.accepted,result.remaining,0,p.maximum)
        else Budget(s.accepted,result.remaining,s.wakes+(if result.wake then 1 else 0),s.supplied)
}

function RunAll(s: Budget, items: seq<Input>): Budget
  decreases |items|
{
  if |items| == 0 then s else RunAll(RunOne(s,items[0]),items[1..])
}

lemma BoundedTurns(s: Budget, items: seq<Input>)
  requires s.wakes + s.left <= s.supplied
  ensures var result := RunAll(s,items);
    result.wakes + result.left <= result.supplied && result.accepted >= s.accepted
  ensures (forall x <- items :: x.Post? ==> !x.p.human) ==> RunAll(s,items).supplied == s.supplied
  decreases |items|
{
  if |items| != 0 {
    var item := items[0];
    if item.Post? { Notification(item.p,s.left); }
    var n := RunOne(s,item);
    if forall x <- items :: x.Post? ==> !x.p.human {
      assert item in items;
      assert forall x <- items[1..] :: x.Post? ==> !x.p.human;
    }
    BoundedTurns(n,items[1..]);
  }
}

lemma SupersededSilent(s: Budget, q: Note, p: Trigger, items: seq<Input>)
  requires s.wakes + s.left <= s.supplied && q.epoch < s.accepted
  ensures RunAll(s,items+[Post(q,p)]) == RunAll(s,items)
  decreases |items|
{
  if |items| > 0 {
    var next := RunOne(s,items[0]);
    if items[0].Post? { Notification(items[0].p,s.left); }
    assert (items+[Post(q,p)])[1..] == items[1..]+[Post(q,p)];
    SupersededSilent(next,q,p,items[1..]);
  }
}
