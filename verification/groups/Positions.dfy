// One locally held seat. Reset and explicit disconnect end this lifetime.
// A smaller reported read cursor cannot move the local cursor back.
datatype Mark = Mark(epoch: nat, first: nat, read: nat, positions: map<nat,nat>)
datatype Note = Note(epoch: nat, id: nat, seqno: nat)
datatype Op = LearnEpoch(epoch: nat, first: nat) | Open(note: Note, read: bool) |
              ReadThrough(position: nat) | Interrupt

predicate Valid(m: Mark) {
  forall id <- m.positions.Keys ::
    m.positions[id] > m.first &&
    forall other <- m.positions.Keys :: m.positions[id] == m.positions[other] ==> id == other
}

predicate Fits(m: Mark, note: Note) {
  note.epoch == m.epoch && note.seqno > m.first &&
  (if note.id in m.positions then m.positions[note.id] == note.seqno
   else note.seqno !in m.positions.Values)
}

function After(m: Mark, a: Op): Mark {
  match a
    case LearnEpoch(e,n) => if m.epoch < e then Mark(e,n,m.read,map[]) else m
    case ReadThrough(i) => if m.read < i then m.(read := i) else m
    case Interrupt => m
    case Open(q,read) =>
      if !Fits(m,q) then m
      else m.(positions := m.positions[q.id:=q.seqno],
              read := if read && q.seqno > m.read then q.seqno else m.read)
}

predicate Retained(a: Mark, b: Mark) {
  a.epoch <= b.epoch && a.read <= b.read &&
  (a.epoch == b.epoch ==>
    a.first == b.first && forall id <- a.positions.Keys :: id in b.positions && b.positions[id] == a.positions[id])
}

lemma PositionStep(m: Mark, a: Op)
  requires Valid(m)
  ensures Valid(After(m,a)) && Retained(m,After(m,a))
  ensures a.Open? && Fits(m,a.note) ==>
    a.note.id in After(m,a).positions && After(m,a).positions[a.note.id] == a.note.seqno && (a.read ==> a.note.seqno <= After(m,a).read)
{
  if a.Open? && Fits(m,a.note) {
    var next := After(m,a);
    var q := a.note;
    if q.id in m.positions {
      assert next.positions == m.positions;
    } else {
      forall id | id in next.positions
        ensures next.positions[id] > next.first &&
          (forall other <- next.positions.Keys :: next.positions[id] == next.positions[other] ==> id == other)
      {
        if id != q.id { assert id in m.positions && m.positions[id] in m.positions.Values; }
        forall other | other in next.positions && next.positions[id] == next.positions[other]
          ensures id == other
        {
          if other != q.id { assert other in m.positions && m.positions[other] in m.positions.Values; }
        }
      }
    }
  }
}

function Execute(m: Mark, ops: seq<Op>): Mark
  decreases |ops|
{
  if |ops| == 0 then m else Execute(After(m,ops[0]),ops[1..])
}

lemma Retention(m: Mark, ops: seq<Op>)
  requires Valid(m)
  ensures Valid(Execute(m,ops)) && Retained(m,Execute(m,ops))
  decreases |ops|
{
  if |ops| > 0 {
    var n := After(m,ops[0]);
    PositionStep(m,ops[0]);
    Retention(n,ops[1..]);
    var last := Execute(m,ops);
    if last.epoch == m.epoch {
      forall id | id in m.positions
        ensures id in last.positions && last.positions[id] == m.positions[id]
      {
        assert id in n.positions && n.positions[id] == m.positions[id];
      }
    }
  }
}

predicate Eligible(m: Mark, q: Note, remoteRead: nat, trigger: bool) {
  trigger && q.seqno > m.read && q.seqno > remoteRead && Fits(m,q)
}

lemma NoRenumber(m: Mark, q: Note, ops: seq<Op>, later: Note, read: bool)
  requires Valid(m) && Fits(m,q) && later.id == q.id && later.epoch == q.epoch
  ensures var n := Execute(After(m,Open(q,read)),ops);
    Fits(n,later) ==> q.seqno == later.seqno && n.epoch == q.epoch
{
  PositionStep(m,Open(q,read));
  Retention(After(m,Open(q,read)),ops);
}

lemma NoRepeatWake(m: Mark, q: Note, ops: seq<Op>, later: Note, remote: nat, trigger: bool)
  requires Valid(m) && Fits(m,q) && later.id == q.id && later.epoch == q.epoch
  ensures !Eligible(Execute(After(m,Open(q,true)),ops),later,remote,trigger)
{
  PositionStep(m,Open(q,true));
  Retention(After(m,Open(q,true)),ops);
  NoRenumber(m,q,ops,later,true);
}

lemma NewEpoch(m: Mark, ops: seq<Op>, q: Note, e: nat, first: nat, remote: nat)
  requires Valid(m) && q.epoch <= m.epoch < e
  ensures !Eligible(Execute(After(m,LearnEpoch(e,first)),ops),q,remote,true)
{
  PositionStep(m,LearnEpoch(e,first));
  Retention(After(m,LearnEpoch(e,first)),ops);
}

lemma NormalWake() returns (m: Mark, first: Note, second: Note)
  ensures Valid(m) && Eligible(m,first,0,true)
  ensures Eligible(After(m,Open(first,true)),second,0,true)
{
  m := Mark(1,1,0,map[]);
  first := Note(1,1,2);
  second := Note(1,2,3);
}
