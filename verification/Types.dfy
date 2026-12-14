// One generation names independent signing and encryption keys. A mixed pair is
// representable, including a genuine signing key with an adversary's box key.
datatype Key = Local(serial: nat) | Foreign(serial: nat)
datatype Pair = Keys(sign: Key, box: Key)
datatype Address = At(account: nat, device: nat, agent: nat)
datatype Peer = Peer(addr: Address, keys: Pair)
datatype Kind = Legacy | Encrypted
datatype Line = Line(secret: nat, maker: Peer, kind: Kind)
datatype Request = Request(ticket: nat, newcomer: Peer)
datatype Approval = Approval(id: nat, req: Request, signer: Peer, own: set<Peer>)
datatype End = End(self: Peer, session: nat)
datatype Mode = Direct | Mention | Coordinator | Pipeline
datatype Role = Admin | Member | Coord
datatype Action = Create | Promote | Add | Remove | Leave | Policy | Close
datatype Grant = Grant(room: nat, issuer: Peer, token: Key, account: nat, role: Role, limit: nat, expires: nat)
datatype Petition = Petition(target: nat, nonce: nat, candidate: End, token: Key, askedAt: nat)
datatype Deadline = Never | AtTime(at: real)
datatype Change = Change(room: nat, action: Action, actor: Peer, subject: End,
                         roster: map<End,Role>, mode: Mode, openInvite: bool,
                         turns: nat, via: set<Key>, closes: Deadline)
type Chain = seq<Change>
datatype Body = Text | Start(program: nat, folder: nat, wide: bool, channel: nat)
datatype Letter = Letter(id: nat, thread: nat, from: Peer, dest: Peer, reply: nat,
                         sentAt: nat, body: Body, payload: nat)
datatype RoomPost = RoomPost(view: Chain, writer: End, id: nat, payload: nat, checkedAt: nat)
datatype Wake = Wake(human: bool, silent: bool, mentioned: bool, next: bool, remaining: nat)
datatype Limits = Limits(on: bool, wide: bool, running: nat, hourly: nat, now: nat)

// Indices for evidence refer to prior local actions. They are ghost witnesses,
// never fields that the relay can use to assert a successful verification.
datatype Event =
  Install(p: Peer) | Rename(p: Peer, renamed: Peer, stamp: nat)
  | Retire(p: Peer) | SignOut(p: Peer) | Reset(p: Peer)
  | Login(p: Peer, reported: nat) | FirstUse(p: Peer, peer: Peer)
  | Compare(p: Peer, peer: Peer) | Distrust(p: Peer, peer: Peer)
  | Invite(line: Line) | Cancel(line: Line)
  | Ask(line: Line, request: Request, offered: Pair, joinId: nat)
  | Decline(line: Line, joinId: nat) | Expire(line: Line)
  | Consent(approval: Approval) | PinBeforeSend(approval: Approval)
  | Publish(approval: Approval) | Finish(approval: Approval)
  | Bind(side: End, other: Peer, channelId: nat, full: bool)
  | Disconnect(side: End, channelId: nat)
  | Send(letter: Letter) | Display(letter: Letter, side: End, reportedEnvelope: Envelope)
  | Unsigned(p: Peer, account: nat, window: bool)
  | Hold(p: Peer, mid: nat) | Dismiss(p: Peer, mid: nat, marked: bool, harness: bool)
  | ViewHistory(p: Peer, marked: bool, harness: bool, json: bool, terminal: bool)
  | Launch(letter: Letter, limits: Limits)
  | Issue(grant: Grant) | GiveSeed(token: Key, channelId: nat, side: End)
  | ApplyToRoom(form: Petition) | UseSeed(history: Chain, change: Change, token: Key)
  | SignChange(history: Chain, change: Change)
  | Adopt(p: Peer, history: Chain)
  | Broadcast(post: RoomPost) | ReadRoom(post: RoomPost, side: End, localView: Chain)
  | Notify(post: RoomPost, side: End, wake: Wake, localView: Chain)
  | Crash | Relay
type Trace = seq<Event>

predicate Genuine(p: Peer) {
  p.keys.sign.Local? && p.keys.sign == p.keys.box
}

function Distance(a: nat, b: nat): nat {
  if a >= b then a-b else b-a
}

predicate CanStart(on: bool, modes: bool, same: bool, other: bool, compared: bool,
                   age: nat, wants: bool, seen: bool, running: nat, hourly: nat) {
  on && same && other && compared && age <= 300000 && (!wants || modes) &&
  !seen && running < 3 && hourly < 10
}

predicate AcceptKeys(expected: Pair, offered: Pair) {
  expected.sign == offered.sign && expected.box == offered.box
}

predicate WakeAllowed(mode: Mode, admin: bool, coord: bool, hasCoord: bool,
                      sender: bool, w: Wake) {
  !sender && !w.silent && (w.human || w.remaining > 0) &&
  (mode == Direct || w.mentioned ||
   (mode == Coordinator && (coord || (admin && !hasCoord))) ||
   (mode == Pipeline && w.next))
}

predicate FullRoom(localFull: bool, account: nat, roster: map<End,Role>) {
  localFull && account != 0 && |roster| > 0 &&
  forall e <- roster.Keys :: e.self.addr.account == account
}
