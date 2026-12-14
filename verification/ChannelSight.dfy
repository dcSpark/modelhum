// 'agent' is the verified destination signing key. Filtering by this
// key and the signed thread removes other agents even after a rename.
function AtPort(d: Dialog, h: map<Port,nat>, n: Note, p: Port): seq<Seat> {
  if p in h && Principal(d,p) == n.msg.dest.keys.sign
  then [Seat(h[p], OwnDialog(d), n.author == InSession(p))] else []
}

function ProjectEnds(d: Dialog, h: map<Port,nat>, n: Note): seq<Seat> {
  AtPort(d,h,n,Creator) + AtPort(d,h,n,Joiner)
}

predicate ForSession(d: Dialog, h: map<Port,nat>, n: Note, p: Port, session: nat) {
  p in h && Principal(d,p) == n.msg.dest.keys.sign &&
  (h[p] == 0 || h[p] == session)
}

lemma MarkedSeat(d: Dialog, h: map<Port,nat>, n: Note, session: nat, p: Port)
  requires n.author == InSession(p) && Belongs(d,p,n.msg) && p in h
  requires forall x <- h :: DistinctHolder(d,h,x,h[x])
  requires ForSession(d,h,n,p,session)
  ensures Visibility(ProjectEnds(d,h,n),false,session) == Mine
{
  assert OwnDialog(d);
  assert DistinctHolder(d,h,p,h[p]);
  if p.Joiner? && Creator in h {
    assert FindSeat(ProjectEnds(d,h,n),session) == 1;
  }
}

lemma OnlyTheHolder(d: Dialog, log: seq<ChannelInput>, id: nat, session: nat)
  requires id in ChannelAfter(d,log).mail
  requires var s := ChannelAfter(d,log);
    Visibility(ProjectEnds(d,s.holders,s.mail[id]),false,session) == Held
  ensures var s := ChannelAfter(d,log);
    exists p: Port :: ForSession(d,s.holders,s.mail[id],p,session) && s.mail[id].author != InSession(p)
  ensures var s := ChannelAfter(d,log);
    forall p <- s.holders :: ForSession(d,s.holders,s.mail[id],p,session) ==> s.mail[id].author != InSession(p)
{
  ThreadInvariant(d,log);
  var s := ChannelAfter(d,log);
  var h := s.holders;
  var n := s.mail[id];
  var ends := ProjectEnds(d,h,n);
  SessionIsolation(ends,session);
  forall p <- h | ForSession(d,h,n,p,session)
    ensures n.author != InSession(p)
  {
    if n.author == InSession(p) {
      assert OwnDialog(d);
      assert Belongs(d,p,n.msg);
      MarkedSeat(d,h,n,session,p);
    }
  }
  if |ends| > 1 {
    var seat :| seat in ends && seat.sessionId == session && !seat.sent;
    assert seat in AtPort(d,h,n,Creator) || seat in AtPort(d,h,n,Joiner);
  }
  if !ForSession(d,h,n,Creator,session) {
    assert ForSession(d,h,n,Joiner,session);
    assert n.author != InSession(Joiner);
  } else {
    assert n.author != InSession(Creator);
  }
}

lemma ReaderOrOffer(d: Dialog, log: seq<ChannelInput>, id: nat)
  returns (session: nat)
  requires id in ChannelAfter(d,log).mail
  ensures var s := ChannelAfter(d,log);
    Visibility(ProjectEnds(d,s.holders,s.mail[id]),false,session) in {Held,Offered}
{
  ThreadInvariant(d,log);
  var s := ChannelAfter(d,log);
  var h := s.holders;
  var n := s.mail[id];
  var ends := ProjectEnds(d,h,n);
  if |ends| == 0 {
    session := 1;
  } else if |ends| == 1 {
    if ends[0].selfSend && ends[0].sent {
      if Creator in h { assert DistinctHolder(d,h,Creator,h[Creator]); }
      if Joiner in h { assert DistinctHolder(d,h,Joiner,h[Joiner]); }
      assert ends[0].sessionId != 0;
      session := ends[0].sessionId + 1;
    } else {
      session := if ends[0].sessionId == 0 then 1 else ends[0].sessionId;
    }
  } else {
    assert Creator in h && Joiner in h && OwnDialog(d);
    assert DistinctHolder(d,h,Creator,h[Creator]);
    assert DistinctHolder(d,h,Joiner,h[Joiner]);
    if ends[0].sent {
      session := h[Joiner];
      assert FindSeat(ends,session) == 1;
    } else {
      session := h[Creator];
      assert FindSeat(ends,session) == 0;
    }
  }
}

lemma Takeover(d: Dialog, s: ThreadState, p: Port, replacement: nat)
  requires p in s.holders && Wired(d,s) && DistinctHolder(d,s.holders,p,replacement)
  ensures var after := ApplyChannel(d,s,Take(p,Principal(d,p),replacement,true));
    after.holders == s.holders[p:=replacement] && after.mail == s.mail &&
    after.closed == s.closed && after.approved == s.approved
  ensures OwnDialog(d) && |s.holders| == 2 ==>
    ApplyChannel(d,s,Take(p,Principal(d,p),replacement,false)) == s
{}

lemma NoSessionBeforePaste(d: Dialog, s: ThreadState, id: nat, sid: nat)
  requires id in s.mail
  requires forall p <- s.holders :: Principal(d,p) != s.mail[id].msg.dest.keys.sign
  ensures Visibility(ProjectEnds(d,s.holders,s.mail[id]),false,sid) == Offered
{
  if Creator in s.holders { assert Principal(d,Creator) != s.mail[id].msg.dest.keys.sign; }
  if Joiner in s.holders { assert Principal(d,Joiner) != s.mail[id].msg.dest.keys.sign; }
}

lemma MarkedRecipient(d: Dialog, log: seq<ChannelInput>, id: nat, p: Port, sid: nat)
  requires id in ChannelAfter(d,log).mail
  requires var s := ChannelAfter(d,log);
    p in s.holders && s.holders[p] != 0 && s.mail[id].author == InSession(Opposite(p))
  ensures var s := ChannelAfter(d,log);
    Visibility(ProjectEnds(d,s.holders,s.mail[id]),false,sid) == Held <==> sid == s.holders[p]
{
  ThreadInvariant(d,log);
  var s := ChannelAfter(d,log);
  var n := s.mail[id];
  var ends := ProjectEnds(d,s.holders,n);
  assert Belongs(d,Opposite(p),n.msg);
  if sid != s.holders[p] {
    if Visibility(ends,false,sid) == Held {
      OnlyTheHolder(d,log,id,sid);
      var port :| ForSession(d,s.holders,n,port,sid) && n.author != InSession(port);
      assert port == p;
    }
  } else if |ends| > 1 {
    assert OwnDialog(d);
    assert DistinctHolder(d,s.holders,p,sid);
    assert FindSeat(ends,sid) == (if p.Creator? then 0 else 1);
  }
}

lemma RepeatedId(d: Dialog, s: ThreadState, e: ChannelInput)
  requires e.WriteLine?
  ensures var u := ApplyChannel(d,s,e);
    ApplyChannel(d,ApplyChannel(d,u,LostReply),e) == u
{}

datatype Holder = Holder(channel: nat, owner: Key, sid: nat)
predicate Clash(x: Holder, y: Holder) {
  x.channel == y.channel && x.owner == y.owner && (x.sid == 0 || y.sid == 0 || x.sid == y.sid)
}

ghost predicate Separated(h: map<nat,Holder>) {
  forall i,j :: i in h && j in h && i != j ==> !Clash(h[i],h[j])
}

// Rows have stable identities during a file update. The check compares
// changed and inserted rows against the whole proposed file.
ghost predicate CheckedMoves(oldRows: map<nat,Holder>, h: map<nat,Holder>) {
  (forall i <- h :: i in oldRows ==> h[i].channel == oldRows[i].channel && h[i].owner == oldRows[i].owner) &&
  (forall i,j :: (i in h && j in h && i != j &&
    (i !in oldRows || oldRows[i].sid != h[i].sid)) ==> !Clash(h[i],h[j]))
}

lemma PreserveDistinctSessions(oldRows: map<nat,Holder>, h: map<nat,Holder>)
  requires Separated(oldRows) && CheckedMoves(oldRows,h)
  ensures Separated(h)
{
  forall i,j | i in h && j in h && i != j
    ensures !Clash(h[i],h[j])
  {
    if i in oldRows && oldRows[i].sid == h[i].sid && j in oldRows && oldRows[j].sid == h[j].sid {
      assert oldRows[i] == h[i] && oldRows[j] == h[j];
    } else if j !in oldRows || oldRows[j].sid != h[j].sid {
      assert !Clash(h[j],h[i]);
    }
  }
}

lemma ConcurrentMoves(first: Holder, second: Holder, sid: nat)
  requires first.channel == second.channel && first.owner == second.owner
  requires !Clash(first,second)
  ensures var h := map[0:=first,1:=second];
    var a := h[0:=first.(sid:=sid)];
    var b := a[1:=second.(sid:=sid)];
    !(CheckedMoves(h,a) && CheckedMoves(a,b))
{
  var h := map[0:=first,1:=second];
  var a := h[0:=first.(sid:=sid)];
  var b := a[1:=second.(sid:=sid)];
  if CheckedMoves(h,a) && CheckedMoves(a,b) {
    assert Separated(h) by {
      forall i,j | i in h && j in h && i != j
        ensures !Clash(h[i],h[j])
      {
        assert (i == 0 && j == 1) || (i == 1 && j == 0);
      }
    }
    PreserveDistinctSessions(h,a);
    PreserveDistinctSessions(a,b);
    assert !Clash(b[0],b[1]);
  }
}
