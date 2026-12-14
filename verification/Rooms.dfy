ghost function Last(h: Chain): Change
  requires |h| > 0
{ h[|h|-1] }

ghost predicate HasRole(c: Change, p: Peer, r: Role) {
  exists x <- c.roster.Keys :: x.self == p && c.roster[x] == r
}

ghost predicate MemberOf(c: Change, p: Peer) {
  exists x <- c.roster.Keys :: x.self == p
}

ghost predicate MemberSign(c: Change, k: Key) {
  exists x <- c.roster.Keys :: x.self.keys.sign == k
}

ghost predicate AdminOf(c: Change, p: Peer) {
  exists x <- c.roster.Keys :: x.self.keys.sign == p.keys.sign && c.roster[x] == Admin
}

ghost function Uses(h: Chain, token: Key): nat
  decreases |h|
{
  if |h| == 0 then 0 else
    Uses(h[..|h|-1],token) +
    (if token in Last(h).via then 1 else 0)
}

ghost predicate GrantPolicy(h: Chain, c: Change, g: Grant)
  requires |h| > 0
{
  c.via == {g.token} && g.room == c.room && g.account == g.issuer.addr.account &&
  g.account == c.actor.addr.account && c.subject.self == c.actor &&
  c.subject in c.roster && c.roster[c.subject] == g.role &&
  (HasRole(Last(h),g.issuer,Admin) ||
    (Last(h).openInvite && MemberOf(Last(h),g.issuer) && g.role == Member)) &&
  Uses(h,g.token) < g.limit
}

ghost predicate Granted(t: Trace, h: Chain, c: Change, g: Grant)
  requires |h| > 0
{
  GrantPolicy(h,c,g) && (Issue(g) in t || g.issuer.keys.sign.Foreign?)
}

ghost predicate SamePolicy(a: Change, b: Change) {
  a.mode == b.mode && a.openInvite == b.openInvite && a.turns == b.turns
}

ghost predicate Removal(a: Change, b: Change) {
  b.subject in a.roster && b.roster.Keys == a.roster.Keys - {b.subject} &&
  SamePolicy(a,b) &&
  (if |b.roster| == 0 || (exists x <- b.roster.Keys :: a.roster[x] == Admin)
   then forall x <- b.roster.Keys :: b.roster[x] == a.roster[x]
   else exists next <- b.roster.Keys :: b.roster[next] == Admin &&
          forall x <- b.roster.Keys :: x != next ==> b.roster[x] == a.roster[x])
}

ghost predicate DeltaPolicy(h: Chain, c: Change)
  requires |h| > 0
{
  var a := Last(h);
  var admin := AdminOf(a,c.actor);
  a.room == c.room &&
  (if c.action == Close then c.closes.AtTime? else c.closes == a.closes) &&
  match c.action
    case Create => false
    case Promote => false
    case Add =>
      |a.roster| > 0 && c.subject !in a.roster && c.subject in c.roster &&
      c.roster == a.roster[c.subject := c.roster[c.subject]] &&
      c.turns == a.turns && c.openInvite == a.openInvite &&
      c.mode == (if |a.roster| == 2 && a.mode == Direct then Mention else a.mode) &&
      (admin || (exists g: Grant :: GrantPolicy(h,c,g)))
    case Leave => c.subject.self == c.actor && Removal(a,c)
    case Remove => admin && Removal(a,c)
    case Policy => admin && c.roster == a.roster
    case Close => (admin || (|a.roster| <= 2 && MemberSign(a,c.actor.keys.sign))) &&
                  SamePolicy(a,c) && c.roster == a.roster
}

ghost predicate LegalDelta(t: Trace, h: Chain, c: Change)
  requires |h| > 0
{
  DeltaPolicy(h,c) &&
  (c.action == Add && !AdminOf(Last(h),c.actor) ==> exists g: Grant :: Granted(t,h,c,g))
}

// The prefix is the symbolic predecessor digest. RoomPackets checks the
// two signatures before it derives this membership policy.
ghost predicate ValidChange(t: Trace, h: Chain, c: Change) {
  (c.actor.keys.sign.Foreign? || SignChange(h,c) in t) &&
  (c.mode != Direct || |c.roster| <= 2) &&
  (if |h| == 0 then (c.action == Create || c.action == Promote) &&
    c.closes.Never? && HasRole(c,c.actor,Admin) else LegalDelta(t,h,c))
}

ghost predicate Checked(t: Trace, h: Chain) {
  |h| > 0 && forall i: nat :: i < |h| ==> ValidChange(t,h[..i],h[i])
}

ghost predicate ExtendsViews(t: Trace, p: Peer, h: Chain)
  requires |h| > 0
{
  forall j: nat :: (j < |t| && t[j].Adopt? && t[j].p == p &&
    |t[j].history| > 0 && Last(t[j].history).room == Last(h).room) ==> t[j].history <= h
}

ghost predicate Current(t: Trace, p: Peer, h: Chain) {
  Active(t,p) && Adopt(p,h) in t && Checked(t,h) && ExtendsViews(t,p,h)
}

predicate CanPost(deadline: Deadline, now: nat) {
  deadline.Never? || deadline.at > now as real
}

// The message binds the room, epoch and set of (address, keys, seat)
// entries. Its membership digest omits roles, policy and the prior history.
ghost predicate SameEpoch(post: RoomPost, receiver: Chain) {
  0 < |post.view| <= |receiver| &&
  var seen := receiver[|post.view|-1];
  Last(post.view).room == seen.room && Last(post.view).roster.Keys == seen.roster.Keys
}

ghost predicate LocalReader(t: Trace, post: RoomPost, side: End, receiver: Chain) {
  Current(t,side.self,receiver) && SameEpoch(post,receiver) &&
  side in receiver[|post.view|-1].roster && post.writer in receiver[|post.view|-1].roster
}

ghost predicate CanReadRoom(t: Trace, post: RoomPost, side: End, receiver: Chain) {
  LocalReader(t,post,side,receiver) && (post.writer.self.keys.sign.Foreign? || Broadcast(post) in t)
}

ghost predicate CanWake(post: RoomPost, side: End, w: Wake, receiver: Chain)
  requires SameEpoch(post,receiver) && side in receiver[|post.view|-1].roster
{
  var c := receiver[|post.view|-1];
  |post.view| == |receiver| && WakeAllowed(c.mode, c.roster[side] == Admin,c.roster[side] == Coord,
              Coord in c.roster.Values, side == post.writer, w)
}
