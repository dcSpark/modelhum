// Program IDs and local agent IDs are interned names. Zero means no
// binding. The search order is the order of keys in the local agent map.
datatype LocalAgent = Agent(name: nat, program: nat, reserved: bool)

function Rank(agent: LocalAgent, program: nat): nat
  requires program > 0
{
  if agent.program == program then 0
  else if agent.program != 0 then 3
  else if agent.name == program then 1
  else if !agent.reserved then 2
  else 3
}

function Choose(agents: seq<LocalAgent>, program: nat): nat
  requires program > 0
  ensures Choose(agents,program) <= |agents|
  decreases |agents|
{
  if |agents| == 0 then 0 else
    var tail := 1 + Choose(agents[1..],program);
    var best := if tail == |agents| then 3 else Rank(agents[tail],program);
    if Rank(agents[0],program) < 3 && Rank(agents[0],program) <= best then 0 else tail
}

lemma LocalSelection(agents: seq<LocalAgent>, program: nat) returns (choice: nat)
  requires program > 0
  ensures choice == Choose(agents,program)
  ensures choice == |agents| ==> forall x <- agents :: Rank(x,program) == 3
  ensures choice < |agents| ==> (Rank(agents[choice],program) < 3 &&
    (agents[choice].program == program || agents[choice].program == 0) &&
    (forall x <- agents :: Rank(agents[choice],program) <= Rank(x,program)))
  decreases |agents|
{
  choice := Choose(agents,program);
  if |agents| > 0 {
    var rest := agents[1..];
    var pos := LocalSelection(rest,program);
    if pos < |rest| {
      assert rest[pos] == agents[pos+1];
    }
    assert agents == [agents[0]] + rest;
    forall x | x in agents
      ensures choice == |agents| ==> Rank(x,program) == 3
      ensures choice < |agents| ==> Rank(agents[choice],program) <= Rank(x,program)
    {
      assert x == agents[0] || x in rest;
      assert Rank(x,program) <= 3;
    }
  }
}

predicate PersonView(marked: bool, harness: bool, json: bool, terminal: bool) {
  !marked && !harness && (json || terminal)
}

predicate CanPutAway(marked: bool, harness: bool) {
  !marked && !harness
}

lemma CallerIsolation(marked: bool, harness: bool, json: bool, terminal: bool)
  requires marked || harness
  ensures !PersonView(marked,harness,json,terminal)
  ensures !CanPutAway(marked,harness)
{}

lemma HeldMessage(t: Trace, i: nat, j: nat)
  requires Run(t) && i < j < |t| && t[i].Hold? && t[j].Display?
  requires t[i].p == t[j].side.self
  ensures t[j].letter.id != t[i].mid
{
  AtStep(t,j);
  assert t[..j][i] == t[i];
  assert t[i] in t[..j];
}

// A version and title are single lines. The remainder may contain any
// number of newlines, including none.
ghost function DirectText(version: Bytes, title: Bytes, body: Bytes): Bytes {
  version + [10] + (title + [10] + body)
}

lemma SplitFirst(x: Bytes, rest: Bytes, y: Bytes, other: Bytes)
  requires 10 !in x && 10 !in y && x + [10] + rest == y + [10] + other
  ensures x == y && rest == other
{
  var data := x + [10] + rest;
  assert data[|x|] == 10 && data[|y|] == 10;
  if |x| < |y| { assert y[|x|] == 10; assert 10 in y; }
  if |y| < |x| { assert x[|y|] == 10; assert 10 in x; }
  assert data[..|x|] == x == y;
  assert data[|x|+1..] == rest == other;
}

lemma PayloadUnique(v: Bytes, subject: Bytes, text: Bytes, w: Bytes, alternate: Bytes, contents: Bytes)
  requires 10 !in v && 10 !in w && 10 !in subject && 10 !in alternate
  requires DirectText(v,subject,text) == DirectText(w,alternate,contents)
  ensures v == w && subject == alternate && text == contents
{
  SplitFirst(v,subject+[10]+text,w,alternate+[10]+contents);
  SplitFirst(subject,text,alternate,contents);
}

lemma SameEmailAlone() returns (roster: map<End,Role>, guest: End)
  ensures FullRoom(true,1,roster) && guest in roster
  ensures !Genuine(guest.self) && guest.self.keys.box.Foreign?
{
  guest := End(Peer(At(1,2,1),Keys(Foreign(2),Foreign(2))),2);
  var own := End(Peer(At(1,1,1),Keys(Local(1),Local(1))),1);
  roster := map[own := Admin,guest := Member];
}

function ExplicitIndex(agents: seq<LocalAgent>, asked: nat): nat
  ensures ExplicitIndex(agents,asked) <= |agents|
  decreases |agents|
{
  if |agents| == 0 || agents[0].name == asked then 0
  else 1 + ExplicitIndex(agents[1..],asked)
}

lemma ExplicitChoice(agents: seq<LocalAgent>, asked: nat)
  ensures var i := ExplicitIndex(agents,asked);
    (i < |agents| ==> agents[i].name == asked) &&
    (i == |agents| ==> forall a <- agents :: a.name != asked)
  decreases |agents|
{
  if |agents| != 0 && agents[0].name != asked {
    ExplicitChoice(agents[1..],asked);
    var j := ExplicitIndex(agents[1..],asked);
    if j < |agents|-1 { assert agents[j+1] == agents[1..][j]; }
    assert agents == [agents[0]] + agents[1..];
  }
}

function ActAs(agents: seq<LocalAgent>, asked: nat, program: nat, administrative: bool): nat {
  if asked != 0 then ExplicitIndex(agents,asked) else
  var local := if program != 0 then Choose(agents,program) else if |agents| == 1 then 0 else |agents|;
  if administrative && local == |agents| then 0 else local
}

lemma AgentAuthority(agents: seq<LocalAgent>, asked: nat, program: nat, administrative: bool)
  ensures var i := ActAs(agents,asked,program,administrative);
    i <= |agents| &&
    (asked != 0 && i < |agents| ==> agents[i].name == asked) &&
    (asked != 0 && i == |agents| ==> forall a <- agents :: a.name != asked) &&
    (asked == 0 && !administrative && program == 0 && i < |agents| ==> |agents| == 1) &&
    (asked == 0 && !administrative && program > 0 && i < |agents| ==>
      (agents[i].program == program || agents[i].program == 0) && Rank(agents[i],program) < 3) &&
    (asked == 0 && administrative && |agents| > 0 ==> i < |agents|)
{
  if asked != 0 { ExplicitChoice(agents,asked); }
  else if program != 0 { var i := LocalSelection(agents,program); }
}
