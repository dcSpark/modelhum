// The auxiliary record belongs to the local decision at that trace
// index. It is never passed to the relay's symbolic computations.
datatype FileHistory = FileHistory(ops: seq<C.Operation>, sent: nat, installed: nat)
datatype Destination = Destination(book: C.Book, asked: C.Address, depth: nat, offer: C.Assertion,
                                   move: C.Departure, mode: C.LookupMode, allowed: bool)
datatype Session = Session(dialog: C.Dialog, log: seq<C.ChannelInput>)
datatype Evidence =
    LocalInput | Inspect(keys: Lookup)
  | Claim(request: Submission)
  | Install(confirmation: Confirmation, files: FileHistory)
  | DestinationCheck(target: Destination)
  | Show(direct: SealedLetter, session: Session, rules: Rules, peer: ChannelPeer)
  | Launch(direct: SealedLetter, gate: LaunchState)
  | Group(group: RoomPacket, notice: Notice, rules: Rules)

ghost predicate Sees(s: Session, m: C.Letter, side: C.End) {
  var x := C.ChannelAfter(s.dialog,s.log);
  m.id in x.mail && x.mail[m.id].msg == m &&
  C.Visibility(C.ProjectEnds(s.dialog,x.holders,x.mail[m.id]),false,side.session) == C.Held
}

ghost predicate Target(t: C.Trace, m: C.Letter, r: C.Recipe, x: Destination) {
  x.offer.peer == m.dest && x.offer.proof == r && C.DistinctNames(x.book) &&
  C.AuthorizedSend(t,x.book,x.asked,x.depth,x.offer,x.move,x.mode,x.allowed) &&
  C.LocalPlacement(t,m.from,m.dest) &&
  (C.Matched(t,m.from,m.dest) || C.FirstUse(m.from,m.dest) in t)
}

ghost predicate Transition(t: C.Trace, e: C.Event, r: C.Recipe, w: Evidence) {
  if e.Ask? && e.line.kind == C.Encrypted then
    w.Inspect? && C.Invite(e.line) in t && e.line.secret == e.request.ticket &&
    C.Active(t,e.request.newcomer) && MatchesLine(w.keys,e.line,e.offered)
  else if e.PinBeforeSend? then
    w.Claim? && AcceptedRequest(t,e.approval,r,w.request)
  else if e.Finish? then
    w.Install? && AcceptedConfirmation(t,e.approval,r,w.confirmation) &&
    C.Admitted(w.files.ops,e.approval.req.ticket) &&
    C.Corresponds(w.files.ops,e.approval,w.files.sent,w.files.installed)
  else if e.Send? then
    w.DestinationCheck? && Target(t,e.letter,r,w.target)
  else if e.Display? then
    w.Show? && C.LocalDisplay(t,e.letter,e.side,e.reportedEnvelope) &&
    AcceptedLetter(t,e.letter,r,w.direct) && Sees(w.session,e.letter,e.side) &&
    C.PinSources(t,e.side.self,w.rules.compared) &&
    (w.rules.grant ==> C.Bind(e.side,e.letter.from,e.letter.thread,true) in t)
  else if e.Launch? then
    w.Launch? && ExecutedLaunch(t,e.letter,e.limits,w.gate) && AcceptedLetter(t,e.letter,r,w.direct)
  else if e.ReadRoom? || e.Notify? then
    w.Group? && C.LocalReader(t,e.post,e.side,e.localView) && AcceptedGroup(t,e.post,r,w.group) &&
    C.PinSources(t,e.side.self,w.rules.compared) &&
    C.AcceptGroupText(w.rules.contacts,e.post.writer,e.side.self.keys,
      e.localView[|e.post.view|-1].roster,e.post.writer.session) &&
    (e.Notify? ==> WakeWith(e.post,e.side,e.localView,e.wake,w.notice))
  else w.LocalInput? && C.PacketStep(t,e,r)
}

ghost predicate Execution(t: C.Trace, packets: seq<C.Recipe>, witnesses: seq<Evidence>) {
  |witnesses| == |packets| == |t| &&
  forall i: nat :: i < |t| ==> Transition(t[..i],t[i],packets[i],witnesses[i])
}

lemma StepRefines(t: C.Trace, e: C.Event, r: C.Recipe, w: Evidence)
  requires Transition(t,e,r,w)
  ensures C.PacketStep(t,e,r)
{
  if e.Ask? && e.line.kind == C.Encrypted {
    PrintedBinding(w.keys,e.line,e.offered);
  } else if e.PinBeforeSend? {
    DecodedRequest(t,e.approval,r,w.request);
  } else if e.Finish? {
    DecodedConfirmation(t,e.approval,r,w.confirmation);
  } else if e.Send? {
    assert C.Certificate(t,w.target.offer);
  } else if e.Display? {
    DecodedLetter(t,e.letter,r,w.direct);
  } else if e.Launch? {
    BeforeExec(t,e.letter,e.limits,w.gate);
    DecodedLetter(t,e.letter,r,w.direct);
  } else if e.Notify? || e.ReadRoom? {
    RoomReceipt(t,e,r,w.group,w.notice);
  }
}

lemma Compose(t: C.Trace, packets: seq<C.Recipe>, witnesses: seq<Evidence>)
  requires Execution(t,packets,witnesses)
  ensures C.PacketRun(t,packets) && C.Run(t)
{
  forall i: nat | i < |t|
    ensures C.PacketStep(t[..i],t[i],packets[i])
  {
    StepRefines(t[..i],t[i],packets[i],witnesses[i]);
  }
  assert C.PacketRun(t,packets);
  C.RefineHistory(t,packets,|t|);
  assert t[..|t|] == t;
}

ghost predicate Persisted(a: C.Approval, s: FileHistory) {
  var xs := s.ops;
  s.sent < s.installed < |xs| && C.Replay(xs,s.sent).journal.spent &&
  |C.Replay(xs,|xs|).journal.sent| <= 1 &&
  exists i: nat, j: nat :: (i < s.sent && j < s.installed &&
    xs[i].Persist? && xs[i].write.SavePeer? && xs[i].write.job.approval == a &&
    xs[j].Persist? && xs[j].write.SaveRoster? && xs[j].write.job.approval == a)
}

ghost predicate Participant(s: Session, m: C.Letter, side: C.End) {
  var x := C.ChannelAfter(s.dialog,s.log);
  m.id in x.mail &&
  (exists p: C.Port :: C.ForSession(s.dialog,x.holders,x.mail[m.id],p,side.session) &&
      x.mail[m.id].author != C.InSession(p))
}

ghost predicate Qualified(t: C.Trace, e: C.Event, w: Evidence) {
  Accountable(t,e,w) &&
  (e.Ask? && e.line.kind == C.Encrypted ==> w.Inspect? && w.keys.answer == w.keys.maker) &&
  (e.PinBeforeSend? ==>
    w.Claim? && w.request.original == w.request.received &&
    w.request.visible == w.request.received.route) &&
  (e.Finish? ==>
    w.Install? && w.confirmation.original == w.confirmation.received &&
    Persisted(e.approval,w.files)) &&
  (e.Display? ==>
    w.Show? && w.direct.original == w.direct.received &&
    Participant(w.session,e.letter,e.side)) &&
  (e.Launch? ==>
    w.Launch? && e.letter.body.Start? && w.direct.original == w.direct.received &&
    C.Send(e.letter) in t &&
    (e.letter.body.wide ==> W.SetModes(true,true) in w.gate.decisions) &&
    (W.PairOf(Agent(e.letter.from)) !in w.gate.owned ==>
      exists x <- w.gate.decisions :: (x.FromLine? && x.device == Agent(e.letter.from) &&
        x.line.disclosed && x.consent.person))) &&
  (e.Send? ==>
    w.DestinationCheck? && C.Reaches(w.target.asked,w.target.depth,e.letter.dest.addr) &&
    C.DistinctNames(C.AcceptAddress(w.target.book,w.target.offer,w.target.move))) &&
  ((e.ReadRoom? || e.Notify?) ==>
    w.Group? && |e.post.view| > 0 && w.group.original == w.group.received &&
    C.SignedFields(e.post) == w.group.decode(w.group.received,multiset(w.group.arrived)))
}

lemma StepSafety(t: C.Trace, e: C.Event, r: C.Recipe, w: Evidence)
  requires C.Run(t) && Transition(t,e,r,w)
  ensures Qualified(t,e,w)
{
  ReadSafety(t,e,r,w);
  if e.Ask? && e.line.kind == C.Encrypted {
    PrintedBinding(w.keys,e.line,e.offered);
  } else if e.PinBeforeSend? {
    DecodedRequest(t,e.approval,r,w.request);
  } else if e.Finish? {
    DecodedConfirmation(t,e.approval,r,w.confirmation);
    var s := w.files;
    var i,j := C.DurableOrder(s.ops,e.approval,s.sent,s.installed);
    assert Persisted(e.approval,s);
  } else if e.Send? {
    var a := w.target;
    C.LookupAuthority(t,a.book,a.asked,a.depth,a.offer,a.move,a.mode,a.allowed);
    C.PlaceAndMove(t,a.book,a.asked,a.depth,a.offer,a.move,a.mode,a.allowed);
  } else if e.Display? {
    DecodedLetter(t,e.letter,r,w.direct);
    C.OnlyTheHolder(w.session.dialog,w.session.log,e.letter.id,e.side.session);
  } else if e.Launch? {
    BeforeExec(t,e.letter,e.limits,w.gate);
    DecodedLetter(t,e.letter,r,w.direct);
    ExecutionOrigin(t,e.letter,e.limits,w.gate,r,w.direct,[],0);
  } else if e.ReadRoom? || e.Notify? {
    DecodedGroup(t,e.post,r,w.group);
  }
}

lemma ProtocolSecurity(t: C.Trace, packets: seq<C.Recipe>, witnesses: seq<Evidence>,
                       i: nat, recipe: C.Recipe, secret: nat)
  requires Execution(t,packets,witnesses) && i < |t|
  ensures C.PacketRun(t,packets) && C.Run(t)
  ensures C.SafeStep(t[..i],t[i]) && Qualified(t[..i],t[i],witnesses[i])
  ensures C.Learn(t,recipe) != C.Private(C.Local(secret)) && C.Learn(t,recipe) != C.Secret(secret)
  ensures C.ProtectedSend(t[..i],t[i]) && t[i].Ask? ==> C.Learn(t,recipe) != C.RequestFields(i)
  ensures C.ProtectedSend(t[..i],t[i]) && !t[i].Ask? ==> C.Learn(t,recipe) != C.Content(i)
{
  Compose(t,packets,witnesses);
  C.PacketSecurity(t,packets,i,recipe,secret);
  C.Prefix(t,i);
  StepSafety(t[..i],t[i],packets[i],witnesses[i]);
}
