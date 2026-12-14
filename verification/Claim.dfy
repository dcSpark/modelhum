// A worker owns one acquisition token during the read-modify-write in
// changeInvites. The claim transition checks the value read by that worker.
// There is no second test of the journal's spent bit at commit.
datatype PairingState = State(lock: Mutex, journal: Journal)
datatype Operation = FileStep(action: LockAction) | Persist(write: Write)

ghost predicate Aligned(s: PairingState) {
  Exclusive(s.lock) && Durable(s.journal) &&
  (s.journal.spent <==> |s.lock.commits| > 0)
}

ghost predicate Allowed(s: PairingState, op: Operation, ticket: nat) {
  match op
    case FileStep(a) => !a.Consume?
    case Persist(w) =>
      if w.Claim? then
        w.job.worker in s.lock.loaded && !s.journal.reset &&
        w.job.worker !in s.journal.stopped && w.job.approval.req.ticket == ticket &&
        Run(w.history) && PacketStep(w.history,PinBeforeSend(w.job.approval),w.wire)
      else Writable(s.journal,w,ticket) &&
           ((w.AbortLine? || w.DeviceReset?) ==> s.lock.inside == {})
}

ghost function ApplyOp(s: PairingState, op: Operation): PairingState {
  match op
    case FileStep(a) => State(Advance(s.lock,a),s.journal)
    case Persist(w) =>
      var l := if w.Claim? then Advance(s.lock,Consume(w.job.worker))
               else if (w.AbortLine? || w.DeviceReset?) && !s.journal.spent then s.lock.(commits := [0])
               else s.lock;
      State(l,Commit(s.journal,w))
}

lemma Linearize(s: PairingState, op: Operation, ticket: nat)
  requires Aligned(s) && Allowed(s,op,ticket)
  ensures Aligned(ApplyOp(s,op))
  ensures op.Persist? ==> Writable(s.journal,op.write,ticket)
  ensures op.Persist? && op.write.Claim? ==> !s.journal.spent && ApplyOp(s,op).journal.spent
  ensures op.Persist? && op.write.SendApproval? ==> op.write.job in s.journal.saved
  ensures s.journal.spent ==> ApplyOp(s,op).journal.spent
{
  if op.FileStep? {
    LockStep(s.lock,op.action);
    assert Advance(s.lock,op.action).commits == s.lock.commits;
  } else {
    var w := op.write;
    if w.Claim? {
      assert |s.lock.commits| == 0;
      LockStep(s.lock,Consume(w.job.worker));
    } else if w.AbortLine? || w.DeviceReset? {
      assert s.lock.loaded == {};
    }
    assert Writable(s.journal,w,ticket);
    CommitPreserves(s.journal,w,ticket);
  }
}

opaque ghost function Replay(ops: seq<Operation>, n: nat): PairingState
  requires n <= |ops|
  decreases n
{
  if n == 0 then State(Idle(),Initial()) else ApplyOp(Replay(ops,n-1),ops[n-1])
}

opaque ghost predicate Admitted(ops: seq<Operation>, ticket: nat) {
  forall i: nat :: i < |ops| ==> Allowed(Replay(ops,i),ops[i],ticket)
}

lemma SingleUse(ops: seq<Operation>, ticket: nat, n: nat)
  requires Admitted(ops,ticket) && n <= |ops|
  ensures Aligned(Replay(ops,n))
  ensures |Replay(ops,n).journal.sent| <= 1
  ensures |Replay(ops,n).lock.inside| <= 1
  decreases n
{
  reveal Replay(), Admitted();
  if n == 0 {
    assert Replay(ops,n) == State(Idle(),Initial());
  } else {
    SingleUse(ops,ticket,n-1);
    var prev := Replay(ops,n-1);
    assert Allowed(prev,ops[n-1],ticket);
    Linearize(prev,ops[n-1],ticket);
    assert Replay(ops,n) == ApplyOp(prev,ops[n-1]);
  }
  var l := Replay(ops,n).lock;
  if l.inside != {} {
    var k :| k in l.inside;
    assert l.inside == {k};
  }
}
