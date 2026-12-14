datatype Instant = Never | At(t: nat)

function Earlier(a: Instant, b: Instant): Instant {
  if a.Never? || (b.At? && b.t < a.t) then b else a
}

function Due(oldest: Instant, pending: bool, now: nat): Instant {
  var expiry := if oldest.At? then At(oldest.t+2592000000) else Never;
  Earlier(expiry,if pending then At(now+3600000) else Never)
}

lemma Alarm(oldest: Instant, pending: bool, now: nat)
  ensures Due(oldest,pending,now).Never? <==> oldest.Never? && !pending
  ensures pending ==> Due(oldest,pending,now) != Never && Due(oldest,pending,now).t <= now+3600000
  ensures oldest.At? ==> Due(oldest,pending,now) != Never && Due(oldest,pending,now).t <= oldest.t+2592000000
{}

datatype State = Unseen | Hint(revision: nat, requests: nat)
datatype Push = Quiet | Frame(state: State) | Close(code: nat)
function Notify(known: State, live: State, protocol: bool, authorized: bool): Push {
  if !protocol || !authorized then Close(4001)
  else if known == live then Quiet else Frame(live)
}

lemma OnlyChanges(oldState: State, revision: nat, requests: nat)
  ensures var h := Hint(revision,requests);
    Notify(Unseen,h,true,true) == Frame(h) &&
    Notify(h,h,true,true) == Quiet &&
    (Notify(oldState,h,true,true) == Frame(h) <==> h != oldState) &&
    Notify(oldState,h,false,true) == Close(4001) && Notify(oldState,h,true,false) == Close(4001)
{}

datatype Watch = Watch(last: State, version: nat, pending: bool, backoff: nat)
datatype WatchOp = Arrive(h: State) | BeginList | Failed(started: nat) | Ended(gotState: bool)
function Ingest(w: Watch, event: WatchOp): Watch {
  match event
    case Arrive(h) => Watch(h,w.version+1,true,w.backoff)
    case BeginList => w.(pending:=false)
    case Failed(v) => if w.version == v then w.(pending:=true) else w
    case Ended(got) => w.(backoff:=if got then 2000 else if 2*w.backoff < 60000 then 2*w.backoff else 60000)
}
predicate Listing(w: Watch, seen: State) {
  w.pending && w.last.Hint? && w.last != seen
}

lemma NoLostHint(w: Watch, next: State)
  requires next.Hint?
  ensures var listed := Ingest(w,BeginList);
    !Listing(listed,next) && Ingest(listed,Failed(w.version)).pending
  ensures var newer := Ingest(Ingest(w,BeginList),Arrive(next));
    Ingest(newer,Failed(w.version)) == newer && newer.last == next &&
    (next != w.last ==> Listing(newer,w.last))
{}

lemma Backoff(w: Watch, got: bool)
  requires 1000 <= w.backoff <= 60000
  ensures 1000 <= Ingest(w,Ended(got)).backoff <= 60000
  ensures got ==> Ingest(w,Ended(got)).backoff == 2000
{}

datatype Ending = Dropped | Silent | Closed(code: nat) | Unfinished
predicate ListOnEnd(e: Ending, seen: bool) {
  e.Unfinished? || (e.Closed? && e.code == 4001) ||
  (seen && (e.Silent? || (e.Closed? && e.code in {1005,1006})))
}

lemma Fallback(seen: bool)
  ensures ListOnEnd(Closed(4001),seen) && ListOnEnd(Unfinished,seen)
  ensures ListOnEnd(Closed(1005),seen) == seen && ListOnEnd(Closed(1006),seen) == seen
  ensures ListOnEnd(Silent,seen) == seen && !ListOnEnd(Dropped,seen)
{}

datatype Incoming = Incoming(size: nat, offset: nat, control: bool, masked: bool, final: bool)
datatype Parsed = Wait | Refuse | Whole(size: nat)
function Parse(input: Incoming, have: nat): Parsed {
  if have < 2 then Wait
  else if !input.masked || !input.final then Refuse
  else if have < input.offset then Wait
  else if input.size > 4096 || (input.control && input.size > 125) then Refuse
  else if have < input.offset + 4 + input.size then Wait
  else Whole(input.offset + 4 + input.size)
}

lemma Buffer(input: Incoming, have: nat)
  requires input.offset in {2,4,10}
  ensures Parse(input,have) == Wait ==> have < 4110
  ensures Parse(input,have).Whole? ==>
    input.masked && input.final && input.size <= 4096 &&
    (input.control ==> input.size <= 125) && 6 <= Parse(input,have).size <= have
{}

datatype Socket = Socket(closing: bool, pending: nat, queued: nat, read: nat)
function IncomingData(s: Socket, header: Incoming, chunk: nat): Socket {
  var result := Parse(header,s.pending+chunk);
  if s.closing then s
  else if result.Refuse? then s.(closing:=true,pending:=0)
  else if result.Wait? then s.(pending:=s.pending+chunk)
  else s.(pending:=0,read:=s.read+result.size)
}
function Write(s: Socket, size: nat): Socket {
  if s.closing then s
  else if s.queued > 65536 then s.(closing:=true)
  else s.(queued:=s.queued+size)
}

lemma ClosedSocket(s: Socket, header: Incoming, size: nat)
  requires header.offset in {2,4,10} && s.pending < 4110
  ensures s.closing ==> IncomingData(s,header,size) == s && Write(s,size) == s
  ensures IncomingData(s,header,size).pending < 4110
  ensures s.queued > 65536 ==> Write(s,size).closing && Write(s,size).queued == s.queued
{
  Buffer(header,s.pending+size);
}

// A socket report requests a listing. Only the independent list and
// authenticated message path can authorize client actions.
datatype Listener = Listener(w: Watch, accepted: set<nat>, verified: set<nat>)
datatype Event = SocketEvent(op: WatchOp) | CheckSignature(id: nat) | Present(id: nat)

function Process(s: Listener, event: Event): Listener {
  match event
    case SocketEvent(op) => s.(w:=Ingest(s.w,op))
    case CheckSignature(id) => s.(verified:=s.verified+{id})
    case Present(id) => if id in s.verified then s.(accepted:=s.accepted+{id}) else s
}

function Consume(s: Listener, stream: seq<WatchOp>): Listener
  decreases |stream|
{
  if |stream| == 0 then s else Consume(Process(s,SocketEvent(stream[0])),stream[1..])
}

lemma NoSocketAuthority(s: Listener, stream: seq<WatchOp>)
  ensures Consume(s,stream).accepted == s.accepted && Consume(s,stream).verified == s.verified
  decreases |stream|
{
  if |stream| > 0 { NoSocketAuthority(Process(s,SocketEvent(stream[0])),stream[1..]); }
}
