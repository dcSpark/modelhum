// Project a process schedule onto the writes for one invitation. The proof
// recovers the earlier writes from the resulting files, including after
// unrelated work, interruptions and contention.
ghost predicate Saved(j: Journal, job: Job, sender: bool) {
  if sender then job in j.saved else job in j.rosters
}

ghost function SaveAction(job: Job, sender: bool): Operation {
  Persist(if sender then SavePeer(job) else SaveRoster(job))
}

lemma PriorWrite(ops: seq<Operation>, n: nat, job: Job, sender: bool) returns (i: nat)
  requires n <= |ops| && Saved(Replay(ops,n).journal,job,sender)
  ensures i < n && ops[i] == SaveAction(job,sender)
  decreases n
{
  reveal Replay();
  if n == 0 {
    assert Replay(ops,0).journal == Initial();
    assert false;
  }
  i := n-1;
  var s := Replay(ops,i);
  var op := ops[i];
  assert Replay(ops,n) == ApplyOp(s,op);
  if op != SaveAction(job,sender) {
    assert Saved(s.journal,job,sender);
    i := PriorWrite(ops,n-1,job,sender);
  }
}

lemma PublicationOrder(ops: seq<Operation>, ticket: nat, send: nat, owner: Job) returns (i: nat)
  requires Admitted(ops,ticket) && send < |ops| && ops[send] == Persist(SendApproval(owner))
  ensures i < send && ops[i] == Persist(SavePeer(owner))
  ensures Replay(ops,send).journal.spent
{
  reveal Admitted();
  SingleUse(ops,ticket,send);
  var s := Replay(ops,send);
  assert Allowed(s,ops[send],ticket);
  Linearize(s,ops[send],ticket);
  assert owner in s.journal.claimed;
  i := PriorWrite(ops,send,owner,true);
}

lemma InstallationOrder(ops: seq<Operation>, ticket: nat, done: nat, joiner: Job) returns (i: nat)
  requires Admitted(ops,ticket) && done < |ops| && ops[done] == Persist(Enroll(joiner))
  ensures i < done && ops[i] == Persist(SaveRoster(joiner))
{
  reveal Admitted();
  SingleUse(ops,ticket,done);
  var s := Replay(ops,done);
  assert Allowed(s,ops[done],ticket);
  Linearize(s,ops[done],ticket);
  i := PriorWrite(ops,done,joiner,false);
}

ghost predicate Corresponds(ops: seq<Operation>, a: Approval, send: nat, done: nat) {
  send < done < |ops| &&
  (exists p: Job :: p.approval == a && ops[send] == Persist(SendApproval(p))) &&
  (exists q: Job :: q.approval == a && ops[done] == Persist(Enroll(q)))
}

lemma DurableOrder(ops: seq<Operation>, a: Approval, send: nat, done: nat) returns (pin: nat, roster: nat)
  requires Admitted(ops,a.req.ticket) && Corresponds(ops,a,send,done)
  ensures pin < send && roster < done
  ensures ops[pin].Persist? && ops[pin].write.SavePeer? && ops[pin].write.job.approval == a
  ensures ops[roster].Persist? && ops[roster].write.SaveRoster? && ops[roster].write.job.approval == a
  ensures Replay(ops,send).journal.spent && |Replay(ops,|ops|).journal.sent| <= 1
{
  var p: Job :| p.approval == a && ops[send] == Persist(SendApproval(p));
  var q: Job :| q.approval == a && ops[done] == Persist(Enroll(q));
  pin := PublicationOrder(ops,a.req.ticket,send,p);
  roster := InstallationOrder(ops,a.req.ticket,done,q);
  SingleUse(ops,a.req.ticket,|ops|);
}

lemma PairedTransport(t: Trace, packets: seq<Recipe>, i: nat, a: Approval, r: Recipe,
                      ops: seq<Operation>, send: nat, done: nat) returns (pin: nat, roster: nat)
  requires PacketRun(t,packets) && i < |t| && t[i].Send? && Finish(a) in t[..i]
  requires (t[i].letter.from == a.req.newcomer && t[i].letter.dest in a.own) ||
           (t[i].letter.from == a.signer && t[i].letter.dest == a.req.newcomer)
  requires Admitted(ops,a.req.ticket) && Corresponds(ops,a,send,done)
  ensures Genuine(a.req.newcomer) && Genuine(a.signer) && a.signer in a.own
  ensures Consent(a) in t[..i] && Issued(t[..i],a.req)
  ensures Learn(t,r) != Content(i) && Learn(t,r) != Secret(a.req.ticket)
  ensures pin < send && roster < done
  ensures ops[pin].Persist? && ops[pin].write.SavePeer? && ops[pin].write.job.approval == a
  ensures ops[roster].Persist? && ops[roster].write.SaveRoster? && ops[roster].write.job.approval == a
  ensures Replay(ops,send).journal.spent && |Replay(ops,|ops|).journal.sent| <= 1
{
  RefineHistory(t,packets,|t|);
  assert t[..|t|] == t;
  NoDerivation(t,r,Secret(a.req.ticket));
  Prefix(t,i);
  MutualAuthentication(t[..i],a);
  PairedMessage(t,i,a,r);
  pin,roster := DurableOrder(ops,a,send,done);
}

lemma SamePrefix(xs: seq<Operation>, ys: seq<Operation>, n: nat)
  requires n <= |xs| && n <= |ys| && xs[..n] == ys[..n]
  ensures Replay(xs,n) == Replay(ys,n)
  decreases n
{
  reveal Replay();
  if n > 0 {
    assert xs[n-1] == ys[n-1];
    assert xs[..n-1] == ys[..n-1];
    SamePrefix(xs,ys,n-1);
  }
}

lemma AppendOp(xs: seq<Operation>, ticket: nat, op: Operation) returns (ys: seq<Operation>)
  requires Admitted(xs,ticket) && Allowed(Replay(xs,|xs|),op,ticket)
  ensures ys == xs+[op] && Admitted(ys,ticket)
  ensures Replay(ys,|ys|) == ApplyOp(Replay(xs,|xs|),op)
{
  reveal Admitted(), Replay();
  ys := xs+[op];
  assert ys[..|xs|] == xs;
  SamePrefix(xs,ys,|xs|);
  forall i: nat | i < |ys|
    ensures Allowed(Replay(ys,i),ys[i],ticket)
  {
    assert xs[..i] == ys[..i];
    SamePrefix(xs,ys,i);
    if i < |xs| {
      assert Allowed(Replay(xs,i),xs[i],ticket);
    }
  }
}

lemma PrepareClaim(a: Approval, h: Trace, ask: Recipe) returns (ops: seq<Operation>)
  requires Run(h) && PacketStep(h,PinBeforeSend(a),ask)
  ensures |ops| == 4 && Admitted(ops,a.req.ticket)
  ensures Replay(ops,4).journal == Initial().(pending := {a},spent := true,claimed := {Job(1,a)})
{
  var ticket := a.req.ticket;
  ops := [];
  assert Replay(ops,0) == State(Idle(),Initial()) by { reveal Replay(); }
  assert Admitted(ops,ticket) by { reveal Admitted(); }
  ops := AppendOp(ops,ticket,Persist(SaveRequest(Job(2,a))));
  ops := AppendOp(ops,ticket,FileStep(Acquire(1)));
  ops := AppendOp(ops,ticket,FileStep(Inspect(1)));
  assert 1 in Replay(ops,|ops|).lock.loaded;
  ops := AppendOp(ops,ticket,Persist(Claim(Job(1,a),h,ask)));
}

lemma ExamplePublication(a: Approval, before: Trace, ask: Recipe) returns (ops: seq<Operation>)
  requires Run(before) && PacketStep(before,PinBeforeSend(a),ask)
  ensures |ops| == 8 && Admitted(ops,a.req.ticket) && ops[7] == Persist(SendApproval(Job(1,a)))
  ensures Replay(ops,8).journal.pending == {a}
  ensures !Replay(ops,8).journal.reset && Replay(ops,8).journal.stopped == {}
  ensures |Replay(ops,8).journal.configs| == 0 && Replay(ops,8).journal.rosters == {}
{
  var ticket := a.req.ticket;
  var m := Job(1,a);
  ops := PrepareClaim(a,before,ask);
  ops := AppendOp(ops,ticket,FileStep(Release(1)));
  ops := AppendOp(ops,ticket,Persist(RecordAnswer(m)));
  ops := AppendOp(ops,ticket,Persist(SavePeer(m)));
  ops := AppendOp(ops,ticket,Persist(SendApproval(m)));
}

lemma ExampleWrites(a: Approval, before: Trace, ask: Recipe, after: Trace, answer: Recipe) returns (ops: seq<Operation>)
  requires Run(before) && PacketStep(before,PinBeforeSend(a),ask)
  requires Run(after) && PacketStep(after,Finish(a),answer)
  ensures Admitted(ops,a.req.ticket) && Corresponds(ops,a,7,10)
{
  var n := Job(2,a);
  ops := ExamplePublication(a,before,ask);
  ops := AppendOp(ops,a.req.ticket,Persist(ConsumeReply(n,after,answer)));
  ops := AppendOp(ops,a.req.ticket,Persist(SaveRoster(n)));
  ops := AppendOp(ops,a.req.ticket,Persist(Enroll(n)));
  assert ops[7] == Persist(SendApproval(Job(1,a))) && ops[10] == Persist(Enroll(n));
}

lemma CompleteExample(kind: Kind, relay: Recipe) returns (t: Trace, ops: seq<Operation>)
  ensures |t| == 10 && t[7].Finish? && t[8].Send? && t[9].Launch?
  ensures Learn(t,relay) != Content(8)
  ensures Admitted(ops,t[7].approval.req.ticket) && Corresponds(ops,t[7].approval,7,10)
{
  var packets;
  t,packets := PacketExample(kind);
  var a := t[7].approval;
  RefineHistory(t,packets,|t|);
  assert t[..|t|] == t;
  Prefix(t,5);
  Prefix(t,7);
  assert PacketStep(t[..5],t[5],packets[5]);
  assert PacketStep(t[..7],t[7],packets[7]);
  ops := ExampleWrites(a,t[..5],packets[5],t[..7],packets[7]);
  assert t[..8][7] == Finish(a);
  var pin,roster := PairedTransport(t,packets,8,a,relay,ops,7,10);
}
