// One account ID, never reassigned. The four counts exclude tombstone
// notifications to peers. A caller's timeout does not end its copy call.
datatype Rows = Rows(routes: nat, messages: nat, rooms: nat, deliveries: nat)
datatype MailboxState = MailboxState(listed: bool, copied: bool, copying: set<nat>, used: set<nat>, rows: Rows)
datatype MailboxOp =
  BeginCopy(call: nat) | DeadlinePassed(call: nat) | Settled(call: nat, applied: bool)
  | DeleteAccount(person: bool) | WriteRows(rows: Rows) | ForgetBatch

function Total(r: Rows): nat { r.routes+r.messages+r.rooms+r.deliveries }
function Left(n: nat): nat { if n > 500 then n-500 else 0 }
opaque function Batch(r: Rows): Rows { Rows(Left(r.routes),Left(r.messages),Left(r.rooms),Left(r.deliveries)) }

predicate Ready(s: MailboxState) { !s.listed && s.copying == {} }
predicate ClosedForWrites(s: MailboxState) { Ready(s) && !s.copied }
predicate Cleared(s: MailboxState) { ClosedForWrites(s) && Total(s.rows) == 0 }
predicate ReportsDone(s: MailboxState) { Ready(s) && Total(s.rows) == 0 }

function MailboxAfter(s: MailboxState, op: MailboxOp): MailboxState {
  match op
    case BeginCopy(id) =>
      if s.listed && id !in s.used then s.(copying:=s.copying+{id},used:=s.used+{id}) else s
    case DeadlinePassed(_) => s
    case Settled(id,applied) =>
      if id in s.copying then s.(copying:=s.copying-{id},copied:=s.copied || applied) else s
    case DeleteAccount(person) => if person then s.(listed:=false) else s
    case WriteRows(r) => if s.copied then s.(rows:=r) else s
    case ForgetBatch => if Ready(s) then s.(copied:=false,rows:=Batch(s.rows)) else s
}

opaque function Interleave(s: MailboxState, ops: seq<MailboxOp>): MailboxState
  decreases |ops|
{
  if |ops| == 0 then s else Interleave(MailboxAfter(s,ops[0]),ops[1..])
}

lemma NextOp(s: MailboxState, op: MailboxOp, rest: seq<MailboxOp>)
  ensures Interleave(s,[op]+rest) == Interleave(MailboxAfter(s,op),rest)
  ensures Interleave(s,[]) == s
{
  reveal Interleave();
  assert ([op]+rest)[1..] == rest;
}

lemma DrainStep(s: MailboxState)
  requires Ready(s)
  ensures MailboxAfter(s,ForgetBatch) == s.(copied:=false,rows:=Batch(s.rows))
  ensures ClosedForWrites(MailboxAfter(s,ForgetBatch))
  ensures ReportsDone(s) ==> Cleared(MailboxAfter(s,ForgetBatch))
  ensures !ReportsDone(s) ==> Total(MailboxAfter(s,ForgetBatch).rows) < Total(s.rows)
{
  BatchSize(s.rows);
}

lemma CopyBarrier(s: MailboxState, id: nat)
  requires id in s.copying
  ensures MailboxAfter(s,DeadlinePassed(id)) == s
  ensures MailboxAfter(MailboxAfter(s,DeleteAccount(true)),ForgetBatch) == MailboxAfter(s,DeleteAccount(true))
  ensures MailboxAfter(MailboxAfter(s,DeleteAccount(true)),Settled(id,true)).copied
{}

lemma BatchSize(r: Rows)
  ensures Total(r) > 0 ==> Total(Batch(r)) < Total(r)
  ensures Total(r) == 0 ==> Batch(r) == r
  ensures Total(Batch(r)) <= Total(r) <= Total(Batch(r))+2000
{ reveal Batch(); }

lemma Withdrawn(s: MailboxState, op: MailboxOp)
  ensures !s.listed ==> (!MailboxAfter(s,op).listed && MailboxAfter(s,op).copying <= s.copying)
  ensures !MailboxAfter(s,DeleteAccount(true)).listed
  ensures MailboxAfter(s,DeleteAccount(false)) == s
{
  if op.Settled? { assert s.copying-{op.call} <= s.copying; }
}

lemma AfterErase(s: MailboxState, op: MailboxOp)
  requires ClosedForWrites(s) && !op.ForgetBatch?
  ensures MailboxAfter(s,op) == s
{
  if op.Settled? { assert op.call !in s.copying; }
}

lemma RemovalStep(s: MailboxState, op: MailboxOp)
  requires ClosedForWrites(s)
  ensures ClosedForWrites(MailboxAfter(s,op))
  ensures Total(MailboxAfter(s,op).rows) <= Total(s.rows)
  ensures Cleared(s) ==> MailboxAfter(s,op) == s
{
  if op.ForgetBatch? {
    DrainStep(s);
    BatchSize(s.rows);
  } else { AfterErase(s,op); }
}

lemma NoMailboxRevival(s: MailboxState, ops: seq<MailboxOp>)
  requires ClosedForWrites(s)
  ensures ClosedForWrites(Interleave(s,ops)) && Total(Interleave(s,ops).rows) <= Total(s.rows)
  ensures Cleared(s) ==> Interleave(s,ops) == s
  decreases |ops|
{
  if |ops| == 0 { reveal Interleave(); }
  else {
    assert ops == [ops[0]]+ops[1..];
    NextOp(s,ops[0],ops[1..]);
    RemovalStep(s,ops[0]);
    NoMailboxRevival(MailboxAfter(s,ops[0]),ops[1..]);
  }
}

opaque function AfterRounds(s: MailboxState, batches: nat): MailboxState
  decreases batches
{
  if batches == 0 then s else AfterRounds(MailboxAfter(s,ForgetBatch),batches-1)
}

lemma RoundCount(s: MailboxState, n: nat)
  ensures AfterRounds(s,0) == s
  ensures AfterRounds(s,n+1) == AfterRounds(MailboxAfter(s,ForgetBatch),n)
{ reveal AfterRounds(); }

lemma RoundsUntilDone(s: MailboxState) returns (n: nat)
  requires Ready(s)
  ensures n <= Total(s.rows) && ReportsDone(AfterRounds(s,n))
  decreases Total(s.rows)
{
  if Total(s.rows) == 0 {
    RoundCount(s,0);
    n := 0;
  } else {
    DrainStep(s);
    var next := MailboxAfter(s,ForgetBatch);
    assert Ready(next) && Total(next.rows) < Total(s.rows);
    var rest := RoundsUntilDone(next);
    RoundCount(s,rest);
    n := rest+1;
  }
}

lemma FinishRemoval(s: MailboxState) returns (batches: nat)
  requires Ready(s)
  ensures batches <= Total(s.rows)
  ensures ReportsDone(AfterRounds(s,batches))
  ensures Cleared(MailboxAfter(AfterRounds(s,batches),ForgetBatch))
{
  batches := RoundsUntilDone(s);
  DrainStep(AfterRounds(s,batches));
}

lemma AcknowledgedDeletion(s: MailboxState, after: seq<MailboxOp>)
  requires ReportsDone(s)
  ensures Cleared(Interleave(MailboxAfter(s,ForgetBatch),after))
  ensures !Interleave(MailboxAfter(s,ForgetBatch),after).copied
{
  DrainStep(s);
  NoMailboxRevival(MailboxAfter(s,ForgetBatch),after);
}

lemma LateWrite() returns (s: MailboxState)
  ensures Ready(s) && s.copied && s.rows == Rows(1,1000,1,1)
{
  var base := MailboxState(true,false,{},{},Rows(0,0,0,0));
  var sending := MailboxAfter(base,BeginCopy(1));
  assert sending.copying == {1};
  CopyBarrier(sending,1);
  var expired := MailboxAfter(sending,DeadlinePassed(1));
  var deleted := MailboxAfter(expired,DeleteAccount(true));
  var received := MailboxAfter(deleted,Settled(1,true));
  assert received.copying == {} && received.copied && !received.listed;
  s := MailboxAfter(received,WriteRows(Rows(1,1000,1,1)));
}

lemma DelayedCopyExample() returns (s: MailboxState)
  ensures Ready(s) && s.copied && Total(s.rows) == 1003
  ensures !ReportsDone(s) && !ReportsDone(AfterRounds(s,1)) && ReportsDone(AfterRounds(s,2))
  ensures Cleared(AfterRounds(s,3))
{
  reveal Batch();
  reveal AfterRounds();
  s := LateWrite();
  var first := MailboxAfter(s,ForgetBatch);
  DrainStep(s);
  assert first.rows == Rows(0,500,0,0);
  assert AfterRounds(s,1) == AfterRounds(first,0) == first;
  DrainStep(first);
  var second := MailboxAfter(first,ForgetBatch);
  assert second.rows == Rows(0,0,0,0) && ReportsDone(second);
  assert AfterRounds(first,1) == AfterRounds(second,0) == second;
  assert AfterRounds(s,2) == AfterRounds(first,1);
  DrainStep(second);
  var third := MailboxAfter(second,ForgetBatch);
  assert AfterRounds(second,1) == AfterRounds(third,0) == third;
  assert AfterRounds(s,3) == AfterRounds(first,2) == AfterRounds(second,1);
}
