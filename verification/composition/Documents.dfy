// Signatures and MACs authenticate their input bytes. Decoders name the
// resulting typed messages for one fixed key and decryption context.
type Digest = M.Bytes -> M.Bytes
type KeyReader = M.KeyPair -> C.Pair
type RequestReader = M.RequestData -> C.Request
type ApprovalReader = M.ApprovalData -> C.Approval
type LetterReader = M.Direct -> C.Letter
type RoomReader = (M.Group,multiset<M.Slot>) -> C.PostFields

datatype Lookup = Lookup(maker: M.KeyPair, answer: M.KeyPair, digest: Digest, decode: KeyReader)
datatype Submission = Submission(line: C.Line, at: nat, original: M.RequestData, received: M.RequestData,
                                 visible: M.Routing, decode: RequestReader)
datatype Confirmation = Confirmation(original: M.ApprovalData, received: M.ApprovalData, decode: ApprovalReader)
datatype SealedLetter = SealedLetter(original: M.Direct, received: M.Direct, decode: LetterReader)
datatype RoomPacket = RoomPacket(original: M.Group, received: M.Group, sent: seq<M.Slot>,
                                 arrived: seq<M.Slot>, decode: RoomReader)

ghost predicate WellSized(k: M.KeyPair) {
  |k.sign| == M.SignBytes() && |k.box| == M.BoxBytes()
}

ghost predicate IsDigest(xs: M.Bytes) {
  |xs| == 32 && forall b <- xs :: b < 256
}

ghost function HashOf(k: M.KeyPair, hash: Digest): M.Bytes { hash(k.sign+k.box) }

ghost predicate ComputationalBinding(l: Lookup) {
  var a := HashOf(l.maker,l.digest);
  var b := HashOf(l.answer,l.digest);
  IsDigest(a) && IsDigest(b) &&
  (a[..20] == b[..20] ==> l.maker.sign+l.maker.box == l.answer.sign+l.answer.box)
}

lemma TrimDigest(xs: M.Bytes)
  requires IsDigest(xs)
  ensures forall i <- xs[..20] :: i < 256
{
  forall i <- xs[..20] ensures i < 256 { assert i in xs; }
}

ghost function Printed(xs: M.Bytes): M.Bytes
  requires IsDigest(xs)
{
  var bytes := xs[..20];
  TrimDigest(xs);
  D.TwentyBytes(bytes);
  D.Spelling(D.Accumulate(bytes).digits)
}

ghost predicate MatchesLine(l: Lookup, line: C.Line, candidate: C.Pair) {
  WellSized(l.maker) && WellSized(l.answer) && ComputationalBinding(l) &&
  l.decode(l.maker) == line.maker.keys && l.decode(l.answer) == candidate &&
  Printed(HashOf(l.maker,l.digest)) == Printed(HashOf(l.answer,l.digest))
}

lemma PrintedBinding(l: Lookup, line: C.Line, candidate: C.Pair)
  requires MatchesLine(l,line,candidate)
  ensures l.maker == l.answer && candidate == line.maker.keys
{
  var x := HashOf(l.maker,l.digest);
  var y := HashOf(l.answer,l.digest);
  D.FingerprintEquality(x,y);
  assert x[..20] == y[..20];
  M.FixedPairInput(l.maker.sign,l.maker.box,l.answer.sign,l.answer.box);
}

ghost predicate AcceptedRequest(t: C.Trace, a: C.Approval, r: C.Recipe, packet: Submission) {
  C.LocalPin(t,a) && C.HeldLine(t,a,packet.line) && C.Learn(t,r) == C.Presented(packet.line,packet.at) &&
  (packet.at < |t| && t[packet.at].Ask? ==> packet.decode(packet.original) == t[packet.at].request) &&
  a.req == packet.decode(packet.received) &&
  M.Serialize(M.RequestDoc(packet.original)) == M.Serialize(M.RequestDoc(packet.received)) &&
  M.Serialize(M.RouteDoc(packet.received.route)) == M.Serialize(M.RouteDoc(packet.visible))
}

lemma DecodedRequest(t: C.Trace, a: C.Approval, r: C.Recipe, packet: Submission)
  requires AcceptedRequest(t,a,r,packet)
  ensures packet.original == packet.received && packet.original.route == packet.visible
  ensures C.PacketStep(t,C.PinBeforeSend(a),r)
{
  M.HmacBinds(packet.original,packet.received);
  M.RouteBinds(packet.received.route,packet.visible);
  assert C.Decodes(t,packet.at,a.req);
}

ghost predicate AcceptedConfirmation(t: C.Trace, a: C.Approval, r: C.Recipe, x: Confirmation) {
  C.LocalFinish(t,a) && a == x.decode(x.received) &&
  C.Learn(t,r) == C.Signature(a.signer.keys.sign,C.Publish(x.decode(x.original))) &&
  M.Serialize(M.ApprovalDoc(x.original)) == M.Serialize(M.ApprovalDoc(x.received))
}

lemma DecodedConfirmation(t: C.Trace, a: C.Approval, r: C.Recipe, x: Confirmation)
  requires AcceptedConfirmation(t,a,r,x)
  ensures x.original == x.received && C.PacketStep(t,C.Finish(a),r)
{
  M.ApprovalBinds(x.original,x.received);
}

ghost predicate AcceptedLetter(t: C.Trace, m: C.Letter, r: C.Recipe, x: SealedLetter) {
  m == x.decode(x.received) &&
  C.Learn(t,r) == C.Signature(m.from.keys.sign,C.Send(x.decode(x.original))) &&
  M.LinesOk(M.DirectRows(x.original)) && M.LinesOk(M.DirectRows(x.received)) &&
  M.Frame(M.DirectRows(x.original)) == M.Frame(M.DirectRows(x.received))
}

lemma DecodedLetter(t: C.Trace, m: C.Letter, r: C.Recipe, x: SealedLetter)
  requires AcceptedLetter(t,m,r,x)
  ensures x.original == x.received && C.Learn(t,r) == C.Signature(m.from.keys.sign,C.Send(m))
{
  M.DirectAgreement(x.original,x.received);
}

ghost predicate AcceptedGroup(t: C.Trace, m: C.RoomPost, r: C.Recipe, x: RoomPacket) {
  |m.view| > 0 && C.SignedFields(m) == x.decode(x.original,multiset(x.sent)) &&
  C.Learn(t,r) == C.Signature(m.writer.self.keys.sign,C.Broadcast(m)) &&
  M.LinesOk(M.GroupRows(x.original)) && M.LinesOk(M.GroupRows(x.received)) &&
  1 <= |x.sent| <= 20 && 1 <= |x.arrived| <= 20 &&
  (forall k <- x.sent :: M.SlotOk(k)) && (forall k <- x.arrived :: M.SlotOk(k)) &&
  M.Frame(M.GroupRows(x.original)+M.SlotLines(x.sent)) ==
    M.Frame(M.GroupRows(x.received)+M.SlotLines(x.arrived))
}

lemma DecodedGroup(t: C.Trace, m: C.RoomPost, r: C.Recipe, x: RoomPacket)
  requires AcceptedGroup(t,m,r,x)
  ensures x.original == x.received && multiset(x.sent) == multiset(x.arrived)
  ensures C.SignedFields(m) == x.decode(x.received,multiset(x.arrived))
{
  M.GroupAgreement(x.original,x.received,x.sent,x.arrived,x.sent,x.arrived);
}
