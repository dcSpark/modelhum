datatype Limit = Infinite | Until(at: nat)

function Earlier(a: Limit, b: Limit): Limit {
  if a.Infinite? then b else if b.Infinite? || a.at <= b.at then a else b
}

predicate Works(end: Limit, now: nat) {
  end.Infinite? || now <= end.at
}

function Duration(start: nat, minutes: Limit): Limit {
  if minutes.Infinite? then Infinite else Until(start + 60000 * minutes.at)
}

lemma DeadlineIntersection(start: nat, minutes: Limit, relay: Limit, now: nat)
  ensures Works(Earlier(Duration(start,minutes),relay),now) <==>
    Works(relay,now) && (minutes.Infinite? || now <= start + minutes.at*60000)
  ensures minutes.Until? && start <= 8640000000000000 && minutes.at <= 525600 ==>
    start + minutes.at*60000 < 9007199254740992
{}

datatype LocalLine = LocalLine(ticket: nat, maker: Pair, device: nat, start: nat, minutes: Limit, remote: Limit)
datatype Ledger = Ledger(open: map<nat,LocalLine>, ever: set<nat>, blocked: set<nat>)
datatype Record =
  MakeLine(line: LocalLine)
  | CancelTicket(ticket: nat) | DeclineId(id: nat)
  | OfferApproval(line: LocalLine, id: nat, device: nat, until: nat, current: Pair)
  | LoseProcess | Reinstall

predicate LiveLine(l: LocalLine, now: nat) {
  Works(Earlier(Duration(l.start,l.minutes),l.remote),now)
}

predicate EligibleLine(s: Ledger, l: LocalLine, id: nat, device: nat, until: nat, current: Pair, now: nat) {
  l.ticket in s.open && s.open[l.ticket] == l && current == l.maker &&
  (l.device == 0 || l.device == device) && now <= until && id !in s.blocked && LiveLine(l,now)
}

function Retain(s: Ledger, l: LocalLine): map<nat, LocalLine> {
  map k <- s.open | l.device == 0 || s.open[k].device != l.device :: s.open[k]
}

function WriteRecord(s: Ledger, op: Record, now: nat): Ledger {
  match op
    case MakeLine(l) =>
      if l.ticket in s.ever || !LiveLine(l,now) then s else
        Ledger(Retain(s,l)[l.ticket:=l],s.ever + {l.ticket},s.blocked)
    case CancelTicket(k) => s.(open := s.open - {k})
    case DeclineId(id) => s.(blocked := s.blocked + {id})
    case OfferApproval(l,id,d,end,p) =>
      if EligibleLine(s,l,id,d,end,p,now) then Ledger(s.open - {l.ticket},s.ever,s.blocked+{id}) else s
    case LoseProcess => s
    case Reinstall => s
}

predicate WellKept(s: Ledger) {
  s.open.Keys <= s.ever &&
  (forall i <- s.open :: s.open[i].ticket == i) &&
  (forall i <- s.open, j <- s.open :: s.open[i].device != 0 && s.open[i].device == s.open[j].device ==> i == j)
}

lemma RegistryStep(s: Ledger, op: Record, now: nat)
  requires WellKept(s)
  ensures WellKept(WriteRecord(s,op,now))
  ensures s.blocked <= WriteRecord(s,op,now).blocked
  ensures s.ever - s.open.Keys <= WriteRecord(s,op,now).ever - WriteRecord(s,op,now).open.Keys
  ensures op.CancelTicket? ==> op.ticket !in WriteRecord(s,op,now).open
  ensures op.DeclineId? ==> op.id in WriteRecord(s,op,now).blocked
  ensures op.MakeLine? && op.line.ticket !in s.ever && LiveLine(op.line,now) ==>
    op.line.ticket in WriteRecord(s,op,now).open &&
    (forall k <- s.open :: k in WriteRecord(s,op,now).open <==> (op.line.device == 0 || s.open[k].device != op.line.device))
{
  if op.MakeLine? && op.line.ticket !in s.ever && LiveLine(op.line,now) {
    var m := Retain(s,op.line);
    assert m.Keys <= s.open.Keys;
    assert op.line.ticket !in m;
  }
}

lemma ClaimEligibility(s: Ledger, l: LocalLine, id: nat, device: nat, until: nat, current: Pair, now: nat)
  requires WellKept(s)
  requires EligibleLine(s,l,id,device,until,current,now)
  ensures l.ticket in s.open && l.maker == current
  ensures l.minutes.Until? ==> now <= l.start + l.minutes.at * 60000
  ensures l.device != 0 ==> device == l.device
  ensures id !in s.blocked
  ensures l.ticket !in WriteRecord(s,OfferApproval(l,id,device,until,current),now).open
  ensures id in WriteRecord(s,OfferApproval(l,id,device,until,current),now).blocked
{
  DeadlineIntersection(l.start,l.minutes,l.remote,now);
}

datatype LogItem = LogItem(op: Record, time: nat)

ghost function KeptAfter(h: seq<LogItem>): Ledger
  decreases |h|
{
  if |h| == 0 then Ledger(map[],{},{}) else
    WriteRecord(KeptAfter(h[..|h|-1]),h[|h|-1].op,h[|h|-1].time)
}

lemma RemainsRetired(h: seq<LogItem>, i: nat)
  requires i <= |h|
  ensures WellKept(KeptAfter(h))
  ensures KeptAfter(h[..i]).blocked <= KeptAfter(h).blocked
  ensures KeptAfter(h[..i]).ever - KeptAfter(h[..i]).open.Keys <= KeptAfter(h).ever - KeptAfter(h).open.Keys
  decreases |h|
{
  if |h| > 0 {
    var n := |h|-1;
    var prev := h[..n];
    RemainsRetired(prev, if i <= n then i else n);
    RegistryStep(KeptAfter(prev), h[n].op, h[n].time);
    assert KeptAfter(h) == WriteRecord(KeptAfter(prev),h[n].op,h[n].time);
    if i <= n {
      assert prev[..i] == h[..i];
      assert KeptAfter(h[..i]).blocked <= KeptAfter(prev).blocked;
    } else { assert h[..i] == h; }
  }
}

lemma NoLateClaim(h: seq<LogItem>, i: nat, l: LocalLine, id: nat, device: nat, end: nat, current: Pair, now: nat)
  requires i < |h|
  requires h[i].op == DeclineId(id) ||
    (h[i].op == CancelTicket(l.ticket) && l.ticket in KeptAfter(h[..i]).ever)
  ensures !EligibleLine(KeptAfter(h),l,id,device,end,current,now)
{
  RemainsRetired(h,i+1);
  RemainsRetired(h[..i],0);
  RegistryStep(KeptAfter(h[..i]),h[i].op,h[i].time);
  assert h[..i+1][..i] == h[..i];
  assert KeptAfter(h[..i+1]) == WriteRecord(KeptAfter(h[..i]),h[i].op,h[i].time);
}

// In v1 neither the HMAC nor the authenticated route carries the send time.
// Identical randomness in two different runs gives the same ciphertext.
datatype AgeView = AgeView(packet: RequestPacket, joinId: nat, reported: nat, claimedEnd: nat,
  created: nat, received: nat, maker: Pair, randomness: nat)
datatype WaitingHistory = WaitingHistory(sentAt: nat, shown: AgeView)
type AgeObserver = (AgeView,nat) -> bool

predicate RealWaiting(h: WaitingHistory) {
  var x := h.shown;
  x.created <= h.sentAt <= x.received && x.packet.Sealed? &&
  x.packet.recipient == x.maker && x.packet.aad == x.packet.body.route &&
  x.reported <= x.received <= x.claimedEnd && x.claimedEnd <= x.reported + 86400000
}

predicate FreshJoin(h: WaitingHistory) { h.shown.received <= h.sentAt + 86400000 }

lemma HiddenSendTime(maker: Pair, x: JoinPayload, coins: nat, observer: AgeObserver, tape: nat)
  returns (newer: WaitingHistory, earlier: WaitingHistory)
  ensures RealWaiting(newer) && RealWaiting(earlier)
  ensures newer.shown == earlier.shown && newer.shown.packet == Sealed(maker,x.route,x)
  ensures FreshJoin(newer) && !FreshJoin(earlier)
  ensures (observer(newer.shown,tape) != FreshJoin(newer)) || (observer(earlier.shown,tape) != FreshJoin(earlier))
{
  var v := AgeView(Sealed(maker,x.route,x),7,86400002,86400004,0,86400003,maker,coins);
  newer := WaitingHistory(86400002,v);
  earlier := WaitingHistory(1,v);
}

lemma ShortLineBoundsAge(h: WaitingHistory, minutes: nat)
  requires RealWaiting(h) && minutes <= 1440
  requires Works(Duration(h.shown.created,Until(minutes)),h.shown.received)
  ensures FreshJoin(h)
{}
