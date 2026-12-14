// Ideal authentication yields equality of signed bytes, not equality of
// structured inputs. These lemmas supply that missing step.
lemma HmacBinds(issued: RequestData, received: RequestData)
  requires Serialize(RequestDoc(issued)) == Serialize(RequestDoc(received))
  ensures issued == received
{
  RequestDocValid(issued);
  RequestDocValid(received);
  UniqueDocument(RequestDoc(issued),RequestDoc(received),[],[]);
  RequestDocUnique(issued,received);
}

lemma RouteBinds(issued: Routing, received: Routing)
  requires Serialize(RouteDoc(issued)) == Serialize(RouteDoc(received))
  ensures issued == received
{
  RouteDocValid(issued);
  RouteDocValid(received);
  UniqueDocument(RouteDoc(issued),RouteDoc(received),[],[]);
  RouteDocUnique(issued,received);
}

lemma ApprovalBinds(issued: ApprovalData, received: ApprovalData)
  requires Serialize(ApprovalDoc(issued)) == Serialize(ApprovalDoc(received))
  ensures issued == received
  ensures issued.keys.sign == received.keys.sign && issued.keys.box == received.keys.box
  ensures issued.agents == received.agents && issued.join == received.join
{
  ApprovalDocValid(issued);
  ApprovalDocValid(received);
  UniqueDocument(ApprovalDoc(issued),ApprovalDoc(received),[],[]);
  ApprovalDocUnique(issued,received);
}

lemma WireAgreement(sent: RequestData, decrypted: RequestData, visible: Routing,
                    approved: ApprovalData, stored: ApprovalData)
  requires Serialize(RouteDoc(sent.route)) == Serialize(RouteDoc(visible))
  requires Serialize(RequestDoc(sent)) == Serialize(RequestDoc(decrypted))
  requires approved.keys == decrypted.keys && approved.device == decrypted.route.device
  requires approved.agent == decrypted.route.agent && approved.invite == decrypted.route.invite
  requires Serialize(ApprovalDoc(approved)) == Serialize(ApprovalDoc(stored))
  ensures stored == approved && sent == decrypted
  ensures visible == sent.route == decrypted.route
  ensures stored.invite == sent.route.invite
  ensures stored.keys == sent.keys && stored.device == sent.route.device && stored.agent == sent.route.agent
  ensures stored.agents == approved.agents && stored.email == approved.email
{
  RouteBinds(sent.route,visible);
  HmacBinds(sent,decrypted);
  ApprovalBinds(approved,stored);
}

lemma FixedPairInput(sign: Bytes, box: Bytes, otherSign: Bytes, otherBox: Bytes)
  requires |sign| == SignBytes() && |otherSign| == SignBytes()
  requires |box| == BoxBytes() && |otherBox| == BoxBytes()
  requires sign+box == otherSign+otherBox
  ensures sign == otherSign && box == otherBox
{
  assert sign == (sign+box)[..SignBytes()] == otherSign;
  assert box == (sign+box)[SignBytes()..] == otherBox;
}

ghost function Padded(encoded: Bytes): Bytes
  requires |encoded| <= JoinSize()
{
  encoded + seq(JoinSize()-|encoded|, i => 32)
}

lemma PaddingDoesNotMerge(x: Value, y: Value)
  requires WellFormed(x) && WellFormed(y)
  requires |Serialize(x)| <= JoinSize() && |Serialize(y)| <= JoinSize()
  requires Padded(Serialize(x)) == Padded(Serialize(y))
  ensures x == y
  ensures |Padded(Serialize(x))| == JoinSize()
{
  var a := seq(JoinSize()-|Serialize(x)|, i => 32);
  var b := seq(JoinSize()-|Serialize(y)|, i => 32);
  assert Boundary(a) && Boundary(b);
  UniqueDocument(x,y,a,b);
}

lemma FixedSize(keyBytes: nat, tagBytes: nat)
  requires keyBytes == KemBytes() && tagBytes == 16
  ensures ((JoinSize()+keyBytes+tagBytes)*4 + 2) / 3 <= 8192
  ensures SignBytes() == 1952 && BoxBytes() == 1184 && JoinSize() == 4800
{}
