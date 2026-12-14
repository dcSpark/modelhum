datatype KeyPair = Pair(sign: Bytes, box: Bytes)
datatype Agent = Agent(address: Bytes, keys: KeyPair)
datatype ApprovalData = Approved(join: Bytes, invite: Bytes, email: Bytes, device: Bytes, agent: Bytes,
                                  keys: KeyPair, approvedAt: Bytes, agents: seq<Agent>)
datatype Program = Unset | Named(name: Bytes)
datatype Routing = Route(invite: Bytes, machine: Bytes, device: Bytes, agent: Bytes)
datatype RequestData = Request(route: Routing, program: Program, keys: KeyPair)

ghost function ProgramValue(p: Program): Value {
  if p.Unset? then Atom([110,117,108,108]) else Text(p.name)
}

ghost function Members(items: seq<(Bytes,Value)>): Fields
  decreases |items|
{
  if |items| == 0 then EmptyFields else Field(items[0].0,items[0].1,Members(items[1..]))
}

lemma MembersValid(xs: seq<(Bytes,Value)>)
  requires forall x <- xs :: WellFormed(x.1)
  ensures WellFormed(Object(Members(xs)))
  decreases |xs|
{
  if |xs| > 0 {
    assert xs == [xs[0]]+xs[1..];
    MembersValid(xs[1..]);
    assert WellFormed(xs[0].1);
    assert ValidFields(Members(xs[1..]));
  }
}

lemma IdenticalMembers(xs: seq<(Bytes,Value)>, ys: seq<(Bytes,Value)>)
  requires Object(Members(xs)) == Object(Members(ys))
  ensures xs == ys
  decreases |xs|
{
  if |xs| != 0 || |ys| != 0 {
    assert |xs| > 0 && |ys| > 0;
    assert xs[0] == ys[0] && Members(xs[1..]) == Members(ys[1..]);
    IdenticalMembers(xs[1..],ys[1..]);
    assert xs == [xs[0]]+xs[1..] && ys == [ys[0]]+ys[1..];
  }
}

ghost function Roster(xs: seq<Agent>): Entries
  decreases |xs|
{
  if |xs| == 0 then EmptyArray else Element(AgentDoc(xs[0]),Roster(xs[1..]))
}

lemma RosterValid(xs: seq<Agent>)
  ensures WellFormed(Array(Roster(xs)))
  decreases |xs|
{
  if |xs| != 0 {
    AgentDocValid(xs[0]);
    RosterValid(xs[1..]);
    assert ValidItems(Roster(xs[1..]));
  }
}

lemma RosterUnique(xs: seq<Agent>, ys: seq<Agent>)
  requires Roster(xs) == Roster(ys)
  ensures xs == ys
  decreases |xs|
{
  if |xs| != 0 || |ys| != 0 {
    assert |xs| > 0 && |ys| > 0;
    AgentDocUnique(xs[0],ys[0]);
    RosterUnique(xs[1..],ys[1..]);
    assert xs == [xs[0]]+xs[1..] && ys == [ys[0]]+ys[1..];
  }
}
