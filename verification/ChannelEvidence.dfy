// The person grants permission in the confirmation flow. A client which
// receives only the resulting command cannot tell who gave that permission.
datatype CommandView = CommandView(msg: Letter, sid: nat)
type ConsentJudge = CommandView -> bool

lemma MissingHumanDecision(judge: ConsentJudge, command: CommandView)
  returns (accepted: (CommandView,bool), rejected: (CommandView,bool))
  ensures accepted.0 == command == rejected.0
  ensures accepted.1 && !rejected.1
  ensures judge(accepted.0) != accepted.1 || judge(rejected.0) != rejected.1
{
  accepted,rejected := (command,true),(command,false);
}

ghost function FirstSend(a: Peer, b: Peer, t: nat, id: nat): ChannelInput {
  WriteLine(Creator,10,Letter(id,t,a,b,0,0,Text,0),true,false)
}

lemma ResumedSession()
  returns (d: Dialog, log: seq<ChannelInput>, s: ThreadState)
  ensures d.first == d.second && s == ChannelAfter(d,log)
  ensures 1 in s.mail && 2 in s.mail && |s.mail| == 2
  ensures s.closed && s.holders == map[Creator:=10,Joiner:=12]
  ensures Visibility(ProjectEnds(d,s.holders,s.mail[1]),false,10) == Mine
  ensures Visibility(ProjectEnds(d,s.holders,s.mail[1]),false,11) == Hidden
  ensures Visibility(ProjectEnds(d,s.holders,s.mail[1]),false,12) == Held
  ensures Visibility(ProjectEnds(d,s.holders,s.mail[2]),false,10) == Held
  ensures Visibility(ProjectEnds(d,s.holders,s.mail[2]),false,12) == Mine
{
  var a := ExamplePeer(1);
  d := Dialog(1,a.keys.sign,a.keys.sign);
  var send := FirstSend(a,a,1,1);
  var u := [send,LostReply,send];
  var first := ChannelAfter(d,[send]);
  assert ChannelAfter(d,[]) == EmptyThread();
  assert first == ApplyChannel(d,EmptyThread(),send);
  assert ChannelAfter(d,u[..2]) == ApplyChannel(d,first,LostReply);
  RepeatedId(d,EmptyThread(),send);
  assert ChannelAfter(d,u) == first;
  var join := Take(Joiner,a.keys.sign,11,false);
  var v := u + [join];
  var both := ChannelAfter(d,v);
  assert both == ApplyChannel(d,first,join);
  var reply := WriteLine(Joiner,11,Letter(2,1,a,a,1,1,Text,1),true,false);
  var w := v + [reply];
  var replied := ChannelAfter(d,w);
  assert replied == ApplyChannel(d,both,reply);
  var next := Take(Joiner,a.keys.sign,12,true);
  var y := w + [next];
  var transferred := ChannelAfter(d,y);
  assert transferred == ApplyChannel(d,replied,next);
  log := y + [SealThread];
  s := ChannelAfter(d,log);
  assert s == ApplyChannel(d,transferred,SealThread);
  assert s.mail[1].author == InSession(Creator) && s.mail[2].author == InSession(Joiner);
  assert ProjectEnds(d,s.holders,s.mail[1]) == [Seat(10,true,true), Seat(12,true,false)];
  assert ProjectEnds(d,s.holders,s.mail[2]) == [Seat(10,true,false), Seat(12,true,true)];
  assert FindSeat(ProjectEnds(d,s.holders,s.mail[1]),12) == 1;
  assert FindSeat(ProjectEnds(d,s.holders,s.mail[2]),12) == 1;
}

ghost function OfferedThread(a: Peer, b: Peer, id: nat): seq<ChannelInput> {
  [Take(Creator,a.keys.sign,10,false), WriteLine(Joiner,11,Letter(id,1,b,a,0,0,Text,id),true,false)]
}

lemma AcceptFirstJoin(a: Peer, b: Peer, id: nat)
  returns (state: ThreadState)
  requires id != 0 && a.keys.sign != b.keys.sign
  ensures var d := Dialog(1,a.keys.sign,b.keys.sign);
    state == ChannelAfter(d,OfferedThread(a,b,id)) && Wired(d,state)
  ensures id in state.mail && state.mail[id].msg == Letter(id,1,b,a,0,0,Text,id)
  ensures state.holders == map[Creator:=10,Joiner:=11]
{
  var d := Dialog(1,a.keys.sign,b.keys.sign);
  var log := OfferedThread(a,b,id);
  ThreadInvariant(d,log);
  state := ChannelAfter(d,log);
  assert ChannelAfter(d,[]) == EmptyThread();
  assert ChannelAfter(d,log[..1]) == ApplyChannel(d,EmptyThread(),log[0]);
  assert state == ApplyChannel(d,ChannelAfter(d,log[..1]),log[1]);
}

// Two people with the same line can be told they connected. There is
// no signature from the opener selecting a unique first respondent.
lemma SplitDirectThread()
  returns (left: ThreadState, right: ThreadState)
  ensures left == ChannelAfter(Dialog(1,Local(1),Local(2)),OfferedThread(ExamplePeer(1),ExamplePeer(2),1))
  ensures right == ChannelAfter(Dialog(1,Local(1),Local(3)),OfferedThread(ExamplePeer(1),ExamplePeer(3),2))
  ensures 1 in left.mail && 2 in right.mail
  ensures var x := left.mail[1].msg; var y := right.mail[2].msg;
    x.thread == y.thread && x.dest == y.dest &&
    |{x.from.keys.sign,y.from.keys.sign,x.dest.keys.sign}| == 3
{
  left := AcceptFirstJoin(ExamplePeer(1),ExamplePeer(2),1);
  right := AcceptFirstJoin(ExamplePeer(1),ExamplePeer(3),2);
}
