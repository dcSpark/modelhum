// One client generation. The local log contains attempts, including
// messages the relay never received. A receipt has no authority to
// choose the origin port, or to erase an unsuccessful attempt.
datatype DispatchState = DispatchState(history: seq<ChannelInput>, published: set<Note>, acked: set<nat>)
datatype DispatchStep = Prepare(input: ChannelInput) | Post(id: nat) | Confirm(id: nat, route: Letter)
                      | Reject(id: nat) | Stopped | OmitReceipt

ghost predicate Attributed(d: Dialog, x: DispatchState) {
  var s := ChannelAfter(d,x.history);
  Wired(d,s) && x.acked <= s.mail.Keys &&
  (forall n <- x.published :: n.msg.id in s.mail && s.mail[n.msg.id] == n)
}

ghost function Dispatch(d: Dialog, x: DispatchState, e: DispatchStep): DispatchState {
  var s := ChannelAfter(d,x.history);
  match e
    case Prepare(c) => x.(history:=x.history+[c])
    case Post(i) =>
      if i in s.mail then x.(published:=x.published+{s.mail[i]}) else x
    case Confirm(i,m) =>
      if i in s.mail && s.mail[i] in x.published && m.id == i && m.thread == d.thread &&
         m.dest.addr == s.mail[i].msg.dest.addr
      then x.(acked:=x.acked+{i}) else x
    case Reject(_) => x
    case Stopped => x
    case OmitReceipt => x
}

lemma AttributionStep(d: Dialog, x: DispatchState, e: DispatchStep)
  requires Attributed(d,x)
  ensures Attributed(d,Dispatch(d,x,e))
  ensures x.published <= Dispatch(d,x,e).published
  ensures e.Post? && e.id !in ChannelAfter(d,x.history).mail ==> Dispatch(d,x,e) == x
  ensures e.Confirm? || e.Reject? || e.Stopped? || e.OmitReceipt? ==>
    Dispatch(d,x,e).history == x.history && Dispatch(d,x,e).published == x.published
{
  var s := ChannelAfter(d,x.history);
  var y := Dispatch(d,x,e);
  match e {
    case Prepare(c) =>
      ChannelStep(d,s,c);
      assert y.history[..|y.history|-1] == x.history && y.history[|y.history|-1] == c;
      var t := ChannelAfter(d,y.history);
      assert t == ApplyChannel(d,s,c);
      assert s.mail.Keys <= t.mail.Keys;
      forall n <- y.published
        ensures n.msg.id in t.mail && t.mail[n.msg.id] == n
      {
        assert s.mail[n.msg.id] == n;
      }
    case Post(i) =>
      if i in s.mail { assert s.mail[i].msg.id == i; }
    case Confirm(_,_) =>
    case Reject(_) =>
    case Stopped =>
    case OmitReceipt =>
  }
}

ghost function DeliveryAfter(d: Dialog, x: DispatchState, steps: seq<DispatchStep>): DispatchState
  decreases |steps|
{
  if |steps| == 0 then x else DeliveryAfter(d,Dispatch(d,x,steps[0]),steps[1..])
}

lemma ArbitraryReceipts(d: Dialog, x: DispatchState, steps: seq<DispatchStep>)
  requires Attributed(d,x)
  ensures Attributed(d,DeliveryAfter(d,x,steps))
  ensures x.published <= DeliveryAfter(d,x,steps).published
  decreases |steps|
{
  if |steps| > 0 {
    AttributionStep(d,x,steps[0]);
    ArbitraryReceipts(d,Dispatch(d,x,steps[0]),steps[1..]);
  }
}

lemma PostedStillMine(d: Dialog, steps: seq<DispatchStep>, n: Note, sid: nat)
  requires var x := DeliveryAfter(d,DispatchState([],{},{}),steps);
    n in x.published && n.author.InSession? && OwnDialog(d) &&
    ForSession(d,ChannelAfter(d,x.history).holders,n,n.author.port,sid)
  ensures var x := DeliveryAfter(d,DispatchState([],{},{}),steps);
    var s := ChannelAfter(d,x.history);
    n.msg.id in s.mail && s.mail[n.msg.id] == n &&
    Visibility(ProjectEnds(d,s.holders,n),false,sid) == Mine
{
  var initial := DispatchState([],{},{});
  ThreadInvariant(d,[]);
  ArbitraryReceipts(d,initial,steps);
  var x := DeliveryAfter(d,initial,steps);
  var s := ChannelAfter(d,x.history);
  assert s.mail[n.msg.id] == n;
  assert Belongs(d,n.author.port,n.msg);
  MarkedSeat(d,s.holders,n,sid,n.author.port);
}

lemma ReceiptLossWitness()
  returns (d: Dialog, x: DispatchState, n: Note)
  ensures Attributed(d,x) && n in x.published && x.acked == {}
  ensures Visibility(ProjectEnds(d,ChannelAfter(d,x.history).holders,n),false,10) == Mine
{
  var a := ExamplePeer(1);
  d := Dialog(1,a.keys.sign,a.keys.sign);
  var p := Prepare(FirstSend(a,a,1,1));
  var initial := DispatchState([],{},{});
  var start := Dispatch(d,initial,p);
  var release := Dispatch(d,start,Post(1));
  x := Dispatch(d,release,OmitReceipt);
  ThreadInvariant(d,[]);
  AttributionStep(d,initial,p);
  AttributionStep(d,start,Post(1));
  assert ChannelAfter(d,[]) == EmptyThread();
  var s := ChannelAfter(d,start.history);
  assert start.history[..0] == [];
  assert s == ApplyChannel(d,EmptyThread(),p.input);
  assert 1 in s.mail;
  n := s.mail[1];
  assert n.author == InSession(Creator);
}
