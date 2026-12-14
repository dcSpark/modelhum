// Projection of the two machines onto one invitation. A worker is a process
// attempt. A crash loses its temporary data. Each step commits at most one
// durable effect. The journal records past commits even when a file is gone.
datatype Job = Job(worker: nat, approval: Approval)
datatype Write =
  Claim(job: Job, history: Trace, wire: Recipe) | RecordAnswer(job: Job)
  | SavePeer(job: Job) | SendApproval(job: Job)
  | SaveRequest(job: Job) | ConsumeReply(job: Job, history: Trace, wire: Recipe)
  | SaveRoster(job: Job) | Enroll(job: Job)
  | Stop(workerId: nat) | AbortLine | ClearRequest | UpdateClient | DeviceReset

datatype Journal = Journal(
  spent: bool, stopped: set<nat>, claimed: set<Job>, answered: set<Job>,
  saved: set<Job>, sent: seq<Job>, pending: set<Approval>, replies: set<Job>,
  rosters: set<Job>, configs: seq<Job>, reset: bool)

ghost function Initial(): Journal {
  Journal(false,{},{},{},{},[],{},{},{},[],false)
}

ghost predicate Writable(j: Journal, w: Write, ticket: nat) {
  !j.reset &&
  match w
    case Claim(a,h,r) => !j.spent && a.worker !in j.stopped &&
      a.approval.req.ticket == ticket && Run(h) && PacketStep(h,PinBeforeSend(a.approval),r)
    case RecordAnswer(a) => a.worker !in j.stopped && a in j.claimed
    case SavePeer(a) => a.worker !in j.stopped && a in j.answered
    case SendApproval(a) => a.worker !in j.stopped && a in j.saved && a !in j.sent
    case SaveRequest(a) => a.approval.req.ticket == ticket && a.worker !in j.stopped
    case ConsumeReply(a,h,r) => a.worker !in j.stopped && a.approval in j.pending &&
      Run(h) && PacketStep(h,Finish(a.approval),r)
    case SaveRoster(a) => a.worker !in j.stopped && a in j.replies && |j.configs| == 0 && j.rosters == {}
    case Enroll(a) => a.worker !in j.stopped && a in j.rosters && |j.configs| == 0
    case Stop(id) => true
    case AbortLine => true
    case ClearRequest => true
    case UpdateClient => true
    case DeviceReset => true
}

ghost function Commit(j: Journal, w: Write): Journal {
  match w
    case Claim(a,h,r) => j.(spent := true, claimed := j.claimed + {a})
    case RecordAnswer(a) => j.(answered := j.answered + {a})
    case SavePeer(a) => j.(saved := j.saved + {a})
    case SendApproval(a) => j.(sent := j.sent + [a])
    case SaveRequest(a) => j.(pending := {a.approval})
    case ConsumeReply(a,h,r) => j.(pending := {}, replies := j.replies + {a})
    case SaveRoster(a) => j.(rosters := {a})
    case Enroll(a) => j.(configs := j.configs + [a])
    case Stop(id) => j.(stopped := j.stopped + {id},
      rosters := if |j.configs| == 0 then set a <- j.rosters | a.worker != id else j.rosters)
    case AbortLine => j.(spent := true)
    case ClearRequest => j.(pending := {})
    case UpdateClient => j
    case DeviceReset => j.(spent := true, pending := {}, reset := true)
}

ghost predicate Durable(j: Journal) {
  (!j.spent ==> j.claimed == {}) && (forall a <- j.claimed, b <- j.claimed :: a == b) &&
  j.saved <= j.answered <= j.claimed &&
  |j.sent| <= 1 && (forall a <- j.sent :: a in j.saved) &&
  |j.pending| <= 1 && j.rosters <= j.replies &&
  |j.configs| <= 1 && (forall a <- j.configs :: a in j.rosters) &&
  (j.reset ==> j.spent && j.pending == {})
}

lemma CommitPreserves(j: Journal, w: Write, ticket: nat)
  requires Durable(j) && Writable(j,w,ticket)
  ensures Durable(Commit(j,w))
  ensures j.spent ==> Commit(j,w).spent
  ensures j.sent <= Commit(j,w).sent && j.configs <= Commit(j,w).configs
  ensures w.SendApproval? ==> w.job in j.saved && j.spent
  ensures w.Enroll? ==> w.job in j.replies && w.job in j.rosters
  ensures w.Claim? ==> Genuine(w.job.approval.req.newcomer) && Consent(w.job.approval) in w.history
  ensures w.ConsumeReply? ==> Publish(w.job.approval) in w.history && Genuine(w.job.approval.signer)
{
  if w.SendApproval? && |j.sent| != 0 {
    assert j.sent[0] in j.sent;
    assert j.sent[0] in j.saved;
    assert j.sent[0] in j.claimed && w.job in j.claimed;
    assert w.job == j.sent[0];
  }
  if w.SendApproval? { assert |j.sent| == 0; }
  if w.Claim? {
    var a := w.job.approval;
    PacketRefines(w.history,PinBeforeSend(a),w.wire);
    RequestOrigin(w.history,a.req);
  }
  if w.ConsumeReply? {
    DeliveredApprovalOrigin(w.history,w.wire,w.job.approval);
  }
}

opaque ghost function JournalAt(ws: seq<Write>, i: nat): Journal
  requires i <= |ws|
  decreases i
{
  if i == 0 then Initial() else Commit(JournalAt(ws,i-1),ws[i-1])
}

ghost predicate Interleaving(ws: seq<Write>, ticket: nat) {
  forall i: nat :: i < |ws| ==> Writable(JournalAt(ws,i),ws[i],ticket)
}

lemma CrashSafety(ws: seq<Write>, ticket: nat, n: nat)
  requires Interleaving(ws,ticket) && n <= |ws|
  ensures Durable(JournalAt(ws,n))
  decreases n
{
  reveal JournalAt();
  if n == 0 {
    assert JournalAt(ws,0) == Initial();
  } else {
    CrashSafety(ws,ticket,n-1);
    var j := JournalAt(ws,n-1);
    assert Writable(j,ws[n-1],ticket);
    CommitPreserves(j,ws[n-1],ticket);
    assert JournalAt(ws,n) == Commit(j,ws[n-1]);
  }
}

lemma SpentStaysSpent(ws: seq<Write>, i: nat, j: nat)
  requires i <= j <= |ws| && JournalAt(ws,i).spent
  ensures JournalAt(ws,j).spent
  decreases j-i
{
  if i < j {
    SpentStaysSpent(ws,i,j-1);
    reveal JournalAt();
    assert JournalAt(ws,j) == Commit(JournalAt(ws,j-1),ws[j-1]);
  }
}

lemma ClaimTransition(ws: seq<Write>, ticket: nat, i: nat)
  requires Interleaving(ws,ticket) && i < |ws| && ws[i].Claim?
  ensures !JournalAt(ws,i).spent && JournalAt(ws,i+1).spent
{
  assert Writable(JournalAt(ws,i),ws[i],ticket);
  assert JournalAt(ws,i+1) == Commit(JournalAt(ws,i),ws[i]) by { reveal JournalAt(); }
}

lemma ExclusiveClaim(ws: seq<Write>, ticket: nat, i: nat, j: nat)
  requires Interleaving(ws,ticket) && i < j < |ws| && ws[i].Claim?
  ensures !ws[j].Claim?
{
  ClaimTransition(ws,ticket,i);
  SpentStaysSpent(ws,i+1,j);
  if ws[j].Claim? {
    ClaimTransition(ws,ticket,j);
  }
}

lemma ClaimCrash(a: Job, history: Trace, wire: Recipe)
  requires Run(history) && PacketStep(history,PinBeforeSend(a.approval),wire)
  ensures Writable(Initial(),Claim(a,history,wire),a.approval.req.ticket)
  ensures !Writable(Commit(Commit(Initial(),Claim(a,history,wire)),Stop(a.worker)),SavePeer(a),a.approval.req.ticket)
  ensures forall b: Job :: !Writable(Commit(Initial(),Claim(a,history,wire)),Claim(b,history,wire),a.approval.req.ticket)
{
}

lemma StorageExample(kind: Kind) returns (a: Approval, j: Journal)
  ensures Durable(j) && |j.sent| == 1 && |j.configs| == 1
  ensures j.sent[0].approval == a && j.configs[0].approval == a
{
  var t,r := PacketExample(kind);
  RefineHistory(t,r,|t|);
  assert t[..|t|] == t;
  a := t[7].approval;
  assert PacketStep(t[..7],Finish(a),r[7]);
  AtStep(t,7);
  var k := 5;
  assert t[k] == PinBeforeSend(a);
  assert PacketStep(t[..k],t[k],r[k]);
  Prefix(t,k);
  Prefix(t,7);
  j := RegisterBoth(a,t[..k],r[k],t[..7],r[7]);
}

lemma RegisterBoth(a: Approval, before: Trace, ask: Recipe, after: Trace, answer: Recipe) returns (j: Journal)
  requires Run(before) && PacketStep(before,PinBeforeSend(a),ask)
  requires Run(after) && PacketStep(after,Finish(a),answer)
  ensures Durable(j) && |j.sent| == 1 && |j.configs| == 1
  ensures j.sent[0].approval == a && j.configs[0].approval == a
{
  var m := Job(1,a);
  var n := Job(2,a);
  var ticket := a.req.ticket;
  j := Initial();
  CommitPreserves(j,SaveRequest(n),ticket);
  j := Commit(j,SaveRequest(n));
  j := Commit(j,UpdateClient);
  CommitPreserves(j,Claim(m,before,ask),ticket);
  j := Commit(j,Claim(m,before,ask));
  CommitPreserves(j,RecordAnswer(m),ticket);
  j := Commit(j,RecordAnswer(m));
  CommitPreserves(j,SavePeer(m),ticket);
  j := Commit(j,SavePeer(m));
  CommitPreserves(j,SendApproval(m),ticket);
  j := Commit(j,SendApproval(m));
  CommitPreserves(j,ConsumeReply(n,after,answer),ticket);
  j := Commit(j,ConsumeReply(n,after,answer));
  CommitPreserves(j,SaveRoster(n),ticket);
  j := Commit(j,SaveRoster(n));
  CommitPreserves(j,Enroll(n),ticket);
  j := Commit(j,Enroll(n));
}
