// A-23. Authenticated request fields arrive from the matching invitation
// proof. 'owned' identifies the devices compared through a separate channel.
// No trust bit from a browser or a relay is used as a comparison.
datatype KeyPair = KeyPair(sign: nat, box: nat)
function PairOf(x: Identity): KeyPair { KeyPair(x.sign,x.box) }
type Code = KeyPair -> nat
datatype Display = Absent | Printed(number: nat)
datatype Ticket = Ticket(target: KeyPair, disclosed: bool)
datatype Consent = Consent(person: bool, shown: Display, allow: bool)
datatype Enrollment =
    FromLogin(device: Identity) | FromDirectory(device: Identity)
  | CompareDevice(device: Identity, actual: KeyPair)
  | FromLine(device: Identity, line: Ticket, consent: Consent)
  | RejectKey(device: Identity) | ForgetKey(device: Identity)
  | SetModes(person: bool, on: bool) | SignOut

datatype Record = Record(compared: set<Identity>, blocked: set<KeyPair>, wide: bool, exposed: bool)
function InitialPins(): Record { Record({},{},false,false) }

ghost predicate Approves(code: Code, who: Identity, d: Consent) {
  d.allow && ((d.shown.Absent? && d.person) ||
             (d.shown.Printed? && d.shown.number == code(PairOf(who))))
}

ghost predicate Evidence(code: Code, owned: set<KeyPair>, e: Enrollment) {
  match e
    case FromLine(x,t,d) =>
      t.target in owned && (t.disclosed || PairOf(x) == t.target) &&
      (!d.person && d.shown.Printed? ==> exists k <- owned :: code(k) == d.shown.number)
    case CompareDevice(_,actual) => actual in owned
    case _ => true
}

ghost predicate Binding(code: Code, owned: set<KeyPair>, feasible: set<KeyPair>) {
  forall k <- owned, q <- feasible :: code(k) == code(q) ==> k == q
}

function Exclude(s: set<Identity>, k: KeyPair): set<Identity> {
  set x <- s | PairOf(x) != k
}

function MarkDifferent(s: Record, k: KeyPair): Record {
  s.(compared:=Exclude(s.compared,k),blocked:=s.blocked+{k})
}

ghost function Acquire(s: Record, code: Code, e: Enrollment): Record {
  match e
    case FromLogin(_) => s
    case FromDirectory(_) => s
    case CompareDevice(x,actual) =>
      if code(PairOf(x)) == code(actual) then
        s.(compared:=s.compared+{x},blocked:=s.blocked-{PairOf(x)})
      else MarkDifferent(s,PairOf(x))
    case FromLine(x,t,d) =>
      if Approves(code,x,d) && PairOf(x) !in s.blocked then
        s.(compared:=s.compared+{x},exposed:=s.exposed || t.disclosed)
      else s
    case RejectKey(x) => MarkDifferent(s,PairOf(x))
    case ForgetKey(x) => s.(compared:=Exclude(s.compared,PairOf(x)))
    case SetModes(person,on) => if on && !person then s else s.(wide:=on)
    case SignOut => InitialPins()
}

ghost predicate SoundPins(s: Record, owned: set<KeyPair>) {
  forall x <- s.compared :: PairOf(x) !in s.blocked && (s.exposed || PairOf(x) in owned)
}

ghost predicate Feasible(e: Enrollment, keys: set<KeyPair>) {
  e.FromLine? || e.CompareDevice? ==> PairOf(e.device) in keys
}

lemma ApprovalReach(code: Code, owned: set<KeyPair>, feasible: set<KeyPair>, e: Enrollment)
  requires Binding(code,owned,feasible) && Evidence(code,owned,e) && Feasible(e,feasible)
  requires e.FromLine? && Approves(code,e.device,e.consent)
  ensures PairOf(e.device) in owned || (e.line.disclosed && e.consent.person)
  ensures !e.consent.person ==> e.consent.shown == Printed(code(PairOf(e.device))) && PairOf(e.device) in owned
{
  if !e.consent.person {
    var k :| k in owned && code(k) == e.consent.shown.number;
    assert k == PairOf(e.device);
  }
}

lemma AcquireStep(s: Record, code: Code, owned: set<KeyPair>, feasible: set<KeyPair>, e: Enrollment)
  requires SoundPins(s,owned) && Binding(code,owned,feasible) && Evidence(code,owned,e) && Feasible(e,feasible)
  ensures SoundPins(Acquire(s,code,e),owned)
  ensures e.FromLogin? || e.FromDirectory? ==> Acquire(s,code,e) == s
  ensures !s.wide && Acquire(s,code,e).wide ==> e.SetModes? && e.on && e.person
  ensures !s.exposed && Acquire(s,code,e).exposed ==> e.FromLine? && e.line.disclosed
{
  match e {
    case CompareDevice(x,k) =>
      if code(PairOf(x)) == code(k) { assert PairOf(x) == k; }
    case FromLine(x,t,d) =>
      if Approves(code,x,d) { ApprovalReach(code,owned,feasible,e); }
    case _ =>
  }
}

ghost predicate Admissible(code: Code, owned: set<KeyPair>, feasible: set<KeyPair>, log: seq<Enrollment>) {
  Binding(code,owned,feasible) &&
  forall e <- log :: Evidence(code,owned,e) && Feasible(e,feasible)
}

ghost function Acquired(code: Code, log: seq<Enrollment>): Record
  decreases |log|
{
  if |log| == 0 then InitialPins()
  else Acquire(Acquired(code,log[..|log|-1]),code,log[|log|-1])
}

lemma AcquiredAuthority(code: Code, owned: set<KeyPair>, feasible: set<KeyPair>, log: seq<Enrollment>)
  requires Admissible(code,owned,feasible,log)
  ensures SoundPins(Acquired(code,log),owned)
  ensures Acquired(code,log).exposed ==> exists e <- log :: e.FromLine? && e.line.disclosed
  ensures Acquired(code,log).wide ==> SetModes(true,true) in log
  decreases |log|
{
  if |log| > 0 {
    var i := |log|-1;
    var initial := log[..i];
    var last := log[i];
    assert last in log && log == initial + [last];
    forall e <- initial ensures Evidence(code,owned,e) && Feasible(e,feasible) {
      assert e in log;
    }
    AcquiredAuthority(code,owned,feasible,initial);
    AcquireStep(Acquired(code,initial),code,owned,feasible,last);
    if Acquired(code,initial).exposed {
      var prior :| prior in initial && prior.FromLine? && prior.line.disclosed;
      assert prior in log;
    }
  }
}

lemma OnlyAuthorizedDevice(code: Code, owned: set<KeyPair>, feasible: set<KeyPair>, log: seq<Enrollment>,
                           s: State, q: Request, worker: nat)
  requires Admissible(code,owned,feasible,log) && Consistent(s)
  requires s.policy.compared == Acquired(code,log).compared && s.policy.modes == Acquired(code,log).wide
  requires Apply(s,Release(q,worker)) != s
  ensures q.source.account == s.here.account && q.source.machine != s.here.machine
  ensures q.source in Acquired(code,log).compared && PairOf(q.source) !in Acquired(code,log).blocked
  ensures q.wide ==> SetModes(true,true) in log
  ensures PairOf(q.source) !in owned ==> exists e <- log :: e.FromLine? && e.line.disclosed
{
  OnRelease(s,q,worker);
  AcquiredAuthority(code,owned,feasible,log);
}
