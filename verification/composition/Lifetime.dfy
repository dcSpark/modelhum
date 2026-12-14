datatype History = History(events: C.Trace, packets: seq<C.Recipe>, evidence: seq<Evidence>)

ghost predicate Valid(f: Encoding, h: History) {
  Scheduled(h.events,h.packets,h.evidence) && SourceDocuments(f,h.events,h.evidence)
}

ghost predicate Prefix(a: History, b: History) {
  a.events <= b.events && a.packets <= b.packets && a.evidence <= b.evidence
}

ghost predicate SecureAt(f: Encoding, h: History, i: nat) {
  var t := h.events; var ws := h.evidence;
  i < |t| == |ws| && C.SafeStep(t[..i],t[i]) && Qualified(t[..i],t[i],ws[i]) &&
  (t[i].Finish? ==> exists ask: nat, pin: nat, pub: nat :: Joined(f,t,ws,ask,pin,pub,i)) &&
  (t[i].Launch? ==> forall j: nat :: (i < j < |t| && t[j].Launch? &&
    t[j].letter.dest.keys == t[i].letter.dest.keys) ==> t[i].letter.id != t[j].letter.id)
}

ghost predicate HiddenAt(t: C.Trace, i: nat, value: C.Term, secret: nat) {
  i < |t| && value != C.Private(C.Local(secret)) && value != C.Secret(secret) &&
  (C.ProtectedSend(t[..i],t[i]) ==>
    if t[i].Ask? then value != C.RequestFields(i) && value != C.Mac(C.Secret(t[i].request.ticket),C.RequestFields(i))
    else value != C.Content(i))
}

lemma FiniteSecurity(f: Encoding, h: History, i: nat, r: C.Recipe, n: nat)
  requires Valid(f,h) && i < |h.events|
  ensures C.PacketRun(h.events,h.packets) && C.Run(h.events)
  ensures SecureAt(f,h,i) && HiddenAt(h.events,i,C.Learn(h.events,r),n)
{
  var t := h.events; var ws := h.evidence;
  ScheduledSecurity(t,h.packets,ws,i,r,n);
  if t[i].Finish? {
    ScheduledRun(t,h.packets,ws);
    var ask,pin,pub := EnrollmentAgreement(f,t,h.packets,ws,i);
    assert Joined(f,t,ws,ask,pin,pub,i);
  }
  if t[i].Ask? && t[i].line.kind == C.Encrypted {
    assert C.LocalOnly(C.Recipients(t[i]));
    C.NoDerivation(t,r,C.Mac(C.Secret(t[i].request.ticket),C.RequestFields(i)));
  }
}

// A computation has finite syntax. Its last observation gives a prefix
// that suffices even for a relay that continues running forever.
function Maximum(a: nat, b: nat): nat { if a > b then a else b }

function Width(r: C.Recipe): nat
  decreases r
{
  match r
    case Observe(i) => i+1
    case Published(i) => i+1
    case Guess(_) => 0
    case Own(_) => 0
    case Sign(a,_) => Width(a)
    case Combine(a,b) => Maximum(Width(a),Width(b))
    case Project(a,_) => Width(a)
    case Digest(a) => Width(a)
    case Authenticate(a,b) => Maximum(Width(a),Width(b))
    case Encrypt(_,a) => Width(a)
    case Decrypt(a,b) => Maximum(Width(a),Width(b))
}

lemma EnoughEvents(x: C.Trace, y: C.Trace, r: C.Recipe)
  requires x <= y && Width(r) <= |x|
  ensures C.Learn(x,r) == C.Learn(y,r)
  decreases r
{
  match r
    case Observe(i) => assert x[i] == y[i];
    case Published(i) => assert x[i] == y[i];
    case Guess(_) =>
    case Own(_) =>
    case Sign(a,_) => EnoughEvents(x,y,a);
    case Combine(a,b) => EnoughEvents(x,y,a); EnoughEvents(x,y,b);
    case Project(a,_) => EnoughEvents(x,y,a);
    case Digest(a) => EnoughEvents(x,y,a);
    case Authenticate(a,b) => EnoughEvents(x,y,a); EnoughEvents(x,y,b);
    case Encrypt(_,a) => EnoughEvents(x,y,a);
    case Decrypt(a,b) => EnoughEvents(x,y,a); EnoughEvents(x,y,b);
}

type Stream = nat -> History

opaque ghost predicate Extending(run: Stream) {
  forall n: nat :: Prefix(run(n),run(n+1))
}

opaque ghost predicate ValidPrefixes(f: Encoding, run: Stream) {
  forall n: nat :: Valid(f,run(n))
}

ghost predicate Continues(f: Encoding, run: Stream) {
  Extending(run) && ValidPrefixes(f,run) &&
  forall n: nat :: |run(n).events| == n == |run(n).packets| == |run(n).evidence|
}

lemma PrefixValid(f: Encoding, run: Stream, n: nat)
  requires Continues(f,run)
  ensures Valid(f,run(n))
{ reveal ValidPrefixes(); }

lemma ExtendsByOne(run: Stream, n: nat)
  requires Extending(run)
  ensures Prefix(run(n),run(n+1))
{ reveal Extending(); }

lemma Includes(f: Encoding, run: Stream, i: nat, n: nat)
  requires Continues(f,run) && i <= n
  ensures Prefix(run(i),run(n))
  decreases n-i
{
  if i < n {
    Includes(f,run,i,n-1);
    ExtendsByOne(run,n-1);
  }
}

ghost function Computed(run: Stream, r: C.Recipe): C.Term {
  C.Learn(run(Width(r)).events,r)
}

lemma StartsInHistory(f: Encoding, h: History, i: nat, j: nat)
  requires Valid(f,h) && i < j < |h.events|
  requires h.events[i].Launch? && h.events[j].Launch?
  requires h.events[i].letter.dest.keys == h.events[j].letter.dest.keys
  ensures h.events[i].letter.id != h.events[j].letter.id
{
  NoRepeatedLaunch(h.events,h.packets,h.evidence,i,j);
}

lemma DifferentLaterStart(f: Encoding, run: Stream, i: nat, j: nat)
  requires Continues(f,run) && i < j
  requires run(i+1).events[i].Launch? && run(j+1).events[j].Launch?
  requires run(i+1).events[i].letter.dest.keys == run(j+1).events[j].letter.dest.keys
  ensures run(i+1).events[i].letter.id != run(j+1).events[j].letter.id
{
  Includes(f,run,i+1,j+1);
  var later := run(j+1);
  assert later.events[i] == run(i+1).events[i];
  PrefixValid(f,run,j+1);
  StartsInHistory(f,later,i,j);
}

lemma LifetimeSecurity(f: Encoding, run: Stream, i: nat, r: C.Recipe, secret: nat)
  requires Continues(f,run)
  ensures SecureAt(f,run(i+1),i)
  ensures HiddenAt(run(i+1).events,i,Computed(run,r),secret)
{
  PrefixValid(f,run,i+1);
  var x := run(i+1);
  FiniteSecurity(f,x,i,r,secret);
  var n := Maximum(i+1,Width(r));
  var y := run(n);
  Includes(f,run,i+1,n);
  Includes(f,run,Width(r),n);
  EnoughEvents(run(Width(r)).events,y.events,r);
  PrefixValid(f,run,n);
  FiniteSecurity(f,y,i,r,secret);
  assert x.events[i] == y.events[i] && x.events[..i] == y.events[..i];
  assert HiddenAt(x.events,i,Computed(run,r),secret);
}

ghost function Pad<T>(xs: seq<T>, extra: T, n: nat): seq<T> {
  if n <= |xs| then xs[..n] else xs+seq(n-|xs|,i => extra)
}

ghost function Wait(h: History, n: nat): History {
  History(Pad(h.events,C.Relay,n), Pad(h.packets,C.Guess(0),n), Pad(h.evidence,LocalInput,n))
}

lemma PadStep<T>(xs: seq<T>, extra: T, n: nat)
  ensures |Pad(xs,extra,n)| == n
  ensures Pad(xs,extra,n) <= Pad(xs,extra,n+1)
  ensures n <= |xs| ==> Pad(xs,extra,n) <= xs
  ensures n > |xs| ==> xs <= Pad(xs,extra,n)
  ensures forall j: nat :: |xs| <= j < n ==> Pad(xs,extra,n)[j] == extra
{
  if n >= |xs| {
    var short := seq(n-|xs|,i => extra);
    var long := seq(n+1-|xs|,i => extra);
    assert long[..|short|] == short;
    assert Pad(xs,extra,n) == xs+short;
    assert Pad(xs,extra,n+1)[..n] == xs+long[..|short|];
    forall j: nat | |xs| <= j < n
      ensures Pad(xs,extra,n)[j] == extra
    { assert Pad(xs,extra,n)[j] == short[j-|xs|]; }
  }
}

lemma BeforeEnd<T>(xs: seq<T>, extra: T, n: nat, i: nat)
  requires i < n && i < |xs|
  ensures |Pad(xs,extra,n)| == n && Pad(xs,extra,n)[..i+1] == xs[..i+1]
{
  PadStep(xs,extra,n);
}

lemma WaitingPrefix(f: Encoding, h: History, n: nat)
  requires Valid(f,h)
  ensures Valid(f,Wait(h,n)) && |Wait(h,n).events| == n && Prefix(Wait(h,n),Wait(h,n+1))
{
  var t := h.events; var p := h.packets; var w := h.evidence;
  var y := Wait(h,n);
  PadStep(t,C.Relay,n); PadStep(p,C.Guess(0),n); PadStep(w,LocalInput,n);
  var u := y.events; var qs := y.packets; var ws := y.evidence;
  forall i: nat | i < n
    ensures Authored(f,u[..i],u[i],ws[i])
    ensures var e := u[i]; var a := ws[i];
      if !e.Launch? then Transition(u[..i],e,qs[i],a)
      else (a.Launch? && AtGate(u[..i],e.letter,e.limits,a.gate) &&
        Connected(u,ws,i) && AcceptedLetter(u[..i],e.letter,qs[i],a.direct))
  {
    if i < |t| {
      BeforeEnd(t,C.Relay,n,i); BeforeEnd(p,C.Guess(0),n,i); BeforeEnd(w,LocalInput,n,i);
      SamePrefixAt(t,p,w,u,qs,ws,i);
      assert Authored(f,t[..i],t[i],w[i]);
    } else { assert u[i] == C.Relay && ws[i] == LocalInput; }
  }
}

lemma WaitForever(f: Encoding, h: History) returns (run: Stream)
  requires Valid(f,h)
  ensures Continues(f,run) && (forall n: nat :: run(n) == Wait(h,n))
  ensures run(|h.events|) == h
{
  run := (n: nat) => Wait(h,n);
  forall n: nat ensures Valid(f,run(n)) && |run(n).events| == n && Prefix(run(n),run(n+1)) {
    WaitingPrefix(f,h,n);
  }
  assert Extending(run) by { reveal Extending(); }
  assert ValidPrefixes(f,run) by { reveal ValidPrefixes(); }
  forall n: nat ensures |run(n).events| == n == |run(n).packets| == |run(n).evidence| {
    assert Valid(f,run(n));
  }
  assert h.events[..|h.events|] == h.events;
  assert h.packets[..|h.events|] == h.packets && h.evidence[..|h.events|] == h.evidence;
}
