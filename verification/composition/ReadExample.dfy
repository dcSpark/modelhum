ghost function InitialContact(compared: bool): C.Trace {
  var reader := C.ExamplePeer(1); var writer := C.ExamplePeer(2);
  [C.Install(reader),C.Install(writer),if compared then C.Compare(reader,writer) else C.Relay,
   C.Compare(writer,reader)]
}

ghost predicate NoRemoval(t: C.Trace) {
  forall e <- t :: !e.Reset? && !e.Retire? && !e.Rename? && !e.Distrust?
}

lemma InstalledPair(t: C.Trace, compared: bool)
  requires InitialContact(compared) <= t && NoRemoval(t)
  ensures C.Active(t,C.ExamplePeer(1)) && C.Active(t,C.ExamplePeer(2))
  ensures C.Matched(t,C.ExamplePeer(2),C.ExamplePeer(1))
  ensures compared ==> C.Recorded(t,C.ExamplePeer(1),C.ExamplePeer(2))
  ensures !C.Blocked(t,C.ExamplePeer(1),C.ExamplePeer(2)) && !C.Blocked(t,C.ExamplePeer(2),C.ExamplePeer(1))
{
  var reader := C.ExamplePeer(1); var writer := C.ExamplePeer(2);
  assert t[0] == C.Install(reader) && t[1] == C.Install(writer);
  forall p: C.Peer
    ensures C.Retire(p) !in t && C.Reset(p) !in t && C.Distrust(reader,p) !in t && C.Distrust(writer,p) !in t
    ensures !exists n: nat :: C.Rename(reader,p,n) in t || C.Rename(writer,p,n) in t
  {
    if exists n: nat :: C.Rename(reader,p,n) in t || C.Rename(writer,p,n) in t {
      var n :| 0 <= n && (C.Rename(reader,p,n) in t || C.Rename(writer,p,n) in t);
    }
  }
  assert C.PairEvidence(t[3],writer,reader);
  if compared { assert C.PairEvidence(t[2],reader,writer); }
}

lemma ContactStep(compared: bool, i: nat)
  requires i < 4
  ensures var t := InitialContact(compared);
    !t[i].Launch? && Transition(t[..i],t[i],C.Guess(0),LocalInput)
{
  var t := InitialContact(compared);
  var reader := C.ExamplePeer(1); var writer := C.ExamplePeer(2);
  if i == 0 { assert C.Fresh([],reader); }
  else if i == 1 { assert t[..i] == [C.Install(reader)]; }
  else {
    assert t[..i][0] == C.Install(reader) && t[..i][1] == C.Install(writer);
    forall k: nat | k < i ensures !t[..i][k].Rename? && !t[..i][k].Retire? && !t[..i][k].Reset? {
      assert t[..i][k] == t[k] && (k == 0 || k == 1 || k == 2);
    }
    assert C.Active(t[..i],reader) && C.Active(t[..i],writer);
    assert i == 2 || i == 3;
  }
}

lemma CheckedRecord(a: Rules, k: C.Pair)
  requires C.VerifiedPeer(Comparisons(a),1,k)
  ensures CheckedPair(a,1,k)
{
  var b := Comparisons(a);
  assert k in b.Keys && C.ClientMatchedPin(b[k].name.account == 1,b[k].placed,
    b[k].status == C.Compared,k == k);
}

lemma ExampleRules(t: C.Trace, grant: bool, compared: bool) returns (a: Rules)
  requires InitialContact(compared) <= t && NoRemoval(t)
  ensures a.grant == grant && C.PinSources(t,C.ExamplePeer(1),a.compared)
  ensures CheckedPair(a,1,C.ExamplePeer(1).keys)
  ensures CheckedPair(a,1,C.ExamplePeer(2).keys) == compared
  ensures !C.RosterConflict(a.contacts,C.ExamplePeer(1)) && !C.RosterConflict(a.contacts,C.ExamplePeer(2))
{
  InstalledPair(t,compared);
  var reader := C.ExamplePeer(1); var writer := C.ExamplePeer(2);
  var first := [C.Binding(reader,0,C.Vouched),C.Binding(writer,1,C.First)];
  var xs := if compared then first+[C.Binding(writer,2,C.Agree)] else first;
  var one := C.BookAt(map[],xs,1);
  var two := C.BookAt(map[],xs,2);
  assert one == C.Place(map[],reader,0,C.Vouched);
  assert two == C.Place(one,writer,1,C.First);
  assert one.Keys == {reader.keys} && two.Keys == {reader.keys,writer.keys};
  assert C.Permitted(one,writer,1,C.First) && C.Permitted(two,writer,2,C.Agree);
  var book := C.BookAt(map[],xs,|xs|);
  if compared { assert book == C.Place(two,writer,2,C.Agree); }
  assert book.Keys == {reader.keys,writer.keys};
  assert book[reader.keys] == C.PinRecord(reader.addr,true,C.Compared,0);
  assert book[writer.keys].status == (if compared then C.Compared else C.Unchecked);
  a := Rules(grant,xs,book);
  forall i: nat | i < |xs|
    ensures C.Permitted(C.BookAt(map[],xs,i),xs[i].peer,xs[i].at,xs[i].basis)
    ensures xs[i].peer.addr.account == reader.addr.account
    ensures xs[i].basis in {C.Agree,C.Vouched} ==> C.Backed(t,reader,xs[i].peer)
  { assert i == 0 || i == 1 || (compared && i == 2); }
  assert C.PinHistory(map[],xs) && C.PinSources(t,reader,xs);
  assert book == Comparisons(a);
  CheckedRecord(a,reader.keys);
  if compared { CheckedRecord(a,writer.keys); }
  else {
    forall k <- book.Keys
      ensures !C.ClientMatchedPin(book[k].name.account == 1,book[k].placed,book[k].status == C.Compared,k == writer.keys)
    { assert k == reader.keys || k == writer.keys; }
  }
}

ghost function ExampleLetter(): C.Letter {
  C.Letter(7,1,C.ExamplePeer(2),C.ExamplePeer(1),0,100,C.Text,8)
}

lemma BothEnds() returns (session: Session)
  ensures Sees(session,ExampleLetter(),C.End(C.ExamplePeer(1),5))
{
  var m := ExampleLetter(); var side := C.End(m.dest,5);
  var d := C.Dialog(1,m.from.keys.sign,m.dest.keys.sign);
  var send := C.WriteLine(C.Creator,7,m,true,false);
  var take := C.Take(C.Joiner,m.dest.keys.sign,5,true);
  var s := C.ChannelAfter(d,[send]);
  assert C.CanWriteLine(d,C.EmptyThread(),C.Creator,7,m,false);
  assert C.ChannelAfter(d,[]) == C.EmptyThread();
  assert [send][..0] == [] && [send][0] == send;
  assert s == C.ApplyChannel(d,C.ChannelAfter(d,[send][..0]),[send][0]);
  assert s == C.ApplyChannel(d,C.EmptyThread(),send);
  assert C.CanTakeEnd(d,s,C.Joiner,m.dest.keys.sign,5,true);
  var log := [send,take];
  assert log[..1] == [send];
  var x := C.ChannelAfter(d,log);
  assert x == C.ApplyChannel(d,s,take);
  assert C.ProjectEnds(d,x.holders,x.mail[m.id]) == [C.Seat(5,false,false)];
  assert Sees(Session(d,log),m,side);
  session := Session(d,log);
}

lemma DirectFrame(t: C.Trace) returns (packet: SealedLetter)
  requires 4 < |t| && t[4] == C.Send(ExampleLetter())
  ensures AcceptedLetter(t,ExampleLetter(),C.Published(4),packet)
{
  var m := ExampleLetter();
  var raw := M.Direct([7],[1],[2],[1],[1],[],[1],[2],[8],[4],[5]);
  packet := SealedLetter(raw,raw,k => m);
  assert M.LinesOk(M.DirectRows(raw));
  assert C.Learn(t,C.Published(4)) == C.Signature(m.from.keys.sign,C.Send(m));
}

lemma InSession(t: C.Trace, compared: bool, grant: bool) returns (w: Evidence)
  requires InitialContact(compared) <= t && NoRemoval(t) && |t| == 6
  requires t[4] == C.Send(ExampleLetter()) && t[5] == C.Bind(C.End(C.ExamplePeer(1),5),C.ExamplePeer(2),1,grant)
  requires C.Disconnect(C.End(C.ExamplePeer(1),5),1) !in t && C.Hold(C.ExamplePeer(1),7) !in t
  ensures w.Show? && DirectOrder(ExampleLetter(),w.rules,w.peer) == (grant && compared)
  ensures Transition(t,C.Display(ExampleLetter(),C.End(C.ExamplePeer(1),5),C.Label(ExampleLetter())),C.Published(4),w)
{
  var m := ExampleLetter(); var side := C.End(m.dest,5);
  var a := ExampleRules(t,grant,compared);
  InstalledPair(t,compared);
  var session := BothEnds();
  var packet := DirectFrame(t);
  assert C.Learn(t,C.Published(4)) == C.Signature(m.from.keys.sign,C.Send(m));
  assert AcceptedLetter(t,m,C.Published(4),packet);
  assert C.Bind(side,m.from,m.thread,grant) in t;
  assert C.Bound(t,side,m.from,m.thread);
  assert C.LocalDisplay(t,m,side,C.Label(m));
  C.SourceDirectInstruction(grant,true,true,grant,true,true,compared);
  w := Show(packet,session,a,ChannelPeer(true,m.from.keys,grant));
}

ghost function DirectRun(compared: bool, grant: bool): C.Trace {
  var m := ExampleLetter(); var side := C.End(m.dest,5);
  InitialContact(compared)+[C.Send(m),C.Bind(side,m.from,1,grant),C.Display(m,side,C.Label(m))]
}

lemma DirectReading(compared: bool, grant: bool, r: C.Recipe)
  returns (t: C.Trace, packets: seq<C.Recipe>, ws: seq<Evidence>)
  ensures t == DirectRun(compared,grant)
  ensures Scheduled(t,packets,ws) && |t| == 7 && t[6].Display? && ws[6].Show?
  ensures t[4] == C.Send(t[6].letter) && t[6].side.self.keys != t[6].letter.from.keys
  ensures Qualified(t[..6],t[6],ws[6]) && C.Learn(t,r) != C.Content(4)
  ensures DirectOrder(t[6].letter,ws[6].rules,ws[6].peer) == (grant && compared)
{
  var p := InitialContact(compared); var m := ExampleLetter(); var side := C.End(m.dest,5);
  var u := p+[C.Send(m),C.Bind(side,m.from,1,grant)];
  t := u+[C.Display(m,side,C.Label(m))];
  var g := C.Guess(0);
  packets := [g,g,g,g,C.Published(0),g,C.Published(4)];
  assert NoRemoval(p) && NoRemoval(u);
  InstalledPair(p,compared);
  forall i: nat, q: C.Peer | i < |p| && C.PairEvidence(p[i],m.from,q)
    ensures q == m.dest
  { assert i == 0 || i == 1 || i == 2 || i == 3; }
  assert C.LocalPlacement(p,m.from,m.dest);
  var send := ExerciseTarget(p,C.Send(m),C.Published(0));
  var show := InSession(u,compared,grant);
  InstalledPair(u[..5],compared);
  forall i: nat | i < 5 ensures !u[..5][i].Bind? {
    assert i == 0 || i == 1 || i == 2 || i == 3 || i == 4;
  }
  assert C.MayBind(u[..5],side,m.from,1);
  ws := [LocalInput,LocalInput,LocalInput,LocalInput,send,LocalInput,show];
  assert t[..4] == p && t[..5] == u[..5] && t[..6] == u;
  assert |p| == 4 && u[4] == C.Send(m) && t[4] == u[4];
  assert t[6] == C.Display(m,side,C.Label(m));
  forall i: nat | i < |t|
    ensures !t[i].Launch? && Transition(t[..i],t[i],packets[i],ws[i])
  {
    if i < 4 {
      assert t[..i] == p[..i] && t[i] == p[i] && packets[i] == g && ws[i] == LocalInput;
      ContactStep(compared,i);
    } else { assert i == 4 || i == 5 || i == 6; }
  }
  assert Scheduled(t,packets,ws);
  ScheduledSecurity(t,packets,ws,4,r,0);
  ScheduledSecurity(t,packets,ws,6,r,0);
}
