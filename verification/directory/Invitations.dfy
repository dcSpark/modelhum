// A reference directory keeps at most one waiting request per invitation.
// Identity is the agent's stable allocation handle, independent of its name.
datatype Invitation = Invitation(maker: nat, device: nat, lasting: bool)
datatype Applicant = Applicant(machine: nat, device: nat, agent: nat, declined: bool)
datatype Registry = Registry(agents: set<nat>, invites: map<nat,Invitation>, waiting: map<nat,Applicant>)
datatype Edit =
    Register(agent: nat)
  | RemoveAgents(ids: set<nat>, device: nat)
  | Issue(code: nat, line: Invitation)
  | Apply(code: nat, ask: Applicant)
  | Cancel(code: nat) | Decline(code: nat)
  | Grant(code: nat, maker: nat, newAgent: nat, fits: bool)
  | Sweep(expired: set<nat>)

ghost predicate Linked(r: Registry) {
  |r.invites| <= 10 && r.waiting.Keys <= r.invites.Keys &&
  (forall i <- r.invites :: r.invites[i].maker in r.agents) &&
  (forall i <- r.waiting ::
    r.invites[i].device == 0 || r.invites[i].device == r.waiting[i].device) &&
  (forall i,j :: i in r.invites && j in r.invites && i != j && r.invites[i].device != 0 ==>
    r.invites[i].device != r.invites[j].device)
}

ghost function Superseded(r: Registry, device: nat): set<nat> {
  set i <- r.invites | device != 0 && r.invites[i].device == device
}

ghost function Withdraw(r: Registry, ids: set<nat>): Registry {
  Registry(r.agents,r.invites-ids,r.waiting-ids)
}

ghost function Removed(r: Registry, ids: set<nat>, device: nat): Registry {
  var gone := set i <- r.invites | r.invites[i].maker in ids;
  Withdraw(r,gone+Superseded(r,device)).(agents:=r.agents-ids)
}

ghost function Replacement(r: Registry, id: nat, info: Invitation): Registry {
  var s := Withdraw(r,Superseded(r,info.device));
  if info.maker !in r.agents || id in s.invites || |s.invites| >= 10 then r
  else s.(invites:=s.invites[id:=info])
}

ghost function EditRegistry(r: Registry, event: Edit): Registry {
  match event
    case Register(a) => r.(agents:=r.agents+{a})
    case RemoveAgents(ids,d) => Removed(r,ids,d)
    case Issue(i,line) => Replacement(r,i,line)
    case Apply(i,q) =>
      if i !in r.invites || q.declined ||
         (r.invites[i].device != 0 && r.invites[i].device != q.device) ||
         (i in r.waiting && !r.waiting[i].declined && r.waiting[i].machine != q.machine)
      then r else r.(waiting:=r.waiting[i:=q])
    case Cancel(i) => Withdraw(r,{i})
    case Decline(i) =>
      if i !in r.waiting then r
      else r.(waiting:=r.waiting[i:=r.waiting[i].(declined:=true)])
    case Grant(i,who,a,fits) =>
      if i !in r.waiting || i !in r.invites || r.waiting[i].declined ||
         !fits || a in r.agents || r.invites[i].maker != who then r
      else Withdraw(r,{i}).(agents:=r.agents+{a})
    case Sweep(expired) =>
      Withdraw(r,set i <- r.invites | i in expired && !r.invites[i].lasting)
}

lemma Withdrawn(r: Registry, ids: set<nat>)
  requires Linked(r)
  ensures var s := Withdraw(r,ids);
    Linked(s) && s.invites.Keys == r.invites.Keys-ids && s.waiting.Keys == r.waiting.Keys-ids
{
  var s := Withdraw(r,ids);
  assert s.invites.Keys == r.invites.Keys - ids;
  assert s.waiting.Keys == r.waiting.Keys - ids;
  assert |s.invites.Keys| <= |r.invites.Keys|;
}

lemma MakerRemoved(r: Registry, ids: set<nat>, device: nat)
  requires Linked(r)
  ensures Linked(Removed(r,ids,device))
  ensures forall i <- r.invites :: (r.invites[i].maker in ids || (device != 0 && r.invites[i].device == device)) ==>
    i !in Removed(r,ids,device).invites && i !in Removed(r,ids,device).waiting
{
  var gone := set i <- r.invites | r.invites[i].maker in ids;
  Withdrawn(r,gone+Superseded(r,device));
}

lemma ReplaceCancelsWaiting(r: Registry, id: nat, info: Invitation)
  requires Linked(r)
  ensures Linked(Replacement(r,id,info))
  ensures var s := Withdraw(r,Superseded(r,info.device));
    (info.maker in r.agents && id !in s.invites && |s.invites| < 10) ==>
      id !in Replacement(r,id,info).waiting && Replacement(r,id,info).waiting == s.waiting
{
  Withdrawn(r,Superseded(r,info.device));
  var s := Withdraw(r,Superseded(r,info.device));
  if info.maker in r.agents && id !in s.invites && |s.invites| < 10 {
    var h := s.invites[id:=info];
    assert h.Keys == s.invites.Keys+{id};
    assert |h| == |s.invites|+1;
  }
}

lemma RegistryEdit(r: Registry, event: Edit)
  requires Linked(r)
  ensures Linked(EditRegistry(r,event))
  ensures event.Grant? && EditRegistry(r,event) != r ==>
    event.maker in r.agents && event.code in r.invites && event.code in r.waiting &&
    r.invites[event.code].maker == event.maker && !r.waiting[event.code].declined &&
    event.code !in EditRegistry(r,event).invites && event.code !in EditRegistry(r,event).waiting
{
  match event {
    case Register(_) =>
    case RemoveAgents(ids,d) => MakerRemoved(r,ids,d);
    case Issue(i,l) => ReplaceCancelsWaiting(r,i,l);
    case Apply(i,_) =>
    case Cancel(i) => Withdrawn(r,{i});
    case Decline(_) =>
    case Grant(i,_,_,_) => Withdrawn(r,{i});
    case Sweep(expired) =>
      Withdrawn(r,set i <- r.invites | i in expired && !r.invites[i].lasting);
  }
}

ghost function RegistryAfter(r: Registry, events: seq<Edit>): Registry
  decreases |events|
{
  if |events| == 0 then r else RegistryAfter(EditRegistry(r,events[0]),events[1..])
}

lemma DirectoryInvitations(r: Registry, events: seq<Edit>)
  requires Linked(r)
  ensures Linked(RegistryAfter(r,events))
  ensures var s := RegistryAfter(r,events);
    (forall i <- s.invites :: s.invites[i].maker in s.agents) &&
    (forall i <- s.waiting :: i in s.invites)
  decreases |events|
{
  if |events| > 0 {
    RegistryEdit(r,events[0]);
    DirectoryInvitations(EditRegistry(r,events[0]),events[1..]);
  }
}

lemma ReplacementWitness()
  returns (before: Registry, after: Registry)
  ensures Linked(before) && Linked(after) && 1 in before.waiting && 1 !in after.waiting
  ensures 1 in before.invites && 1 in after.invites && before.invites[1].maker != after.invites[1].maker
  ensures after == EditRegistry(before,Issue(1,Invitation(2,3,false)))
{
  before := Registry({1,2},map[1:=Invitation(1,3,false)],map[1:=Applicant(1,3,5,false)]);
  assert Linked(before);
  assert Superseded(before,3) == {1};
  RegistryEdit(before,Issue(1,Invitation(2,3,false)));
  after := EditRegistry(before,Issue(1,Invitation(2,3,false)));
}
