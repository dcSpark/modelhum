lemma UnauthorizedSource(code: Code, owned: set<KeyPair>, feasible: set<KeyPair>,
                         log: seq<Enrollment>, device: Identity)
  requires Admissible(code,owned,feasible,log) && device in Acquired(code,log).compared
  requires PairOf(device) !in owned
  ensures exists e <- log :: (e.FromLine? && e.device == device && e.line.disclosed &&
    e.consent.person && Approves(code,device,e.consent))
  decreases |log|
{
  var i := |log|-1;
  var initial := log[..i];
  var e := log[i];
  assert e in log;
  if device in Acquired(code,initial).compared {
    forall x <- initial ensures Evidence(code,owned,x) && Feasible(x,feasible) { assert x in log; }
    UnauthorizedSource(code,owned,feasible,initial,device);
    var a :| a in initial && a.FromLine? && a.device == device && a.line.disclosed &&
             a.consent.person && Approves(code,device,a.consent);
    assert a in log;
    return;
  }
  match e {
    case CompareDevice(x,k) =>
      assert device == x;
      assert code(PairOf(device)) == code(k);
      assert k in owned && PairOf(device) in feasible;
      assert PairOf(device) == k;
    case FromLine(x,t,d) =>
      assert device == x && Approves(code,x,d);
      ApprovalReach(code,owned,feasible,e);
    case _ =>
  }
}

lemma ForeignStartNeedsConsent(code: Code, owned: set<KeyPair>, feasible: set<KeyPair>,
                               log: seq<Enrollment>, s: State, q: Request, worker: nat)
  requires Admissible(code,owned,feasible,log) && Consistent(s)
  requires s.policy.compared == Acquired(code,log).compared && s.policy.modes == Acquired(code,log).wide
  requires Apply(s,Release(q,worker)) != s
  requires PairOf(q.source) !in owned
  ensures exists e <- log :: (e.FromLine? && e.device == q.source && e.line.disclosed &&
    e.consent.person && Approves(code,q.source,e.consent))
{
  OnlyAuthorizedDevice(code,owned,feasible,log,s,q,worker);
  UnauthorizedSource(code,owned,feasible,log,q.source);
}

// Counterexample to the stronger result when a separate line holder
// has the secret and a person approves its valid request.
function ExampleCode(k: KeyPair): nat { k.sign }
lemma DisclosedLine()
  returns (log: seq<Enrollment>, s: State, q: Request, owned: set<KeyPair>, feasible: set<KeyPair>)
  ensures Admissible(ExampleCode,owned,feasible,log) && Consistent(s)
  ensures s.policy.compared == Acquired(ExampleCode,log).compared
  ensures s.policy.modes == Acquired(ExampleCode,log).wide
  ensures CanRelease(s,q,8) && Apply(s,Release(q,8)) != s && q in Apply(s,Release(q,8)).log.running
  ensures PairOf(q.source) !in owned && PairOf(q.source) in feasible && q.source in s.policy.compared
  ensures exists e <- log :: e.FromLine? && e.device == q.source && e.line.disclosed && e.consent.person
{
  var local := Identity(1,1,1,2);
  var added := Identity(1,2,3,4);
  var intended := KeyPair(5,6);
  owned := {intended};
  feasible := {intended,PairOf(added)};
  var approve := FromLine(added,Ticket(intended,true),Consent(true,Absent,true));
  log := [approve];
  assert Binding(ExampleCode,owned,feasible);
  assert Evidence(ExampleCode,owned,approve) && Feasible(approve,feasible);
  assert Acquired(ExampleCode,[]) == InitialPins();
  assert Acquired(ExampleCode,log) == Acquire(InitialPins(),ExampleCode,approve);
  assert Acquired(ExampleCode,log).compared == {added};
  q := Request(1,local,added,0,false);
  var base := State(local,{},Control(true,false,true,{added},{1}),Clear(0));
  s := Apply(base,Reserve(q,8));
  Change(base,Reserve(q,8));
  assert q !in s.log.running;
}

datatype CodeReport = CodeReport(device: Identity, consent: Consent)
type ChannelJudge = CodeReport -> bool

lemma SourceOfDigits(judge: ChannelJudge, who: Identity, code: Code)
  returns (sawDevice: CodeReport, copied: CodeReport)
  ensures sawDevice == copied && !sawDevice.consent.person && sawDevice.device == who
  ensures Approves(code,who,sawDevice.consent) && Approves(code,who,copied.consent)
  ensures !judge(sawDevice) || judge(copied)
{
  sawDevice := CodeReport(who,Consent(false,Printed(code(PairOf(who))),true));
  copied := sawDevice;
}

datatype PendingView = PendingView(request: Request, valid: bool, reportedOpen: bool)
type CancellationJudge = PendingView -> bool
lemma SuppressedCancellation(judge: CancellationJudge)
  returns (s: State, current: PendingView, cancelled: PendingView, open: set<Request>, closed: set<Request>)
  ensures current == cancelled && current.valid && current.reportedOpen
  ensures current.request in open && cancelled.request !in closed
  ensures Consistent(s) && Apply(s,Release(current.request,8)) != s
  ensures !judge(current) || judge(cancelled)
{
  var initial,q := NormalStart();
  s := Apply(initial,Reserve(q,8));
  Change(initial,Reserve(q,8));
  assert q !in s.log.running;
  open,closed := {q},{};
  current := PendingView(q,true,true);
  cancelled := current;
}
