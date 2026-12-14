// The sequence number comes from the relay. Only its local order is checked.
// For messages the digest commits to the seats and keys at the given epoch.
datatype Entry =
  Update(number: nat, epoch: nat, body: Change)
  | Delivery(number: nat, epoch: nat, room: nat, mid: nat, post: RoomPost)

datatype Cursor = Cursor(number: nat, epoch: nat)

ghost predicate AcceptEntry(t: Trace, h: Chain, before: Cursor, e: Entry) {
  before.number < e.number && e.epoch <= |h| &&
  match e
    case Update(n,k,c) => k == before.epoch + 1 && c == h[k-1]
    case Delivery(n,k,room,id,p) =>
      k == before.epoch && k > 0 && |p.view| == k && SameEpoch(p,h) && room == h[k-1].room &&
      id == p.id && p.writer in h[k-1].roster &&
      (p.writer.self.keys.sign.Foreign? || Broadcast(p) in t)
}

ghost function Position(start: Cursor, stream: seq<Entry>, i: nat): Cursor
  requires i <= |stream|
{
  if i == 0 then start else Cursor(stream[i-1].number,stream[i-1].epoch)
}

ghost predicate AcceptedStream(t: Trace, h: Chain, start: Cursor, stream: seq<Entry>) {
  Run(t) && Checked(t,h) && start.epoch <= |h| &&
  forall i: nat :: i < |stream| ==> AcceptEntry(t,h,Position(start,stream,i),stream[i])
}

ghost predicate Advances(start: Cursor, stream: seq<Entry>, limit: nat, i: nat)
  requires i < |stream|
{
    Position(start,stream,i).number < Position(start,stream,i+1).number &&
    Position(start,stream,i).epoch <= Position(start,stream,i+1).epoch <= limit &&
    (stream[i].Update? ==> Position(start,stream,i).epoch < Position(start,stream,i+1).epoch)
}

ghost predicate Increasing(start: Cursor, stream: seq<Entry>, limit: nat) {
  forall i: nat :: i < |stream| ==> Advances(start,stream,limit,i)
}

lemma OrderedEntries(t: Trace, h: Chain, start: Cursor, stream: seq<Entry>)
  requires AcceptedStream(t,h,start,stream)
  ensures Increasing(start,stream,|h|)
{
  forall i: nat | i < |stream|
    ensures Advances(start,stream,|h|,i)
  {
    assert AcceptEntry(t,h,Position(start,stream,i),stream[i]);
    assert Position(start,stream,i+1) == Cursor(stream[i].number,stream[i].epoch);
  }
}

lemma StreamOrder(start: Cursor, stream: seq<Entry>, limit: nat, i: nat, j: nat)
  requires Increasing(start,stream,limit) && i < j <= |stream|
  ensures Position(start,stream,i).number < Position(start,stream,j).number
  ensures Position(start,stream,i).epoch <= Position(start,stream,j).epoch <= limit
  ensures stream[i].Update? ==> Position(start,stream,i).epoch < Position(start,stream,j).epoch
  decreases j-i
{
  assert Advances(start,stream,limit,i);
  if i+1 < j {
    StreamOrder(start,stream,limit,i+1,j);
  }
}

lemma DeliveryOrigin(t: Trace, h: Chain, start: Cursor, stream: seq<Entry>, i: nat)
  requires AcceptedStream(t,h,start,stream) && i < |stream| && stream[i].Delivery?
  ensures |stream[i].post.view| == Position(start,stream,i).epoch
  ensures GroupSafe(t,h[..stream[i].epoch]) && SameEpoch(stream[i].post,h)
  ensures stream[i].post.writer.self.keys.sign.Local? ==> Broadcast(stream[i].post) in t
  ensures stream[i].post.id == stream[i].mid && Last(stream[i].post.view).room == stream[i].room
{
  var e := stream[i];
  assert AcceptEntry(t,h,Position(start,stream,i),e);
  var v := h[..e.epoch];
  forall j: nat | j < |v|
    ensures ValidChange(t,v[..j],v[j])
  {
    assert h[..j] == v[..j];
    assert ValidChange(t,h[..j],h[j]);
  }
  Membership(t,v);
}
