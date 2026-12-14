// Keys are opaque public identifiers. Owner is hidden until an independent
// comparison. The same identifier can have a different owner across runs,
// never two owners inside a run.
datatype Principal = Alice | Bob | Service
datatype PublicKey = Key(sign: nat, box: nat)
datatype Certificate =
  AtAddress(key: PublicKey, name: nat, issued: nat)
  | Message(key: PublicKey, id: nat, channel: nat, destination: PublicKey)
  | Roster(key: PublicKey, room: nat, predecessor: nat, members: set<PublicKey>)
  | Approval(key: PublicKey, ticket: nat, joining: PublicKey)
  | InviteGrant(key: PublicKey, room: nat, address: nat, publicToken: nat)
datatype Query =
  Resolve | Poll | Status | Remove | Read | Invite | Default | Post | OpenLink
  | Enroll | RotateToken | Close | Upgrade | Room | History | Logout | Register
datatype Input =
  Local(operation: Query, object: nat) | Clock(tick: nat)
  | Report(operation: Query, values: seq<nat>)
  | Checked(document: Certificate)
  | Compared(key: PublicKey, owner: Principal)
type View = seq<Input>
datatype Hidden =
  Bind(name: nat, machine: nat, key: PublicKey)
  | SetDefault(scope: nat, key: PublicKey) | Retire(key: PublicKey)
  | Deliver(to: PublicKey, id: nat) | Opened(to: PublicKey, id: nat)
  | Store(id: nat) | Disclose(to: PublicKey, key: PublicKey)
  | Authorize(person: Principal, object: nat)
  | AcceptToken(person: Principal, token: nat) | Redeem(machine: nat, object: nat)
  | UseCode(machine: nat, object: nat) | Reserve(machine: nat, name: nat)
  | Admit(channel: nat, key: PublicKey) | Shut(channel: nat)
  | AllowVersion(version: nat) | MoveMail(id: nat, to: PublicKey)
  | CommitVersion(version: nat) | HideRoom(room: nat, key: PublicKey)
  | OnDevice(machine: nat, physical: nat)
  | Serve(secret: nat, person: Principal) | RegisterOld(key: PublicKey, version: nat)
  | ProcessCode(person: Principal, code: nat, tick: nat) | FailedGuess(person: Principal, code: nat, tick: nat)
  | RouteSaved(id: nat, agent: PublicKey) | StartWait(machine: nat, code: nat) | Waiter(network: nat, code: nat) | Allocate(account: Principal, slot: nat)
  | SetContact(person: Principal, agent: PublicKey) | CopyTo(room: nat, agent: PublicKey)
  | AcceptPost(channel: nat, writer: PublicKey, replyTo: nat)
  | Rebind(key: PublicKey, machine: nat) | Delete(id: nat)
datatype World = World(owners: map<PublicKey,Principal>, issued: set<Certificate>,
                       hidden: seq<Hidden>, seen: View)

ghost predicate Possible(w: World) {
  (forall c <- w.issued :: c.key in w.owners) &&
  (forall x <- w.seen :: x.Checked? ==> x.document in w.issued) &&
  (forall x <- w.seen :: x.Compared? ==> x.key in w.owners && w.owners[x.key] == x.owner) &&
  (forall i: nat :: i < |w.hidden| && w.hidden[i].Opened? ==> (Deliver(w.hidden[i].to,w.hidden[i].id) in w.hidden[..i])) &&
  (forall x <- w.hidden :: x.Opened? ==> (
     x.to in w.owners && (exists c <- w.issued :: c.Message? && c.id == x.id && c.destination == x.to))) &&
  (forall x <- w.hidden :: x.Deliver? ==> (exists c <- w.issued :: c.Message? && c.id == x.id)) &&
  (forall x <- w.hidden :: x.Bind? || x.SetDefault? || x.Retire? || x.Admit? ==> x.key in w.owners)
}

// The observer can incorporate arbitrary decision logic and any random tape.
// No hidden component of World is provided to it.
type Observer = (View,nat) -> bool
type Property = World -> bool

ghost predicate Opposite(a: World, b: World, fact: Property) {
  Possible(a) && Possible(b) && a.seen == b.seen && fact(a) != fact(b)
}

ghost function Loss(observer: Observer, fact: Property, world: World, tape: nat): nat {
  if observer(world.seen,tape) == fact(world) then 0 else 1
}

ghost function Errors(observer: Observer, fact: Property, world: World, tapes: seq<nat>): nat
  decreases |tapes|
{
  if |tapes| == 0 then 0 else
    Loss(observer,fact,world,tapes[0]) + Errors(observer,fact,world,tapes[1..])
}

lemma Indistinguishable(a: World, b: World, fact: Property, observer: Observer, tape: nat)
  requires Opposite(a,b,fact)
  ensures Loss(observer,fact,a,tape) + Loss(observer,fact,b,tape) == 1
  ensures !((observer(a.seen,tape) == fact(a)) && (observer(b.seen,tape) == fact(b)))
{}

lemma RandomizedLowerBound(a: World, b: World, fact: Property, observer: Observer, tapes: seq<nat>)
  requires Opposite(a,b,fact)
  ensures Errors(observer,fact,a,tapes) + Errors(observer,fact,b,tapes) == |tapes|
  ensures 2*Errors(observer,fact,a,tapes) >= |tapes| || 2*Errors(observer,fact,b,tapes) >= |tapes|
  decreases |tapes|
{
  if |tapes| > 0 {
    Indistinguishable(a,b,fact,observer,tapes[0]);
    RandomizedLowerBound(a,b,fact,observer,tapes[1..]);
  }
}

lemma AppendPublicEvidence(a: World, b: World, extra: View)
  requires Possible(a) && Possible(b) && a.seen == b.seen
  requires forall x <- extra :: !x.Checked? && !x.Compared?
  ensures Possible(a.(seen := a.seen+extra)) && Possible(b.(seen := b.seen+extra))
  ensures a.seen+extra == b.seen+extra
{
  forall x | x in a.seen+extra
    ensures x.Checked? ==> x.document in a.issued && x.document in b.issued
    ensures x.Compared? ==> x.key in a.owners && x.key in b.owners && a.owners[x.key] == x.owner && b.owners[x.key] == x.owner
  {
    assert x in a.seen || x in extra;
  }
}
