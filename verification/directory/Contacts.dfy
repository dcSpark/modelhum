// Project the directory onto two distinct email addresses. An outgoing
// request can be addressed to an email with no account yet. Account IDs
// change on re-registration. The rate counter spans all destinations.
datatype Party = Alice | Bob
datatype ContactState = ContactState(active: map<Party,nat>, retired: set<nat>, pending: set<Party>, connected: bool)
datatype ContactAction =
    CreateAccount(who: Party, account: nat) | DeleteAccount(who: Party, person: bool)
  | RequestContact(who: Party, recent: nat) | Respond(who: Party, accept: bool)
  | Disconnect(who: Party) | Inspect(who: Party)
datatype ContactReply = Self | Existing | Mutual | Duplicate | Limited | Pending

function Other(p: Party): Party { if p == Alice then Bob else Alice }

function ContactDecision(self: bool, peer: bool, existing: bool, reverse: bool, repeat: bool, recent: nat): ContactReply {
  if self then Self
  else if peer && existing then Existing
  else if peer && reverse then Mutual
  else if repeat then Duplicate
  else if recent >= 20 then Limited else Pending
}

function EmptyContacts(): ContactState { ContactState(map[],{},{},false) }

predicate Proper(s: ContactState) {
  s.active.Values !! s.retired &&
  (Alice in s.active && Bob in s.active ==> s.active[Alice] != s.active[Bob]) &&
  s.pending <= s.active.Keys && |s.pending| <= 1 &&
  (s.connected ==> Alice in s.active && Bob in s.active && s.pending == {})
}

function CanList(s: ContactState, caller: Party, owner: Party): bool {
  caller in s.active && owner in s.active && (caller == owner || s.connected)
}

function ContactNext(s: ContactState, op: ContactAction): ContactState {
  var p := op.who;
  var q := Other(p);
  var a := s.active;
  if op.CreateAccount? then
    if p in a || op.account in a.Values + s.retired then s else s.(active:=a[p:=op.account])
  else if p !in a then s
  else if op.DeleteAccount? then
    if op.person then ContactState(a-{p},s.retired+{a[p]},{},false) else s
  else if op.Disconnect? then s.(connected:=false)
  else if op.Respond? then
    if q in a && q in s.pending then s.(pending:={},connected:=op.accept) else s
  else if op.RequestContact? then
    var answer := ContactDecision(false,q in a,s.connected,q in s.pending,p in s.pending,op.recent);
    if answer.Mutual? then s.(pending:={},connected:=true)
    else if answer.Pending? then s.(pending:={p})
    else s
  else s
}

predicate Consents(s: ContactState, p: Party) {
  s.connected || p in s.pending
}

predicate Endorses(op: ContactAction, p: Party) {
  op.who == p && (op.RequestContact? || (op.Respond? && op.accept))
}

lemma ContactStep(s: ContactState, op: ContactAction, p: Party)
  requires Proper(s)
  ensures Proper(ContactNext(s,op))
  ensures s.retired <= ContactNext(s,op).retired
  ensures var y := ContactNext(s,op);
    Consents(y,p) ==> (p in s.active && p in y.active && s.active[p] == y.active[p] &&
      (Consents(s,p) || Endorses(op,p)))
  ensures var y := ContactNext(s,op);
    !s.connected && y.connected ==> Other(op.who) in s.pending && Endorses(op,op.who)
  ensures op.Respond? && Other(op.who) !in s.pending ==> ContactNext(s,op) == s
  ensures op.RequestContact? && op.who in s.pending ==> ContactNext(s,op) == s
  ensures op.DeleteAccount? && op.person && op.who in s.active ==>
    !ContactNext(s,op).connected && ContactNext(s,op).pending == {} &&
    s.active[op.who] in ContactNext(s,op).retired
  ensures op.DeleteAccount? && !op.person ==> ContactNext(s,op) == s
{
  var q := Other(op.who);
  assert p == op.who || p == q;
  if q in s.pending && op.who in s.pending {
    assert |s.pending| == |s.pending-{q}|+1;
    assert s.pending-{q} == {};
    assert op.who in s.pending-{q};
    assert false;
  }
  if op.RequestContact? && op.who in s.pending {
    assert op.who in s.active && !s.connected && q !in s.pending;
    assert ContactDecision(false,q in s.active,s.connected,q in s.pending,true,op.recent) == Duplicate;
    assert ContactNext(s,op) == s;
  }
  if op.CreateAccount? && op.who !in s.active && op.account !in s.active.Values + s.retired {
    var next := s.active[op.who:=op.account];
    forall key <- next.Values
      ensures key in s.active.Values || key == op.account
    {
      var v :| v in next && next[v] == key;
      if v != op.who { assert v in s.active && key == s.active[v]; }
    }
    assert next.Values !! s.retired;
  } else if op.DeleteAccount? && op.who in s.active {
    assert (s.active-{op.who}).Values <= s.active.Values;
    if q in s.active { assert s.active[q] != s.active[op.who]; }
    forall r <- (s.active-{op.who}).Keys ensures r == q { assert r != op.who; }
    if s.active[op.who] in (s.active-{op.who}).Values {
      var r :| r in s.active-{op.who} && (s.active-{op.who})[r] == s.active[op.who];
      assert r == q;
    }
  }
}

function Relations(ops: seq<ContactAction>, count: nat): ContactState
  requires count <= |ops|
  decreases count
{
  if count == 0 then EmptyContacts() else ContactNext(Relations(ops,count-1),ops[count-1])
}

lemma ContactHistory(ops: seq<ContactAction>, count: nat)
  requires count <= |ops|
  ensures Proper(Relations(ops,count))
  decreases count
{
  if count > 0 {
    ContactHistory(ops,count-1);
    ContactStep(Relations(ops,count-1),ops[count-1],Alice);
  }
}

lemma ContactSource(ops: seq<ContactAction>, count: nat, p: Party) returns (i: nat)
  requires count <= |ops| && Consents(Relations(ops,count),p)
  ensures i < count && Endorses(ops[i],p)
  ensures p in Relations(ops,count).active
  ensures forall n: nat :: (i <= n <= count) ==>
    p in Relations(ops,n).active && Relations(ops,n).active[p] == Relations(ops,count).active[p] &&
    (n > i ==> Consents(Relations(ops,n),p))
  decreases count
{
  assert count > 0;
  var j := count-1;
  var s := Relations(ops,j);
  ContactHistory(ops,j);
  ContactStep(s,ops[j],p);
  if Consents(s,p) { i := ContactSource(ops,j,p); }
  else { i := j; }
}

lemma BothAgreed(ops: seq<ContactAction>, p: Party) returns (i: nat, j: nat)
  requires CanList(Relations(ops,|ops|),p,Other(p))
  ensures i < |ops| && j < |ops| && i != j && Endorses(ops[i],p) && Endorses(ops[j],Other(p))
  ensures CanList(Relations(ops,|ops|),Other(p),p)
  ensures forall n: nat :: i < n <= |ops| ==> Consents(Relations(ops,n),p)
  ensures forall n: nat :: j < n <= |ops| ==> Consents(Relations(ops,n),Other(p))
{
  i := ContactSource(ops,|ops|,p);
  j := ContactSource(ops,|ops|,Other(p));
}

lemma RetiredAccount(ops: seq<ContactAction>, i: nat)
  requires i < |ops| && ops[i].DeleteAccount? && ops[i].person && ops[i].who in Relations(ops,i).active
  ensures !Relations(ops,i+1).connected && Relations(ops,i+1).pending == {}
  ensures Relations(ops,i).active[ops[i].who] !in Relations(ops,|ops|).active.Values
{
  ContactHistory(ops,i);
  ContactStep(Relations(ops,i),ops[i],Alice);
  var id := Relations(ops,i).active[ops[i].who];
  var j := i+1;
  while j < |ops|
    invariant i < j <= |ops| && Proper(Relations(ops,j)) && id in Relations(ops,j).retired
  {
    ContactStep(Relations(ops,j),ops[j],Alice);
    j := j+1;
  }
}

lemma LaterSignup()
  returns (s: ContactState)
  ensures Proper(s) && !s.connected && s.pending == {Alice} && Bob in s.active
  ensures !CanList(s,Alice,Bob) && ContactNext(s,Respond(Bob,true)).connected
  ensures ContactNext(s,RequestContact(Bob,20)).connected
  ensures !ContactNext(s,Respond(Bob,false)).connected && ContactNext(s,Respond(Bob,false)).pending == {}
  ensures !ContactNext(ContactNext(s,Respond(Bob,true)),Disconnect(Alice)).connected
  ensures !ContactNext(ContactNext(s,Respond(Bob,true)),Disconnect(Bob)).connected
{
  var one := ContactNext(EmptyContacts(),CreateAccount(Alice,10));
  var asked := ContactNext(one,RequestContact(Alice,0));
  assert asked.pending == {Alice} && Bob !in asked.active;
  s := ContactNext(asked,CreateAccount(Bob,11));
}
