// Slot IDs in this representation are allocation handles. A reservation
// occupies space but does not receive a creation rank until collection.
datatype Book = Book(slots: Table, ticket: map<nat,nat>, shown: map<nat,Name>)

predicate Sound(b: Book) {
  |b.slots| <= 10 && Separated(b.slots) &&
  b.shown.Keys == b.ticket.Keys <= b.slots.Keys &&
  (forall i <- b.ticket :: b.shown[i] == b.slots[i].address &&
    !b.slots[i].legacy && b.slots[i].machine != 0)
}

predicate Compatible(x: Entry, y: Entry) {
  x.address != y.address &&
  (x.address.device != y.address.device ||
    (!x.legacy && !y.legacy && (x.machine == 0 || y.machine == 0 || x.machine == y.machine)))
}

predicate Capacity(a: Table, more: Table) {
  a.Keys !! more.Keys && |a| + |more| <= 10 &&
  Separated(more) && (forall i <- a, j <- more :: Compatible(a[i],more[j]))
}

lemma Fits(a: Table, more: Table)
  requires Separated(a) && Capacity(a,more)
  ensures Separated(a+more) && |a+more| == |a| + |more| <= 10
{
  var c := a+more;
  assert c.Keys == a.Keys + more.Keys;
  forall i,j | i in c && j in c && i != j ensures Compatible(c[i],c[j]) {
    if i in a && j in a { assert a[i].address != a[j].address; }
    else if i in more && j in more { assert more[i].address != more[j].address; }
    else if i in a { assert Compatible(a[i],more[j]); }
    else { assert Compatible(a[j],more[i]); }
  }
}

ghost function Reserve(b: Book, batch: Table, code: nat, shown: map<nat,Name>): Book {
  Book(b.slots+batch,b.ticket+(map i <- batch :: code),b.shown+shown)
}

lemma AtomicReservation(b: Book, batch: Table, code: nat, shown: map<nat,Name>)
  requires Sound(b) && Capacity(b.slots,batch) && 1 <= |batch| <= 6
  requires code !in b.ticket.Values
  requires shown.Keys == batch.Keys
  requires forall i <- batch :: batch[i].address == shown[i] && !batch[i].legacy && batch[i].machine != 0
  ensures var c := Reserve(b,batch,code,shown);
    Sound(c) && (forall i <- batch :: i in c.ticket && c.ticket[i] == code && c.shown[i] == shown[i]) &&
    (forall i <- b.ticket :: i in c.ticket && c.ticket[i] == b.ticket[i] && c.shown[i] == b.shown[i])
{
  Fits(b.slots,batch);
  var additions := map i <- batch :: code;
  assert additions.Keys == batch.Keys;
  var c := Reserve(b,batch,code,shown);
  assert c.ticket.Keys == b.ticket.Keys + batch.Keys;
  assert c.shown.Keys == b.shown.Keys + shown.Keys;
  forall i | i in c.ticket ensures c.shown[i] == c.slots[i].address && !c.slots[i].legacy && c.slots[i].machine != 0 {
    if i !in batch { assert i in b.ticket; }
  }
}

ghost function Held(b: Book, code: nat): set<nat> {
  set i <- b.ticket | b.ticket[i] == code
}

ghost function Collect(b: Book, code: nat): Book {
  Book(b.slots, b.ticket-Held(b,code),b.shown-Held(b,code))
}

ghost function Drop(b: Book, ids: set<nat>): Book {
  Book(b.slots-ids,b.ticket-ids,b.shown-ids)
}

lemma Subtable(a: Table, ids: set<nat>)
  requires Separated(a)
  ensures Separated(a-ids) && |a-ids| <= |a|
{
  assert (a-ids).Keys == a.Keys - ids;
}

lemma ReservedSpace(b: Book, code: nat)
  requires Sound(b)
  ensures var rest := Drop(b,Held(b,code)); var reserved := b.slots-(b.slots.Keys-Held(b,code));
    Sound(rest) && Capacity(rest.slots,reserved) &&
    (forall i <- reserved :: i in b.shown && reserved[i].address == b.shown[i])
{
  var ids := Held(b,code);
  var x := b.slots-ids;
  var y := b.slots-(b.slots.Keys-ids);
  assert ids <= b.slots.Keys;
  Subtable(b.slots,ids);
  Subtable(b.slots,b.slots.Keys-ids);
  assert y.Keys == ids;
  assert x.Keys !! y.Keys && x.Keys+y.Keys == b.slots.Keys;
  forall i,j | i in x && j in y ensures Compatible(x[i],y[j]) {
    assert i != j;
    assert b.slots[i].address != b.slots[j].address;
  }
}

lemma CollectExactlyShown(b: Book, code: nat, other: nat)
  requires Sound(b)
  ensures var c := Collect(b,code);
    Sound(c) && c.slots == b.slots && Held(c,code) == {} && Collect(c,code) == c &&
    (other != code ==> Held(c,other) == Held(b,other)) &&
    (forall i <- Held(b,code) :: i in c.slots && i in b.shown && c.slots[i].address == b.shown[i])
{
  var c := Collect(b,code);
  assert c.ticket.Keys == b.ticket.Keys-Held(b,code);
  assert Held(c,code) == {};
  assert c.ticket - {} == c.ticket && c.shown - {} == c.shown;
  if other != code { assert Held(c,other) == Held(b,other); }
}

lemma CannotStealSlot(b: Book, k: nat, newcomer: Table, j: nat)
  requires Sound(b) && k in b.ticket && j in newcomer
  requires newcomer[j].address == b.shown[k] ||
    (newcomer[j].address.device == b.shown[k].device &&
    newcomer[j].machine != 0 && newcomer[j].machine != b.slots[k].machine)
  ensures !Capacity(b.slots,newcomer)
{
  assert !Compatible(b.slots[k],newcomer[j]);
}

lemma SimultaneousRequests(b: Book, a: Table, c: Table, i: nat, j: nat)
  requires Sound(b) && i in a && j in c && Capacity(b.slots,a)
  requires a[i].machine != 0 && c[j].machine != 0 && a[i].machine != c[j].machine
  requires a[i].address.device == c[j].address.device
  ensures !Capacity(b.slots+a,c)
{
  assert i in b.slots+a;
  assert !Compatible((b.slots+a)[i],c[j]);
}
