datatype ReadFacts = ReadFacts(
  relabelled: bool, sameAddress: bool, sameBox: bool, mineSigned: bool,
  remembered: bool, mismatch: bool, hasAnswer: bool, otherAccount: bool,
  validStatement: bool, answerSigned: bool, acceptedPlacement: bool, decrypted: bool)

predicate ShowsSealed(f: ReadFacts) {
  !f.relabelled && f.decrypted &&
  (if !f.sameAddress && !f.sameBox then f.mineSigned
   else if f.remembered then !f.mismatch
   else f.hasAnswer && !f.otherAccount && f.validStatement && f.answerSigned && f.acceptedPlacement)
}

lemma HeldOnMismatch(f: ReadFacts)
  requires f.sameAddress || f.sameBox
  requires f.remembered && f.mismatch
  ensures !ShowsSealed(f)
{}

lemma SenderCopy(t: Trace, packet: Recipe, m: Letter, viewer: Peer)
  requires Run(t) && Active(t,viewer)
  requires m.from.keys.sign == viewer.keys.sign
  requires Learn(t,packet) == Signature(viewer.keys.sign,Send(m))
  ensures Send(m) in t
{
  LocalOrigin(t,viewer);
  SignatureOrigin(t,packet,viewer.keys.sign,Send(m));
}

// Receipt after a rename can use the remembered signing key and original
// signed envelope. Its holder need not still be at the old address.
lemma RememberedDelivery(t: Trace, m: Letter, owner: Peer, remembered: Peer,
                         packet: Recipe, claim: Envelope)
  requires Run(t) && Recorded(t,owner,remembered)
  requires m.from.keys.sign == remembered.keys.sign && m.from.addr.account == remembered.addr.account
  requires Learn(t,packet) == Signature(remembered.keys.sign,Send(m))
  requires claim == Label(m)
  ensures Send(m) in t && m.from.keys == remembered.keys
  ensures claim.source == remembered.addr.account && claim.mid == m.id && claim.thread == m.thread
{
  TrustOrigin(t,owner,remembered);
  SignatureOrigin(t,packet,remembered.keys.sign,Send(m));
  var i := Origin(t,Send(m));
  LocalOrigin(t[..i],m.from);
}

lemma DirectWire(t: Trace, packets: seq<Recipe>, i: nat, r: Recipe)
  requires PacketRun(t,packets) && i < |t| && t[i].Send?
  requires t[i].letter.dest.keys.sign.Local?
  ensures Learn(t,r) != Content(i)
  ensures Genuine(t[i].letter.dest) && Statement(t[..i],t[i].letter.dest)
{
  var m := t[i].letter;
  RefineHistory(t,packets,|t|);
  assert t[..|t|] == t;
  AtStep(t,i);
  assert PacketStep(t[..i],t[i],packets[i]);
  AddressOrigin(t[..i],packets[i],m.dest);
  LocalOrigin(t[..i],m.from);
  assert LocalOnly(Recipients(t[i]));
  NoDerivation(t,r,Content(i));
}
