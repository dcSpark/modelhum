datatype RoomInvite = RoomInvite(room: Bytes, token: Bytes, issuer: Bytes, sign: Bytes,
                                  account: Bytes, role: Bytes, uses: Bytes, deadline: Bytes, issued: Bytes)
datatype RoomRequest = RoomRequest(id: Bytes, room: Bytes, token: Bytes, address: Bytes,
                                   sign: Bytes, box: Bytes, issued: Bytes)

lemma SignedInvitation(g: RoomInvite, copy: RoomInvite)
  requires WellFormed(Atom(g.uses)) && WellFormed(Atom(g.deadline))
  requires WellFormed(Atom(copy.uses)) && WellFormed(Atom(copy.deadline))
  requires Serialize(GrantDoc(g)) == Serialize(GrantDoc(copy))
  ensures g == copy
{
  GrantDocValid(g);
  GrantDocValid(copy);
  UniqueDocument(GrantDoc(g),GrantDoc(copy),[],[]);
  GrantDocUnique(g,copy);
}

lemma SignedPetition(q: RoomRequest, copy: RoomRequest)
  requires Serialize(PetitionDoc(q)) == Serialize(PetitionDoc(copy))
  ensures q == copy
{
  PetitionDocValid(q);
  PetitionDocValid(copy);
  UniqueDocument(PetitionDoc(q),PetitionDoc(copy),[],[]);
  PetitionDocUnique(q,copy);
}

lemma GroupAdmissionBytes(g: RoomInvite, q: RoomRequest, grant: RoomInvite, request: RoomRequest)
  requires WellFormed(Atom(g.uses)) && WellFormed(Atom(g.deadline))
  requires WellFormed(Atom(grant.uses)) && WellFormed(Atom(grant.deadline))
  requires Serialize(GrantDoc(g)) == Serialize(GrantDoc(grant))
  requires Serialize(PetitionDoc(q)) == Serialize(PetitionDoc(request))
  requires grant.token == request.token && grant.room == request.room
  ensures g.token == q.token && g.room == q.room
  ensures request.id == q.id && request.sign == q.sign && request.box == q.box && request.address == q.address
  ensures grant.sign == g.sign && grant.issuer == g.issuer && grant.role == g.role
  ensures grant.account == g.account && grant.uses == g.uses && grant.deadline == g.deadline
{
  SignedInvitation(g,grant);
  SignedPetition(q,request);
}
