// Numeric names stand for canonical strings. Zero names the null program.
// A HMAC covers the full request. Only the application fields used by the
// signed approval survive the projection into Request.
datatype Route = Route(invite: nat, machine: nat, device: nat, agent: nat)
datatype JoinPayload = Payload(route: Route, program: nat, pair: Pair)
datatype RequestPacket = Plain(raw: JoinPayload) | Sealed(recipient: Pair, aad: Route, body: JoinPayload)
datatype PendingFile = PendingFile(relay: nat, maker: Pair, mine: JoinPayload, hasId: bool, id: nat)
datatype ResumePath = PollSaved | Lookup | StartFresh

function RequestProjection(x: JoinPayload, account: nat): Request {
  Request(x.route.invite,Peer(At(account,x.route.device,x.route.agent),x.pair))
}

function Resume(saved: PendingFile, relay: nat, maker: Pair, ask: JoinPayload, chosen: bool, gone: bool): ResumePath {
  var p := saved.mine;
  if saved.relay != relay || p.route.invite != ask.route.invite || !AcceptKeys(saved.maker,maker) ||
     p.route.agent != ask.route.agent || p.program != ask.program || (chosen && p.route.device != ask.route.device)
  then StartFresh else if saved.hasId && !gone then PollSaved else Lookup
}

predicate SentRequest(l: Line, offered: Pair, route: Route, x: JoinPayload, packet: RequestPacket) {
  AcceptKeys(l.maker.keys,offered) && l.secret == route.invite &&
  route == x.route && packet == Sealed(offered,route,x)
}

predicate OpensRequest(l: Line, route: Route, p: RequestPacket, x: JoinPayload) {
  route.invite == l.secret && route == x.route &&
  (if p.Plain? then l.kind == Legacy && x == p.raw
   else p.recipient.box == l.maker.keys.box && p.aad == route && p.body == x)
}

lemma RouteBinding(l: Line, offered: Pair, route: Route, x: JoinPayload, p: RequestPacket,
                   reported: Route, received: JoinPayload, account: nat)
  requires SentRequest(l,offered,route,x,p) && OpensRequest(l,reported,p,received)
  ensures offered == l.maker.keys && p.Sealed?
  ensures reported == route && received == x
  ensures RequestProjection(received,account).newcomer.keys == x.pair
{
}

lemma NoDowngrade(l: Line, route: Route, p: RequestPacket, x: JoinPayload)
  requires OpensRequest(l,route,p,x) && l.kind == Encrypted
  ensures p.Sealed? && p.body.pair == x.pair && p.body.program == x.program
{
}

lemma UpgradeResume(saved: PendingFile, relay: nat, maker: Pair, ask: JoinPayload, chosen: bool, gone: bool)
  requires Resume(saved,relay,maker,ask,chosen,gone) != StartFresh
  ensures saved.relay == relay && saved.maker == maker
  ensures saved.mine.route.invite == ask.route.invite && saved.mine.route.agent == ask.route.agent
  ensures chosen ==> saved.mine.route.device == ask.route.device
  ensures saved.mine.program == ask.program
  ensures Resume(saved,relay,maker,ask,chosen,gone) == PollSaved <==> saved.hasId && !gone
{
}

lemma ResumeSigned(t: Trace, saved: PendingFile, a: Approval, proof: Recipe)
  requires Run(t) && saved.hasId && saved.id == a.id && saved.maker == a.signer.keys
  requires RequestProjection(saved.mine,a.signer.addr.account) == a.req
  requires Pending(t,a) && Learn(t,proof) == Signature(a.signer.keys.sign,Publish(a))
  ensures Publish(a) in t && PinBeforeSend(a) in t && Consent(a) in t && Genuine(a.signer)
  ensures saved.mine.pair == a.req.newcomer.keys && Genuine(a.req.newcomer)
  ensures saved.mine.route.device == a.req.newcomer.addr.device && saved.mine.route.agent == a.req.newcomer.addr.agent
{
  DeliveredApprovalOrigin(t,proof,a);
}
