// Values are normalized bytes (including the decimal epoch and an empty
// reply for null). The signature guards check the versions 4 and 5.
datatype Direct = Direct(id: Bytes, thread: Bytes, sender: Bytes, recipient: Bytes, box: Bytes,
  reply: Bytes, sent: Bytes, nonce: Bytes, payload: Bytes, toKey: Bytes, fromKey: Bytes)
datatype Group = Group(id: Bytes, room: Bytes, epoch: Bytes, members: Bytes, sender: Bytes, sign: Bytes,
  reply: Bytes, sent: Bytes, nonce: Bytes, payload: Bytes)

lemma DirectAgreement(x: Direct, y: Direct)
  requires LinesOk(DirectRows(x)) && LinesOk(DirectRows(y))
  requires Frame(DirectRows(x)) == Frame(DirectRows(y))
  ensures x == y
{
  LineRoundTrip(DirectRows(x));
  LineRoundTrip(DirectRows(y));
  DirectProjection(x,y);
}

lemma GroupAgreement(x: Group, y: Group, a: seq<Slot>, b: seq<Slot>, orderedA: seq<Slot>, orderedB: seq<Slot>)
  requires LinesOk(GroupRows(x)) && LinesOk(GroupRows(y))
  requires 1 <= |a| <= 20 && 1 <= |b| <= 20
  requires multiset(a) == multiset(orderedA) && multiset(b) == multiset(orderedB)
  requires forall k <- a :: SlotOk(k)
  requires forall k <- b :: SlotOk(k)
  requires Frame(GroupRows(x) + SlotLines(orderedA)) == Frame(GroupRows(y) + SlotLines(orderedB))
  ensures x == y && multiset(a) == multiset(b)
{
  RoomRecipients(GroupRows(x),GroupRows(y),a,b,orderedA,orderedB);
  GroupProjection(x,y);
}

lemma AddressAgreement(a: Agent, b: Agent, time: Bytes, other: Bytes)
  requires LinesOk(AddressRows(a.address,a.keys.box,time)) && LinesOk(AddressRows(b.address,b.keys.box,other))
  requires a.keys.sign == b.keys.sign
  requires Frame(AddressRows(a.address,a.keys.box,time)) == Frame(AddressRows(b.address,b.keys.box,other))
  ensures a == b && time == other
{
  var x := AddressRows(a.address,a.keys.box,time);
  var y := AddressRows(b.address,b.keys.box,other);
  LineRoundTrip(x);
  LineRoundTrip(y);
  assert x[1] == y[1] && x[2] == y[2] && x[3] == y[3];
}
