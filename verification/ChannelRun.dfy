// One direct thread and one linear history. The second principal is fixed
// at first use. Before then its identity has no effect on a read or send.
datatype Port = Creator | Joiner
datatype Dialog = Dialog(thread: nat, first: Key, second: Key)
datatype Authorship = InSession(port: Port) | Outside
datatype Note = Note(msg: Letter, author: Authorship)
datatype ThreadState = ThreadState(holders: map<Port,nat>, mail: map<nat,Note>,
                                   approved: set<Letter>, closed: bool)
datatype ChannelInput =
    Take(port: Port, asKey: Key, session: nat, selected: bool)
  | WriteLine(port: Port, session: nat, message: Letter, allowed: bool, terminal: bool)
  | SealThread | LostReply | NoChange

function Opposite(p: Port): Port { if p.Creator? then Joiner else Creator }
function Principal(d: Dialog, p: Port): Key { if p.Creator? then d.first else d.second }
function OwnDialog(d: Dialog): bool { d.first == d.second }

predicate DistinctHolder(d: Dialog, h: map<Port,nat>, p: Port, s: nat) {
  !OwnDialog(d) || (s != 0 && (Opposite(p) !in h || h[Opposite(p)] != s))
}

predicate Belongs(d: Dialog, p: Port, m: Letter) {
  m.thread == d.thread && m.from.keys.sign == Principal(d,p) &&
  m.dest.keys.sign == Principal(d,Opposite(p))
}

predicate Wired(d: Dialog, s: ThreadState) {
  (OwnDialog(d) ==> (forall p <- s.holders :: DistinctHolder(d,s.holders,p,s.holders[p]))) &&
  (Joiner in s.holders ==> |s.mail| > 0) &&
  (forall i <- s.mail ::
    var n := s.mail[i];
    n.msg.id == i && n.msg in s.approved &&
    (n.msg.reply != 0 ==> n.msg.reply in s.mail && n.msg.reply != i) &&
    (if n.author.InSession? then n.author.port in s.holders && Belongs(d,n.author.port,n.msg)
     else Belongs(d,Creator,n.msg) || Belongs(d,Joiner,n.msg)))
}

function EmptyThread(): ThreadState { ThreadState(map[],map[],{},false) }

predicate CanTakeEnd(d: Dialog, s: ThreadState, p: Port, k: Key, sid: nat, selected: bool) {
  k == Principal(d,p) && DistinctHolder(d,s.holders,p,sid) &&
  (!OwnDialog(d) || |s.holders| < 2 || selected) &&
  (p.Creator? || |s.mail| > 0)
}

predicate CanWriteLine(d: Dialog, s: ThreadState, p: Port, sid: nat, m: Letter, terminal: bool) {
  !s.closed && m.id != 0 && m.id !in s.mail && Belongs(d,p,m) &&
  (m.reply == 0 || m.reply in s.mail) &&
  (if terminal then !OwnDialog(d) || |s.holders| <= 1
   else if p in s.holders then s.holders[p] == sid
   else |s.mail| == 0 && DistinctHolder(d,s.holders,p,sid))
}

function ApplyChannel(d: Dialog, s: ThreadState, e: ChannelInput): ThreadState {
  match e
    case Take(p,k,sid,picked) =>
      if CanTakeEnd(d,s,p,k,sid,picked) then s.(holders:=s.holders[p:=sid]) else s
    case WriteLine(p,sid,m,yes,term) =>
      if !yes || !CanWriteLine(d,s,p,sid,m,term) then s
      else
        var h := if term then s.holders else s.holders[p:=sid];
        var author := if !term then InSession(p)
                  else if OwnDialog(d) && Creator in h then InSession(Creator)
                  else if OwnDialog(d) && Joiner in h then InSession(Joiner)
                  else Outside;
        ThreadState(h,s.mail[m.id:=Note(m,author)],s.approved + {m},false)
    case SealThread => s.(closed:=true)
    case LostReply => s
    case NoChange => s
}

lemma SeparateSlots(d: Dialog, h: map<Port,nat>, p: Port, sid: nat)
  requires forall x <- h :: DistinctHolder(d,h,x,h[x])
  requires DistinctHolder(d,h,p,sid)
  ensures var after := h[p:=sid];
    forall x <- after :: DistinctHolder(d,after,x,after[x])
{
  var next := h[p:=sid];
  forall x <- next
    ensures DistinctHolder(d,next,x,next[x])
  {
    if x != p {
      assert Opposite(x) == p && Opposite(p) == x;
      assert DistinctHolder(d,h,x,h[x]);
    }
  }
}

lemma ChannelStep(d: Dialog, s: ThreadState, e: ChannelInput)
  requires Wired(d,s)
  ensures Wired(d,ApplyChannel(d,s,e))
  ensures forall i <- s.mail :: i in ApplyChannel(d,s,e).mail && ApplyChannel(d,s,e).mail[i] == s.mail[i]
  ensures s.closed ==> ApplyChannel(d,s,e).closed && ApplyChannel(d,s,e).mail == s.mail
  ensures e.WriteLine? && !e.allowed ==> ApplyChannel(d,s,e) == s
{
  var u := ApplyChannel(d,s,e);
  if u == s { return; }
  match e {
    case Take(p,k,sid,picked) =>
      if OwnDialog(d) { SeparateSlots(d,s.holders,p,sid); }
    case WriteLine(p,sid,m,yes,term) =>
      if OwnDialog(d) && !term { SeparateSlots(d,s.holders,p,sid); }
      assert m.id in u.mail && u.mail[m.id].msg == m;
      assert u.mail[m.id].author.InSession? ==>
        u.mail[m.id].author.port in u.holders && Belongs(d,u.mail[m.id].author.port,m);
      assert s.holders.Keys <= u.holders.Keys;
      assert Wired(d,u);
    case SealThread =>
    case LostReply =>
    case NoChange =>
  }
}

ghost function ChannelAfter(d: Dialog, log: seq<ChannelInput>): ThreadState
  decreases |log|
{
  if |log| == 0 then EmptyThread()
  else ApplyChannel(d,ChannelAfter(d,log[..|log|-1]),log[|log|-1])
}

lemma ThreadInvariant(d: Dialog, log: seq<ChannelInput>)
  ensures Wired(d,ChannelAfter(d,log))
  decreases |log|
{
  if |log| > 0 {
    var p := log[..|log|-1];
    ThreadInvariant(d,p);
    ChannelStep(d,ChannelAfter(d,p),log[|log|-1]);
  }
}

lemma PermissionOrigin(d: Dialog, log: seq<ChannelInput>, m: Letter)
  requires m in ChannelAfter(d,log).approved
  ensures exists i: nat :: i < |log| && log[i].WriteLine? && log[i].allowed && log[i].message == m
  decreases |log|
{
  var i := |log|-1;
  var pre := log[..i];
  if m in ChannelAfter(d,pre).approved {
    PermissionOrigin(d,pre,m);
    var j :| 0 <= j < |pre| && pre[j].WriteLine? && pre[j].allowed && pre[j].message == m;
    assert log[j] == pre[j];
  } else {
    assert log[i].WriteLine? && log[i].allowed && log[i].message == m;
  }
}

lemma ThreadEndpoints(d: Dialog, log: seq<ChannelInput>, id: nat)
  requires id in ChannelAfter(d,log).mail
  ensures var s := ChannelAfter(d,log);
    var m := s.mail[id].msg;
    m.thread == d.thread && {m.from.keys.sign,m.dest.keys.sign} == {d.first,d.second} &&
    (m.reply != 0 ==> m.reply in s.mail && s.mail[m.reply].msg.thread == d.thread) &&
    (s.mail[id].author.InSession? ==>
       s.mail[id].author.port in s.holders &&
       m.from.keys.sign == Principal(d,s.mail[id].author.port)) &&
    (exists i: nat :: i < |log| && log[i].WriteLine? && log[i].allowed && log[i].message == m)
{
  ThreadInvariant(d,log);
  var s := ChannelAfter(d,log);
  var n := s.mail[id];
  assert n.msg in s.approved;
  if n.msg.reply != 0 {
    var prior := s.mail[n.msg.reply];
    assert prior.msg.id == n.msg.reply;
    assert prior.msg.thread == d.thread;
  }
  PermissionOrigin(d,log,n.msg);
}
