function ViewMode(m: C.Mode): G.Mode {
  match m
    case Direct => G.Direct
    case Mention => G.Mention
    case Coordinator => G.Coordinate
    case Pipeline => G.Pipeline
}

function ViewRole(r: C.Role): G.Role {
  match r
    case Admin => G.Admin
    case Member => G.Member
    case Coord => G.Coordinator
}

datatype Notice = Notice(mark: G.Mark, position: nat, read: nat, input: G.Trigger)

function IdAt(post: C.RoomPost, n: Notice): G.Note {
  G.Note(|post.view|,post.id,n.position)
}

ghost predicate WakeWith(post: C.RoomPost, side: C.End, view: C.Chain, w: C.Wake, n: Notice) {
  var item := IdAt(post,n);
  var p := n.input;
  |view| > 0 && side in C.Last(view).roster && n.mark.epoch == |view| && G.Valid(n.mark) &&
  var current := C.Last(view);
  p.mode == ViewMode(current.mode) && p.role == ViewRole(current.roster[side]) &&
  p.hasCoord == (C.Coord in current.roster.Values) && p.sender == (post.writer == side) &&
  w.silent == (p.fyi || p.control) && w.human == p.human && w.mentioned == p.mentioned &&
  w.next == (p.hasNext && p.next) && p.maximum == current.turns &&
  G.Eligible(n.mark,item,n.read,G.Client(p,w.remaining).wake)
}

lemma Routed(post: C.RoomPost, side: C.End, view: C.Chain, w: C.Wake, n: Notice)
  requires C.SameEpoch(post,view) && WakeWith(post,side,view,w,n)
  ensures |post.view| == |view| && side in view[|post.view|-1].roster
  ensures C.CanWake(post,side,w,view)
  ensures !w.human ==> G.Client(n.input,w.remaining).remaining+1 == w.remaining
  ensures post.writer != side && !w.silent
{
  var p := n.input;
  G.SourceWake(p,w.remaining);
  G.Notification(p,w.remaining);
  assert G.Fits(n.mark,IdAt(post,n));
  var current := C.Last(view);
  assert current == view[|post.view|-1];
  match current.mode {
    case Direct =>
    case Mention =>
    case Coordinator =>
      if !w.mentioned { assert p.role == G.Coordinator || (p.role == G.Admin && !p.hasCoord); }
    case Pipeline =>
  }
}

lemma AfterRead(post: C.RoomPost, side: C.End, view: C.Chain, w: C.Wake, n: Notice,
                moves: seq<G.Op>, later: Notice, w2: C.Wake, view2: C.Chain, side2: C.End)
  requires WakeWith(post,side,view,w,n)
  requires later.mark == G.Execute(G.After(n.mark,G.Open(IdAt(post,n),true)),moves)
  ensures !WakeWith(post,side2,view2,w2,later)
{
  G.NoRepeatWake(n.mark,IdAt(post,n),moves,IdAt(post,later),later.read,
    G.Client(later.input,w2.remaining).wake);
}

lemma RoomReceipt(t: C.Trace, e: C.Event, r: C.Recipe, x: RoomPacket, n: Notice)
  requires (e.ReadRoom? || e.Notify?) && C.LocalReader(t,e.post,e.side,e.localView)
  requires AcceptedGroup(t,e.post,r,x)
  requires e.Notify? ==> WakeWith(e.post,e.side,e.localView,e.wake,n)
  ensures C.PacketStep(t,e,r)
  ensures C.SignedFields(e.post) == x.decode(x.received,multiset(x.arrived))
  ensures e.Notify? ==> |e.post.view| == |e.localView| && e.post.writer != e.side
{
  DecodedGroup(t,e.post,r,x);
  if e.Notify? { Routed(e.post,e.side,e.localView,e.wake,n); }
}
