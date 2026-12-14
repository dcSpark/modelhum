// End records already filtered to the local signing key and thread.
// Session zero is the client's null session.
datatype Seat = Seat(sessionId: nat, selfSend: bool, sent: bool)
datatype Sight = Held | Hidden | Mine | Offered | Open

function FindSeat(ends: seq<Seat>, session: nat): nat
  ensures FindSeat(ends,session) <= |ends|
  ensures FindSeat(ends,session) < |ends| ==> session != 0 && ends[FindSeat(ends,session)].sessionId == session
  ensures forall i: nat :: i < FindSeat(ends,session) ==> session == 0 || ends[i].sessionId != session
  decreases |ends|
{
  if |ends| == 0 || (session != 0 && ends[0].sessionId == session) then 0
  else 1 + FindSeat(ends[1..],session)
}

function Visibility(ends: seq<Seat>, person: bool, id: nat): Sight {
  var session := if person then 0 else id;
  var away := if person then Open else Hidden;
  var offer := if person then Open else Offered;
  if |ends| == 0 then offer
  else if |ends| == 1 then
    var s := ends[0];
    var here := s.sessionId == 0 || s.sessionId == session;
    if s.selfSend && s.sent then (if here then Mine else offer)
    else if here then Held else away
  else
    var i := FindSeat(ends,session);
    if i == |ends| then away else if ends[i].sent then Mine else Held
}

predicate DirectTrust(explicit: bool, peerKnown: bool, sameAccount: bool) {
  explicit && (!peerKnown || sameAccount)
}

lemma SessionIsolation(ends: seq<Seat>, id: nat)
  requires Visibility(ends,false,id) == Held
  ensures |ends| > 0
  ensures |ends| == 1 ==> (ends[0].sessionId == 0 || ends[0].sessionId == id) && !(ends[0].selfSend && ends[0].sent)
  ensures |ends| > 1 ==> id != 0 && (exists s <- ends :: s.sessionId == id && !s.sent)
{
  if |ends| > 1 {
    var i := FindSeat(ends,id);
    assert i < |ends|;
    assert ends[i] in ends;
  }
}

lemma ChannelPeer(t: Trace, i: nat, j: nat)
  requires Run(t) && i < j < |t| && t[i].Bind? && t[j].Bind?
  requires t[i].side == t[j].side && t[i].channelId == t[j].channelId
  ensures t[i].other == t[j].other
{
  AtStep(t,j);
  assert t[..j][i] == t[i];
}

lemma Promotion(t: Trace, i: nat, j: nat)
  requires Run(t) && i < j < |t| && t[i].Bind? && t[j].Adopt?
  requires |t[j].history| > 0 && t[j].history[0].action == Promote
  requires t[i].side.self == t[j].p && t[i].channelId == t[j].history[0].room
  ensures |t[j].history[0].roster| == 2
  ensures MemberOf(t[j].history[0],t[i].side.self) && MemberOf(t[j].history[0],t[i].other)
  ensures t[j].history[0].actor == t[i].side.self || t[j].history[0].actor == t[i].other
{
  AtStep(t,j);
  assert t[..j][i] == t[i];
  var c := t[j].history[0];
  var a,b :| a != b && a in c.roster && b in c.roster &&
             a.self == t[i].side.self && b.self == t[i].other;
}
