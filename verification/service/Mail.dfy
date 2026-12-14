// Owner and message ID form the SQLite key. The sender's and recipient's
// copies coincide exactly when the two accounts coincide.
datatype Address = Id(owner: nat, agent: nat)
datatype Packet = Packet(id: nat, from: Address, to: Address, channel: nat, sealed: nat, accepted: nat)
datatype Row = Row(packet: Packet, delivered: bool, wasRead: bool, failed: bool)
datatype Slot = Slot(owner: nat, id: nat)
type Tables = map<Slot,Row>
datatype Reply = Queued | Rejected | Duplicate
datatype Enqueue = Enqueue(db: Tables, answer: Reply, forward: bool)
datatype Return = NoReply | Stored | Refused
datatype Notice = Delivered | Opened | Gone

function Sent(p: Packet): Slot { Slot(p.from.owner,p.id) }
function Inbox(p: Packet): Slot { Slot(p.to.owner,p.id) }
function Initial(p: Packet): Row { Row(p,false,false,false) }

function Take(db: Tables, p: Packet, verdict: Verdict): Enqueue {
  if Sent(p) in db then Enqueue(db,Duplicate,false)
  else if verdict != Allowed then Enqueue(db,Rejected,false)
  else Enqueue(db[Sent(p):=Initial(p)],Queued,Sent(p) != Inbox(p))
}

function Receive(db: Tables, p: Packet, now: nat, verdict: Verdict): Tables {
  if Inbox(p) in db || verdict != Allowed || now >= p.accepted + 2592000000 then db
  else db[Inbox(p):=Initial(p)]
}

function DeliveryOf(db: Tables, p: Packet, now: nat, verdict: Verdict): Return {
  if Inbox(p) in db then
    (if db[Inbox(p)].packet.from.owner == p.from.owner then Stored else Refused)
  else if verdict != Allowed || now >= p.accepted + 2592000000 then Refused else Stored
}

function Resolve(taken: Enqueue, p: Packet, result: Return, waiting: bool): Enqueue {
  if !taken.forward || Sent(p) !in taken.db || result != Refused then taken
  else if waiting then Enqueue(taken.db - {Sent(p)},Rejected,false)
  else Enqueue(taken.db[Sent(p):=taken.db[Sent(p)].(failed:=true)],Queued,false)
}

function Read(db: Tables, target: Address, id: nat): Tables {
  var k := Slot(target.owner,id);
  if k in db && db[k].packet.to == target then db[k:=db[k].(delivered:=true,wasRead:=true)] else db
}

function Receipt(db: Tables, owner: nat, reader: nat, id: nat, n: Notice): Tables {
  var slot := Slot(owner,id);
  if slot !in db || db[slot].packet.to.owner != reader then db
  else var r := db[slot];
    if n == Gone then (if r.wasRead then db else db[slot:=r.(failed:=true)])
    else db[slot:=r.(delivered:=true,wasRead:=r.wasRead || n == Opened)]
}

predicate Local(db: Tables) {
  forall k <- db.Keys :: var r := db[k];
    (k == Sent(r.packet) || k == Inbox(r.packet)) && (r.wasRead ==> r.delivered)
}

lemma SameAccount(p: Packet)
  ensures Sent(p) == Inbox(p) <==> p.from.owner == p.to.owner
  ensures p.from.owner == p.to.owner ==>
    !Take(map[],p,Allowed).forward && Inbox(p) in Take(map[],p,Allowed).db
{}

lemma Isolation(db: Tables, p: Packet, now: nat, verdict: Verdict)
  requires Local(db)
  ensures Local(Take(db,p,verdict).db) && Local(Receive(db,p,now,verdict))
  ensures Take(db,p,verdict).answer == Queued ==> Sent(p) in Take(db,p,verdict).db
  ensures forall k: Slot :: k != Sent(p) ==>
    (k in db <==> k in Take(db,p,verdict).db) && (k in db ==> db[k] == Take(db,p,verdict).db[k])
  ensures forall k: Slot :: k != Inbox(p) ==>
    (k in db <==> k in Receive(db,p,now,verdict)) && (k in db ==> db[k] == Receive(db,p,now,verdict)[k])
{}

lemma Retry(db: Tables, p: Packet, now: nat, verdict: Verdict)
  ensures Take(Take(db,p,verdict).db,p,verdict).db == Take(db,p,verdict).db
  ensures Receive(Receive(db,p,now,verdict),p,now,verdict) == Receive(db,p,now,verdict)
  ensures Inbox(p) in db ==> Receive(db,p,now,verdict) == db
  ensures now >= p.accepted + 2592000000 ==> Receive(db,p,now,verdict) == db
  ensures DeliveryOf(db,p,now,verdict) == Stored ==> Inbox(p) in Receive(db,p,now,verdict)
  ensures Inbox(p) in db && db[Inbox(p)].packet.from.owner != p.from.owner ==>
    DeliveryOf(db,p,now,verdict) == Refused
{}

lemma ReceiptRetry(db: Tables, owner: nat, reader: nat, id: nat, n: Notice)
  requires Local(db)
  ensures var next := Receipt(db,owner,reader,id,n);
    Local(next) && next.Keys == db.Keys && Receipt(next,owner,reader,id,n) == next &&
    (forall k <- db.Keys :: next[k].packet == db[k].packet &&
       (db[k].wasRead ==> next[k].wasRead) && (db[k].delivered ==> next[k].delivered) &&
       (db[k] != next[k] ==> k == Slot(owner,id) && db[k].packet.to.owner == reader))
{
  var next := Receipt(db,owner,reader,id,n);
  forall k | k in next.Keys
    ensures (k == Sent(next[k].packet) || k == Inbox(next[k].packet)) && (next[k].wasRead ==> next[k].delivered)
  {
    assert (k == Sent(db[k].packet) || k == Inbox(db[k].packet)) && (db[k].wasRead ==> db[k].delivered);
  }
}

lemma ExactReader(db: Tables, reader: Address, id: nat)
  requires Local(db)
  ensures var next := Read(db,reader,id);
    Local(next) && Read(next,reader,id) == next && next.Keys == db.Keys &&
    (forall k <- db.Keys :: next[k].packet == db[k].packet &&
      (db[k] != next[k] ==> k == Slot(reader.owner,id) && db[k].packet.to == reader && next[k].wasRead))
{
  var next := Read(db,reader,id);
  forall k | k in next.Keys
    ensures (k == Sent(next[k].packet) || k == Inbox(next[k].packet)) && (next[k].wasRead ==> next[k].delivered)
  {
    assert (k == Sent(db[k].packet) || k == Inbox(db[k].packet)) && (db[k].wasRead ==> db[k].delivered);
  }
}

lemma RefusalTiming(db: Tables, p: Packet)
  requires Sent(p) !in db && Sent(p) != Inbox(p)
  ensures var result := Take(db,p,Allowed);
    result.forward && result.answer == Queued &&
    Resolve(result,p,NoReply,true) == result &&
    Resolve(result,p,Refused,true) == Enqueue(db,Rejected,false) &&
    Resolve(result,p,Refused,false).answer == Queued &&
    Sent(p) in Resolve(result,p,Refused,false).db &&
    Resolve(result,p,Refused,false).db[Sent(p)].failed
{
  assert db[Sent(p):=Initial(p)] - {Sent(p)} == db;
}

datatype Op = Accept(p: Packet, v: Verdict) | Forward(p: Packet, time: nat, v: Verdict) |
              Mark(target: Address, id: nat) | Inform(owner: nat, reader: nat, id: nat, how: Notice) |
              RemoveExpired(slot: Slot, now: nat)
function Apply(db: Tables, op: Op): Tables {
  match op
    case Accept(p,v) => Take(db,p,v).db
    case Forward(p,t,v) => Receive(db,p,t,v)
    case Mark(r,id) => Read(db,r,id)
    case Inform(o,r,id,n) => Receipt(db,o,r,id,n)
    case RemoveExpired(k,t) => if k in db && t >= db[k].packet.accepted + 2592000000 then db-{k} else db
}

function Run(db: Tables, ops: seq<Op>): Tables
  decreases |ops|
{
  if |ops| == 0 then db else Run(Apply(db,ops[0]),ops[1..])
}

lemma AllMail(db: Tables, ops: seq<Op>)
  requires Local(db)
  ensures Local(Run(db,ops))
  decreases |ops|
{
  if |ops| != 0 {
    match ops[0] {
      case Accept(p,v) => Isolation(db,p,0,v);
      case Forward(p,t,v) => Isolation(db,p,t,v);
      case Mark(r,id) => ExactReader(db,r,id);
      case Inform(o,r,id,n) => ReceiptRetry(db,o,r,id,n);
      case RemoveExpired(k,t) => assert Local(Apply(db,ops[0]));
    }
    AllMail(Apply(db,ops[0]),ops[1..]);
  }
}

ghost function Changed(a: Tables,b: Tables): set<Slot> {
  set k <- a.Keys + b.Keys | k !in a || k !in b || a[k] != b[k]
}

lemma TwoMailboxes(db: Tables, p: Packet, verdict: Verdict, now: nat)
  requires Local(db)
  ensures var sent := Take(db,p,Allowed).db;
    var after := Receive(sent,p,now,verdict);
    Changed(db,after) <= {Sent(p),Inbox(p)}
{
  var sent := Take(db,p,Allowed).db;
  var after := Receive(sent,p,now,verdict);
  Isolation(db,p,now,Allowed);
  Isolation(sent,p,now,verdict);
  forall k | k in Changed(db,after) ensures k in {Sent(p),Inbox(p)} {
    if k != Sent(p) && k != Inbox(p) {
      assert (k in db <==> k in sent) && (k in sent <==> k in after);
    }
  }
}

datatype Status = Open | Scheduled(at: nat) | Removed
function Schedule(state: Status, time: nat, deadline: nat): Status {
  if state.Removed? || (state.Scheduled? && state.at <= time) then state else Scheduled(deadline)
}

lemma RepeatSchedule(state: Status, time: nat, deadline: nat)
  ensures Schedule(Schedule(state,time,deadline),time,deadline) == Schedule(state,time,deadline)
  ensures state.Scheduled? && state.at <= time ==> Schedule(state,time,deadline) == state
  ensures Schedule(Removed,time,deadline) == Removed
{}
