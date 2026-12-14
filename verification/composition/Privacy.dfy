// One transmission varies. Public labels and all other inputs are fixed.
// A fresh encryption coin models the sender's unreproducible KEM randomness.
datatype Trial = Trial(index: nat, recipients: set<C.Key>, request: bool, ticket: nat)
datatype Coin = Ordinary | Fresh(index: nat)
datatype Value = Literal(item: C.Term) | Pair(left: Value, right: Value) | Hashed(arg: Value)
               | Tagged(arg: Value, body: Value) | Encrypted(keys: set<C.Key>, coin: Coin, body: Value)

ghost function Field(c: Trial): C.Term {
  if c.request then C.RequestFields(c.index) else C.Content(c.index)
}

ghost function Plain(c: Trial, x: C.Term): C.Term {
  if c.request then C.Both(x,C.Mac(C.Secret(c.ticket),x)) else x
}

ghost function Challenge(c: Trial): C.Term {
  C.Box(c.recipients,Plain(c,Field(c)))
}

ghost predicate AtSend(t: C.Trace, c: Trial) {
  c.index < |t| && C.LocalOnly(c.recipients) &&
  var e := t[c.index];
  c.recipients == C.Recipients(e) &&
  (if c.request then e.Ask? && e.line.kind == C.Encrypted && c.ticket == e.request.ticket
   else e.Send? || e.Broadcast?)
}

ghost predicate Opaque(c: Trial, x: C.Term)
  decreases x
{
  x == Challenge(c) ||
    (x != Field(c) &&
     (x.Private? ==> x.k.Foreign?) &&
     (x.Both? ==> Opaque(c,x.left) && Opaque(c,x.right)) &&
     (x.Hash? || x.Mac? ==> Opaque(c,x.arg)) &&
     (x.Box? || x.Mac? ==> Opaque(c,x.data)))
}

ghost function Render(c: Trial, word: nat, x: C.Term): Value
  decreases x
{
  if x == Field(c) then Literal(C.Public(word))
  else match x
    case Both(a,b) => Pair(Render(c,word,a),Render(c,word,b))
    case Hash(a) => Hashed(Render(c,word,a))
    case Mac(a,b) => Tagged(Render(c,word,a),Render(c,word,b))
    case Box(keys,data) => Encrypted(keys,if x == Challenge(c) then Fresh(c.index) else Ordinary,Render(c,word,data))
    case _ => Literal(x)
}

// This is an inverse for proof purposes. It is not a relay operation.
ghost function Shape(c: Trial, v: Value): C.Term
  decreases v
{
  match v
    case Literal(x) => x
    case Pair(a,b) => C.Both(Shape(c,a),Shape(c,b))
    case Hashed(a) => C.Hash(Shape(c,a))
    case Tagged(a,b) => C.Mac(Shape(c,a),Shape(c,b))
    case Encrypted(keys,coin,body) => if coin.Fresh? then Challenge(c) else C.Box(keys,Shape(c,body))
}

lemma RecoverShape(c: Trial, word: nat, x: C.Term)
  requires Opaque(c,x)
  ensures Shape(c,Render(c,word,x)) == x
  decreases x
{
  if x == Challenge(c) {
    assert Render(c,word,x).coin == Fresh(c.index);
  } else {
    match x {
      case Both(a,b) => RecoverShape(c,word,a); RecoverShape(c,word,b);
      case Hash(a) => RecoverShape(c,word,a);
      case Mac(a,b) => RecoverShape(c,word,a); RecoverShape(c,word,b);
      case Box(keys,data) => RecoverShape(c,word,data);
      case _ =>
    }
  }
}

lemma OtherRequest(c: Trial, i: nat, secret: nat, sealed: bool, keys: set<C.Key>)
  requires !c.request || i != c.index
  ensures var x := C.RequestFields(i); var body := C.Both(x,C.Mac(C.Secret(secret),x));
    Opaque(c,C.Both(C.Hash(C.Secret(secret)),if sealed then C.Box(keys,body) else body))
{
  var x := C.RequestFields(i);
  assert Opaque(c,x) && Opaque(c,C.Secret(secret));
  assert Opaque(c,C.Mac(C.Secret(secret),x));
  var body := C.Both(x,C.Mac(C.Secret(secret),x));
  assert Opaque(c,body) && Opaque(c,C.Box(keys,body));
  assert Opaque(c,C.Hash(C.Secret(secret)));
}

lemma WireShape(t: C.Trace, c: Trial, i: nat)
  requires AtSend(t,c) && i < |t|
  ensures Opaque(c,C.Wire(t[i],i))
  ensures i == c.index ==> C.Wire(t[i],i).Both? && C.Wire(t[i],i).right == Challenge(c)
{
  var e := t[i];
  if i == c.index {
    assert C.Wire(e,i).Both? && C.Wire(e,i).right == Challenge(c);
    assert Opaque(c,Challenge(c));
  } else if e.Ask? {
    OtherRequest(c,i,e.request.ticket,e.line.kind == C.Encrypted,C.Recipients(e));
  } else if e.Send? || e.Broadcast? {
    assert Opaque(c,C.Content(i));
    assert Opaque(c,C.Box(C.Recipients(e),C.Content(i)));
  }
}

ghost function Open(x: Value, k: Value): Value {
  if x.Encrypted? && k.Literal? && k.item.Private? && k.item.k in x.keys then x.body
  else Literal(C.Public(0))
}

ghost function Evaluate(t: C.Trace, c: Trial, word: nat, r: C.Recipe): Value
  decreases r
{
  match r
    case Observe(i) => if i < |t| then Render(c,word,C.Wire(t[i],i)) else Literal(C.Public(0))
    case Published(i) => if i < |t| then Literal(C.PublishedTerm(t[i])) else Literal(C.Public(0))
    case Sign(a,e) =>
      var key := Evaluate(t,c,word,a);
      if key.Literal? && key.item.Private? then Literal(C.Signature(key.item.k,e)) else Literal(C.Public(0))
    case Guess(n) => Literal(C.Public(n))
    case Own(n) => Literal(C.Private(C.Foreign(n)))
    case Combine(a,b) => Pair(Evaluate(t,c,word,a),Evaluate(t,c,word,b))
    case Project(a,f) =>
      var x := Evaluate(t,c,word,a);
      if x.Pair? then (if f then x.left else x.right) else Literal(C.Public(0))
    case Digest(a) => Hashed(Evaluate(t,c,word,a))
    case Authenticate(a,b) => Tagged(Evaluate(t,c,word,a),Evaluate(t,c,word,b))
    case Encrypt(keys,a) => Encrypted(keys,Ordinary,Evaluate(t,c,word,a))
    case Decrypt(a,b) => Open(Evaluate(t,c,word,a),Evaluate(t,c,word,b))
}

lemma RenderKey(c: Trial, word: nat, x: C.Term)
  ensures var v := Render(c,word,x);
    (v.Literal? && v.item.Private?) <==> x.Private?
  ensures x.Private? ==> Render(c,word,x) == Literal(x)
{
  match x {
    case Public(_) =>
    case Private(_) =>
    case Secret(_) =>
    case RequestFields(_) =>
    case Content(_) =>
    case Signature(_,_) =>
    case _ =>
  }
}

lemma SealChoice(c: Trial, word: nat, keys: set<C.Key>, x: C.Term)
  requires Opaque(c,x)
  ensures Opaque(c,C.Box(keys,x))
  ensures Render(c,word,C.Box(keys,x)) == Encrypted(keys,Ordinary,Render(c,word,x))
{
  if c.request && x == Plain(c,Field(c)) {
    assert x.Both? && x.left == Field(c);
    assert Opaque(c,x.left);
  }
  assert x != Plain(c,Field(c));
}

lemma Opening(c: Trial, word: nat, x: C.Term, y: C.Term)
  requires C.LocalOnly(c.recipients) && Opaque(c,x) && Opaque(c,y)
  ensures var z := if x.Box? && y.Private? && y.k in x.slots then x.data else C.Public(0);
    Opaque(c,z) && Open(Render(c,word,x),Render(c,word,y)) == Render(c,word,z)
{
  RenderKey(c,word,y);
  if x.Box? {
    assert Render(c,word,x).Encrypted? && Render(c,word,x).keys == x.slots;
    if y.Private? && y.k in x.slots {
      assert y.k.Foreign? && y.k !in c.recipients;
      assert x != Challenge(c) && Opaque(c,x.data);
      assert Render(c,word,x).body == Render(c,word,x.data);
    }
  } else { assert !Render(c,word,x).Encrypted?; }
}

lemma EvaluateSymbolically(t: C.Trace, c: Trial, r: C.Recipe, word: nat)
  requires AtSend(t,c)
  ensures Opaque(c,C.Learn(t,r))
  ensures Evaluate(t,c,word,r) == Render(c,word,C.Learn(t,r))
  decreases r
{
  match r
    case Observe(i) =>
      if i < |t| { WireShape(t,c,i); }
    case Published(i) =>
      if i < |t| {
        var x := C.PublishedTerm(t[i]);
        assert x.Signature? || x.Public?;
        assert Render(c,word,x) == Literal(x) && Opaque(c,x);
      }
    case Guess(_) =>
    case Own(_) =>
    case Sign(a,e) =>
      EvaluateSymbolically(t,c,a,word);
      RenderKey(c,word,C.Learn(t,a));
    case Combine(a,b) =>
      EvaluateSymbolically(t,c,a,word);
      EvaluateSymbolically(t,c,b,word);
    case Project(a,f) =>
      EvaluateSymbolically(t,c,a,word);
      assert Render(c,word,C.Learn(t,a)).Pair? == C.Learn(t,a).Both?;
    case Digest(a) => EvaluateSymbolically(t,c,a,word);
    case Authenticate(a,b) =>
      EvaluateSymbolically(t,c,a,word);
      EvaluateSymbolically(t,c,b,word);
    case Encrypt(keys,a) =>
      EvaluateSymbolically(t,c,a,word);
      SealChoice(c,word,keys,C.Learn(t,a));
    case Decrypt(a,b) =>
      EvaluateSymbolically(t,c,a,word);
      EvaluateSymbolically(t,c,b,word);
      Opening(c,word,C.Learn(t,a),C.Learn(t,b));
}

lemma Equality(t: C.Trace, c: Trial, r: C.Recipe, s: C.Recipe, word: nat)
  requires AtSend(t,c)
  ensures (Evaluate(t,c,word,r) == Evaluate(t,c,word,s)) <==> (C.Learn(t,r) == C.Learn(t,s))
{
  EvaluateSymbolically(t,c,r,word);
  EvaluateSymbolically(t,c,s,word);
  RecoverShape(c,word,C.Learn(t,r));
  RecoverShape(c,word,C.Learn(t,s));
}

// Later computations can depend on every earlier comparison.
datatype Experiment = Result(value: bool) | Test(a: C.Recipe, b: C.Recipe, same: Experiment, different: Experiment)

ghost function Answer(t: C.Trace, c: Trial, word: nat, plan: Experiment): bool
  decreases plan
{
  match plan
    case Result(value) => value
    case Test(a,b,same,different) =>
      if Evaluate(t,c,word,a) == Evaluate(t,c,word,b)
      then Answer(t,c,word,same) else Answer(t,c,word,different)
}

lemma Independent(t: C.Trace, c: Trial, left: nat, right: nat, plan: Experiment)
  requires AtSend(t,c)
  ensures Answer(t,c,left,plan) == Answer(t,c,right,plan)
  decreases plan
{
  if plan.Test? {
    Equality(t,c,plan.a,plan.b,left);
    Equality(t,c,plan.a,plan.b,right);
    if C.Learn(t,plan.a) == C.Learn(t,plan.b) {
      Independent(t,c,left,right,plan.same);
    } else {
      Independent(t,c,left,right,plan.different);
    }
  }
}

ghost function ForSend(t: C.Trace, i: nat): Trial
  requires i < |t|
{
  var e := t[i];
  Trial(i,C.Recipients(e),e.Ask?,if e.Ask? then e.request.ticket else 0)
}

lemma ProtectedTrial(f: Encoding, h: History, i: nat)
  requires Valid(f,h) && i < |h.events| && C.ProtectedSend(h.events[..i],h.events[i])
  ensures AtSend(h.events,ForSend(h.events,i))
{
  FiniteSecurity(f,h,i,C.Guess(0),0);
  assert C.LocalOnly(C.Recipients(h.events[i]));
}

lemma PrivateChoice(f: Encoding, h: History, i: nat, left: nat, right: nat, plan: Experiment)
  requires Valid(f,h) && i < |h.events| && C.ProtectedSend(h.events[..i],h.events[i])
  ensures var t := h.events; var c := ForSend(t,i);
    Answer(t,c,left,plan) == Answer(t,c,right,plan)
{
  ProtectedTrial(f,h,i);
  Independent(h.events,ForSend(h.events,i),left,right,plan);
}

lemma ReaderSeesChoice(t: C.Trace, i: nat, k: C.Key, word: nat)
  requires i < |t| && (t[i].Send? || t[i].Broadcast? || (t[i].Ask? && t[i].line.kind == C.Encrypted))
  requires k in C.Recipients(t[i])
  ensures var c := ForSend(t,i);
    var box := Evaluate(t,c,word,C.Project(C.Observe(i),false));
    var clear := Open(box,Literal(C.Private(k)));
    if t[i].Ask? then clear.Pair? && clear.left == Literal(C.Public(word))
    else clear == Literal(C.Public(word))
{
  var c := ForSend(t,i);
  var sent := C.Wire(t[i],i);
  assert sent.Both? && sent.right == Challenge(c);
  assert Render(c,word,sent).right == Render(c,word,Challenge(c));
  assert Render(c,word,Field(c)) == Literal(C.Public(word));
  var body := Plain(c,Field(c));
  var observed := Evaluate(t,c,word,C.Observe(i));
  assert observed == Render(c,word,sent) && observed.Pair?;
  var box := Evaluate(t,c,word,C.Project(C.Observe(i),false));
  assert box == observed.right == Render(c,word,Challenge(c));
  assert box.Encrypted? && box.keys == c.recipients;
  assert Open(box,Literal(C.Private(k))) == Render(c,word,body);
}

lemma FirstUseDistinguishes(left: nat, right: nat)
  returns (t: C.Trace, plan: Experiment)
  requires left != right
  ensures C.Run(t) && |t| == 3 && t[2].Send?
  ensures Answer(t,ForSend(t,2),left,plan) && !Answer(t,ForSend(t,2),right,plan)
{
  t := C.FirstContact();
  var box := C.Project(C.Observe(2),false);
  var read := C.Decrypt(box,C.Own(2));
  var c := ForSend(t,2);
  assert C.Learn(t,box) == C.Box(C.Recipients(t[2]),C.Content(2));
  assert C.Learn(t,read) == C.Content(2);
  assert C.Foreign(2) in C.Recipients(t[2]);
  ReaderSeesChoice(t,2,C.Foreign(2),left);
  ReaderSeesChoice(t,2,C.Foreign(2),right);
  assert Evaluate(t,c,left,C.Own(2)) == Literal(C.Private(C.Foreign(2)));
  assert Evaluate(t,c,right,C.Own(2)) == Literal(C.Private(C.Foreign(2)));
  assert Evaluate(t,c,left,read) == Literal(C.Public(left));
  assert Evaluate(t,c,right,read) == Literal(C.Public(right));
  plan := Test(read,C.Guess(left),Result(true),Result(false));
}

function Horizon(plan: Experiment): nat
  decreases plan
{
  if plan.Result? then 0 else
  Maximum(Maximum(Width(plan.a),Width(plan.b)),Maximum(Horizon(plan.same),Horizon(plan.different)))
}

lemma SameEvaluation(x: C.Trace, y: C.Trace, c: Trial, word: nat, r: C.Recipe)
  requires x <= y && Width(r) <= |x| && AtSend(x,c) && AtSend(y,c)
  ensures Evaluate(x,c,word,r) == Evaluate(y,c,word,r)
{
  EnoughEvents(x,y,r);
  EvaluateSymbolically(x,c,r,word);
  EvaluateSymbolically(y,c,r,word);
}

lemma SameAnswer(x: C.Trace, y: C.Trace, c: Trial, word: nat, plan: Experiment)
  requires x <= y && Horizon(plan) <= |x| && AtSend(x,c) && AtSend(y,c)
  ensures Answer(x,c,word,plan) == Answer(y,c,word,plan)
  decreases plan
{
  if plan.Test? {
    SameEvaluation(x,y,c,word,plan.a);
    SameEvaluation(x,y,c,word,plan.b);
    if Evaluate(x,c,word,plan.a) == Evaluate(x,c,word,plan.b) {
      SameAnswer(x,y,c,word,plan.same);
    } else {
      SameAnswer(x,y,c,word,plan.different);
    }
  }
}

lemma LifetimePrivacy(f: Encoding, run: Stream, i: nat, left: nat, right: nat, plan: Experiment, later: nat)
  requires Continues(f,run)
  requires C.ProtectedSend(run(i+1).events[..i],run(i+1).events[i])
  requires i < later && Horizon(plan) <= later
  ensures var small := run(Maximum(i+1,Horizon(plan))).events; var big := run(later).events;
    var c := ForSend(small,i);
    Answer(small,c,left,plan) == Answer(big,c,right,plan)
{
  var n := Maximum(i+1,Horizon(plan));
  Includes(f,run,i+1,n);
  Includes(f,run,n,later);
  var small := run(n); var big := run(later);
  assert small.events[i] == run(i+1).events[i] && small.events[..i] == run(i+1).events[..i];
  PrefixValid(f,run,n);
  ProtectedTrial(f,small,i);
  var c := ForSend(small.events,i);
  assert small.events[i] == big.events[i];
  assert AtSend(big.events,c);
  SameAnswer(small.events,big.events,c,left,plan);
  Independent(big.events,c,left,right,plan);
}
