// A job is identified by owner, target, SQLite row number and canonical
// call bytes. A repeat of the same job must be idempotent at the receiver.
datatype Route = Route(owner: nat, target: nat)
datatype Call = Call(route: Route, body: nat)
datatype Job = Job(slot: nat, call: Call)
datatype Attempt = Attempt(job: Job, start: nat, id: nat)
datatype Queue = Queue(rows: map<nat,Call>, busy: map<Route,Attempt>, failed: map<Route,nat>, serial: nat)
datatype Effect = Post(job: Job) | Expire(job: Job) | Start(job: Job, bound: nat, snapshot: nat, at: nat) |
                  Timeout(attempt: Attempt, now: nat) | ErrorReply(attempt: Attempt) | Success(attempt: Attempt)

function EmptyQueue(): Queue { Queue(map[],map[],map[],0) }

predicate Current(q: Queue, j: Job) {
  j.slot in q.rows && q.rows[j.slot].route.owner == j.call.route.owner &&
  q.rows[j.slot].route.target == j.call.route.target && q.rows[j.slot].body == j.call.body
}

predicate Addressed(awaited: Job, answer: Job) {
  awaited.slot == answer.slot && awaited.call.route.owner == answer.call.route.owner &&
  awaited.call.route.target == answer.call.route.target && awaited.call.body == answer.call.body
}

predicate Running(q: Queue, a: Attempt) {
  a.job.call.route in q.busy && q.busy[a.job.call.route] == a
}

function Failures(q: Queue, r: Route): nat { if r in q.failed then q.failed[r] else 0 }

predicate Head(q: Queue, j: Job, bound: nat) {
  Current(q,j) && j.slot <= bound &&
  forall i <- q.rows.Keys :: q.rows[i].route == j.call.route ==> j.slot <= i
}

predicate Starts(q: Queue, j: Job, bound: nat, saved: nat) {
  j.call.route !in q.busy && Head(q,j,bound) && Failures(q,j.call.route) == saved
}

predicate Finished(q: Queue, a: Attempt) { Running(q,a) && Current(q,a.job) }

function Halt(q: Queue, a: Attempt): Queue {
  var r := a.job.call.route;
  if Running(q,a) then q.(busy:=q.busy-{r},failed:=q.failed[r:=Failures(q,r)+1]) else q
}

function Advance(q: Queue, e: Effect): Queue {
  match e
    case Post(j) =>
      if forall i <- q.rows.Keys :: i < j.slot then q.(rows:=q.rows[j.slot:=j.call]) else q
    case Expire(j) => if Current(q,j) then q.(rows:=q.rows-{j.slot}) else q
    case Start(j,b,saved,t) =>
      if Starts(q,j,b,saved) then q.(busy:=q.busy[j.call.route:=Attempt(j,t,q.serial)],serial:=q.serial+1) else q
    case Timeout(a,now) => if now >= a.start + 15000 then Halt(q,a) else q
    case ErrorReply(a) => Halt(q,a)
    case Success(a) =>
      if !Running(q,a) then q
      else q.(busy:=q.busy-{a.job.call.route},rows:=if Current(q,a.job) then q.rows-{a.job.slot} else q.rows)
}

predicate Sound(q: Queue) {
  forall r <- q.busy.Keys :: q.busy[r].job.call.route == r && q.busy[r].id < q.serial
}

lemma Invariant(q: Queue, e: Effect)
  requires Sound(q)
  ensures Sound(Advance(q,e)) && Advance(q,e).serial >= q.serial
  ensures forall r: Route :: Failures(q,r) <= Failures(Advance(q,e),r)
{
  var next := Advance(q,e);
  forall r | r in next.busy ensures next.busy[r].job.call.route == r && next.busy[r].id < next.serial {
    if r in q.busy { assert q.busy[r] == next.busy[r]; }
  }
}

lemma Serial(q: Queue, a: Attempt, b: Attempt)
  requires Running(q,a) && Running(q,b) && a.job.call.route == b.job.call.route
  ensures a == b
{}

lemma FirstOnly(q: Queue, j: Job, bound: nat, saved: nat, at: nat)
  requires Sound(q) && Advance(q,Start(j,bound,saved,at)) != q
  ensures j.slot <= bound && j.call.route !in q.busy && Current(q,j)
  ensures Running(Advance(q,Start(j,bound,saved,at)),Attempt(j,at,q.serial))
  ensures forall i <- q.rows.Keys :: i < j.slot ==> q.rows[i].route != j.call.route
{}

lemma NoCrossReply(q: Queue, a: Attempt, waiting: Job)
  requires Finished(q,a) && Addressed(waiting,a.job)
  ensures waiting == a.job && waiting.slot in q.rows && q.rows[waiting.slot] == waiting.call
  ensures waiting.slot !in Advance(q,Success(a)).rows
{}

lemma SlotReuse(q: Queue, a: Attempt, current: Job)
  requires current.slot in q.rows && q.rows[current.slot] == current.call
  requires a.job.slot == current.slot && a.job != current
  ensures !Finished(q,a) && !Addressed(current,a.job)
  ensures Advance(q,Success(a)).rows == q.rows
{}

lemma OldCheck() returns (a: Job, b: Job)
  ensures a.slot == b.slot && a.call.body == b.call.body
  ensures a.call.route.owner == b.call.route.owner && a.call.route.target != b.call.route.target
  ensures !Addressed(a,b)
{
  a := Job(1,Call(Route(0,1),7));
  b := Job(1,Call(Route(0,2),7));
}

function Execute(q: Queue, ops: seq<Effect>): Queue
  decreases |ops|
{
  if |ops| == 0 then q else Execute(Advance(q,ops[0]),ops[1..])
}

lemma EverySchedule(q: Queue, ops: seq<Effect>, r: Route)
  requires Sound(q)
  ensures Sound(Execute(q,ops)) && q.serial <= Execute(q,ops).serial
  ensures Failures(q,r) <= Failures(Execute(q,ops),r)
  decreases |ops|
{
  if |ops| > 0 {
    Invariant(q,ops[0]);
    EverySchedule(Advance(q,ops[0]),ops[1..],r);
  }
}

lemma NeverRevive(q: Queue, ops: seq<Effect>, a: Attempt)
  requires Sound(q) && a.id < q.serial && !Running(q,a)
  ensures !Running(Execute(q,ops),a)
  decreases |ops|
{
  if |ops| > 0 {
    Invariant(q,ops[0]);
    var next := Advance(q,ops[0]);
    if Running(next,a) {
      assert ops[0].Start? && next.busy[a.job.call.route].id == q.serial;
    }
    NeverRevive(next,ops[1..],a);
  }
}

lemma Deadline(q: Queue, a: Attempt, ops: seq<Effect>, j: Job, limit: nat)
  requires Sound(q) && Running(q,a) && j.call.route == a.job.call.route
  ensures var stopped := Advance(q,Timeout(a,a.start+15000));
    stopped.rows == q.rows && !Running(stopped,a) &&
    !Running(Execute(stopped,ops),a) &&
    !Starts(Execute(stopped,ops),j,limit,Failures(q,j.call.route))
{
  var e := Timeout(a,a.start+15000);
  Invariant(q,e);
  var stopped := Advance(q,e);
  EverySchedule(stopped,ops,j.call.route);
  NeverRevive(stopped,ops,a);
}

lemma RecycledSlotExample() returns (after: Queue, a: Job, b: Job)
  ensures a != b && a.slot == b.slot && b.slot in after.rows && after.rows[b.slot] == b.call
  ensures a.call.route !in after.busy
{
  a,b := OldCheck();
  var boot := Advance(EmptyQueue(),Post(a));
  assert boot.rows == map[a.slot:=a.call];
  assert Starts(boot,a,a.slot,0);
  var pending := Advance(boot,Start(a,a.slot,0,0));
  var other := Advance(Advance(pending,Expire(a)),Post(b));
  var outstanding := Attempt(a,0,0);
  assert Running(other,outstanding);
  assert Current(other,b);
  SlotReuse(other,outstanding,b);
  after := Advance(other,Success(outstanding));
}
