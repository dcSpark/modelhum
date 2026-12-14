// -*- mode: Bluespec; -*-
// Joining a computer to the person's account with their approval (rule A-13 in addresses.md
// says the flow), and what a relay that sits between the two computers can and cannot do then.
// The rules are in privacy.md, P-17 to P-22, P-24 and P-25, and each property below names the rule it checks.
//
// The person makes a line on a computer of theirs, the inviting machine. The line carries a
// secret and FP, the fingerprint of the signing and box keys of the agent that made it. The
// relay gets the secret's hash. The person pastes the line into an AI on the new computer,
// which checks the offered public keys against FP before sealing its request and HMAC
// to the inviting agent. The inviting machine opens it, checks the HMAC and on Approve
// pins both new keys, then signs a statement that names them and lists the keys of its own agents. The new
// computer accepts only an approval whose signer has the line's FP and whose statement is for
// its own keys, its own request and its line, and then pins the keys that the statement lists.
//
// Everything between the two computers goes through the relay, and the relay is held to no
// rule. It may drop, delay, reorder and replay what it carries. It gives each request the id it
// likes. It shows the inviting machine requests of its own, with any keys and any proof that it
// carried or can make, and the new computer's request with other keys in it. It tells the new
// computer that it was declined, or that its request ran out, whatever the person did. It hands
// the new computer an approval that it signed with keys of its own, or a real one that was for
// another request or an earlier line, with any keys named as the signer's and any address for
// them. It keeps the new agent's token. We conservatively give the relay the original
// proof replay choices even for encrypted requests. We assume ideal HPKE. It cannot
// sign with an agent's keys (P-1), make an HMAC without the secret, get the secret back from its
// hash or from an HMAC, or find other keys with the line's FP. The model assumes those of
// SHA-256, HMAC-SHA256 and ML-DSA-65, and of the 160 bits of FP.
//
// The clients' decisions are the pure definitions below, named so that a replay test can give
// the same inputs to the client's code and compare, as test/trust-replay.test.ts does for
// keys.qnt. test/join-replay.test.ts is that test: it samples histories of this model and gives
// each step's inputs to client/src/join.ts, with real keys, HMACs and signatures. The invite
// check in checkApproval is never the deciding one here, because this model has one live line;
// a relay that holds a second live line of the same machine is not modeled yet.
//   fingerprint, inviteId, requestOf, proofOf       what the line and a request carry
//   checkProof, verify                              modelhum agents joins (its `verified`)
//   shows, approvable, listedAgents, statementFor   modelhum agents approve
//   checkApproval, pinsOf                           modelhum setup --invite, on "approved"
//
//   quint verify spec/joining.qnt --invariant=allRules --backend=tlc
//
// checks every rule in every history, of any length. What a relay that has the line itself can
// do is shown, not hidden, by a property that is expected to fail:
//
//   quint run spec/joining.qnt --invariant=relayNeverJoins

module joining {
  // A set of keys is two numbers: the key that signs, and the key that messages are encrypted
  // for. An agent's keys are { sign: n, box: n }. The relay's own are 9, and it holds the
  // private halves of those and of no others.
  type Keys = { sign: int, box: int }
  // An agent's keys at its full address, as an approval lists them.
  type Entry = { address: str, keys: Keys }

  pure val RELAYS_OWN = 9
  pure val RELAYS: Keys = { sign: 9, box: 9 }
  // The agent that makes the line, at the address a, and another agent on the inviting
  // machine, at b. The account has a third agent, on a third machine, at c.
  pure val INVITER: Keys = { sign: 1, box: 1 }
  pure val TRUE_KEYS: str -> Keys = Map("a" -> INVITER, "b" -> { sign: 2, box: 2 }, "c" -> { sign: 3, box: 3 })
  pure val ADDRESSES = Set("a", "b", "c")
  // The agents of the inviting machine, whose keys it made.
  pure val OWN_AGENTS: Set[Entry] = Set({ address: "a", keys: INVITER }, { address: "b", keys: TRUE_KEYS.get("b") })
  // The keys the inviting machine holds for c, which it got from the relay on first use (P-7).
  // Here they are the relay's own, as keys.qnt shows that a relay can make them.
  pure val KNOWN_AGENTS: Set[Entry] = Set({ address: "c", keys: RELAYS })
  // The keys the new computer makes: the first time it asks, and when it asks again with new ones.
  pure val FIRST_KEYS: Keys = { sign: 4, box: 4 }
  pure val NEXT_KEYS: Keys = { sign: 5, box: 5 }
  pure val NO_KEYS: Keys = { sign: 0, box: 0 }
  // The line's secret, and the secret of an earlier line by which another computer joined, with
  // the keys 6. 0 is no secret: a value made without it.
  pure val SECRET = 1
  pure val EARLIER_SECRET = 2
  pure val EARLIER_KEYS: Keys = { sign: 6, box: 6 }
  // The ids the relay gives join requests. It chooses them, also one it gave before: 3 is the
  // earlier line's request, which the person approved.
  pure val JOINS = Set(1, 2, 3)
  pure val EARLIER_JOIN = 3
  // How many times the new computer asks. It asks again when setup runs again after a no, a
  // request that ran out, or an approval that it refused.
  pure val ASKS = 2

  // ---- the clients' decisions ----------------------------------------------------------------

  // FP: the first 20 bytes of SHA-256 of the signing key followed by the box key. One number for
  // each pair of keys, so that no other keys have the same FP.
  pure def fingerprint(k: Keys): int = k.sign * 10 + k.box

  // INVITE: the hash of the secret. It is all that the relay gets of the secret.
  pure def inviteId(secret: int): int = 100 + secret

  // The line: TOKEN = hi_<SECRET>.<FP>.
  type Line = { secret: int, fp: int }
  pure def lineOf(secret: int, maker: Keys): Line = { secret: secret, fp: fingerprint(maker) }
  pure val LINE: Line = lineOf(SECRET, INVITER)

  // The signer's pair, either half replaced, the relay's pair or another agent's pair.
  pure val SIGNERS: Set[Keys] = Set(INVITER, { sign: 1, box: RELAYS_OWN }, { sign: RELAYS_OWN, box: 1 }, RELAYS, TRUE_KEYS.get("b"))

  // A failed lookup ends this attempt without publishing a request.
  pure def inviterKeys(line: Line, offered: Keys): Keys =
    if (fingerprint(offered) == line.fp) offered else NO_KEYS

  pure val RECIPIENTS = SIGNERS.map(k => inviterKeys(LINE, k)).exclude(Set(NO_KEYS))

  // REQUEST. The machine id and the names in it are left out: the proof covers them as it
  // covers the keys, and the relay's answers do not depend on them here.
  type Request = { invite: int, keys: Keys }
  pure def requestOf(line: Line, mine: Keys): Request = { invite: inviteId(line.secret), keys: mine }

  // PROOF: the HMAC-SHA256 of the request under the secret. It is opaque: the secret it was made
  // with, 0 for a value made without it, and the request it covers.
  type Proof = { key: int, covers: Request }
  pure def proofOf(secret: int, r: Request): Proof = { key: secret, covers: r }

  // What the relay reads of the invite that the inviting machine makes, and of a request. It
  // reads the routing fields. Neither the invitation nor the request discloses the secret.
  pure def readOfInvite(secret: int): Set[int] = Set(inviteId(secret))
  pure def readOfRequest(r: Request): Set[int] = Set(r.invite)

  // Whether a proof checks with a secret, for a request.
  pure def checkProof(secret: int, r: Request, p: Proof): bool = secret != 0 and p == proofOf(secret, r)

  // modelhum agents joins, for a request it is shown. `held` is the secret that this machine
  // holds for the line in invites.json, 0 once the line ran out or was used.
  //   "true"   the proof checks with the secret: the request is the line holder's
  //   "false"  it does not: the request is not the line holder's, and the app offers Decline only
  //   "null"   this machine holds no secret for the request's invite
  pure def verify(held: int, r: Request, p: Proof): str =
    if (held == 0 or r.invite != inviteId(held)) "null"
    else if (checkProof(held, r, p)) "true"
    else "false"

  // Whether the app shows a request for the person to answer: one that the person has not
  // answered on this machine, under that id.
  pure def shows(answered: Set[int], join: int): bool = not(answered.contains(join))

  // modelhum agents approve: a request that the app shows and whose proof checks.
  pure def approvable(held: int, answered: Set[int], join: int, r: Request, p: Proof): bool =
    shows(answered, join) and verify(held, r, p) == "true"

  // The agents an approval lists: the inviting machine's own, whose keys it made, the signer
  // among them. Not the keys it only got from the relay.
  pure def listedAgents(own: Set[Entry], known: Set[Entry]): Set[Entry] = own

  // The statement that the inviting agent signs.
  type Statement = { join: int, invite: int, keys: Keys, agents: Set[Entry] }
  pure val NO_STATEMENT: Statement = { join: 0, invite: 0, keys: NO_KEYS, agents: Set() }
  pure def statementFor(join: int, r: Request, agents: Set[Entry]): Statement =
    { join: join, invite: r.invite, keys: r.keys, agents: agents }

  // What the new computer gets with "approved". The signature is opaque: `signedBy` is the key
  // that made it, over `statement`. `signer` and `signerAddress` are the relay's word, outside
  // the signature.
  type Approval = { statement: Statement, signedBy: int, signer: Keys, signerAddress: str }

  // modelhum setup --invite, on "approved": the signer has the line's FP, the signature is the
  // signer's over this statement, and the statement is for this join, this line and this
  // machine's keys.
  pure def checkApproval(line: Line, join: int, mine: Keys, a: Approval): bool = and {
    fingerprint(a.signer) == line.fp,
    a.signedBy == a.signer.sign,
    a.statement.join == join,
    a.statement.invite == inviteId(line.secret),
    a.statement.keys == mine,
    a.statement.agents.exists(e => e.keys == a.signer),
  }

  // What it pins once the approval checks: each agent the statement lists, with the keys and at
  // the address the statement gives. The signer is among them. Nothing comes from `signer` or
  // `signerAddress`, which no signature covers.
  pure def pinsOf(a: Approval): Set[Entry] = a.statement.agents

  // ---- the world -----------------------------------------------------------------------------

  // What the inviting agent signed for the earlier line, which the relay carried and keeps.
  pure val EARLIER: Statement = {
    join: EARLIER_JOIN, invite: inviteId(EARLIER_SECRET), keys: EARLIER_KEYS,
    agents: listedAgents(OWN_AGENTS, KNOWN_AGENTS),
  }

  // The inviting machine: the secret it holds for the line, the ids of the requests the person
  // answered there, and every statement its agent signed.
  var held: int
  var answered: Set[int]
  // 'signed' contains only approvals released to the relay. The approved request
  // and the durable inviter pin are local steps before publication.
  var prepared: Statement
  var inviterPins: Set[Entry]
  var signed: Set[Statement]
  // The new computer. It holds the line from the start. `status` is "none" before it asks, then
  // "waiting", "joined", "declined", "expired", or "refused" (an approval that failed its check).
  // `join` and `newKeys` are those of its latest request, `pins` what it pinned, and `joinedBy` the
  // statement it accepted.
  var status: str
  var join: int
  var newKeys: Keys
  var asked: int
  var pins: Set[Entry]
  var joinedBy: Statement
  // The relay: what it read, and the proofs it carried.
  var relayRead: Set[int]
  var proofs: Set[Proof]
  // What has happened so far. `holdersKeys` are the keys that a holder of a line of the inviting
  // machine made: the new computer, and the computer that joined by the earlier line.
  var holdersKeys: Set[Keys]
  var sealedFor: Set[Keys]
  var personApproved: Set[{ join: int, keys: Keys }]
  var declined: Set[int]
  var lineRanOut: bool
  var signedAfterItRanOut: bool
  var relayHasTheLine: bool

  // The history starts once the person made the line, the inviting machine told the relay its
  // invite, and the person pasted the line into the AI on the new computer. The earlier line was
  // used before: the relay has its request and proof, and the approval.
  action init = all {
    held' = LINE.secret,
    answered' = Set(EARLIER_JOIN),
    prepared' = NO_STATEMENT,
    inviterPins' = Set(),
    signed' = Set(EARLIER),
    status' = "none",
    join' = 0,
    newKeys' = NO_KEYS,
    asked' = 0,
    pins' = Set(),
    joinedBy' = NO_STATEMENT,
    relayRead' = readOfInvite(LINE.secret),
    proofs' = Set(proofOf(EARLIER_SECRET, { invite: inviteId(EARLIER_SECRET), keys: EARLIER_KEYS })),
    holdersKeys' = Set(EARLIER_KEYS), sealedFor' = Set(),
    personApproved' = Set({ join: EARLIER_JOIN, keys: EARLIER_KEYS }),
    declined' = Set(),
    lineRanOut' = false,
    signedAfterItRanOut' = false,
    relayHasTheLine' = false,
  }

  action inviterUnchanged = all { prepared' = prepared, inviterPins' = inviterPins, held' = held, answered' = answered, signed' = signed, personApproved' = personApproved, declined' = declined, signedAfterItRanOut' = signedAfterItRanOut }
  action newComputerUnchanged = all { status' = status, join' = join, newKeys' = newKeys, asked' = asked, pins' = pins, joinedBy' = joinedBy, holdersKeys' = holdersKeys, sealedFor' = sealedFor }

  // The new computer asks to join. setup --invite makes keys, or keeps the ones it made when it
  // asks again, and posts its request and proof. The relay gives the request any id.
  action newComputerAsks = {
    nondet fresh = Set(true, false).oneOf()
    nondet id = JOINS.oneOf()
    val k = if (asked == 0) FIRST_KEYS else if (fresh) NEXT_KEYS else newKeys
    val r = requestOf(LINE, k)
    all {
      Set("none", "declined", "expired", "refused").contains(status),
      asked < ASKS,
      status' = "waiting", join' = id, newKeys' = k, asked' = asked + 1,
      RECIPIENTS != Set(),
      sealedFor' = sealedFor.union(RECIPIENTS),
      holdersKeys' = holdersKeys.union(Set(k)),
      pins' = pins, joinedBy' = joinedBy,
      relayRead' = relayRead.union(readOfRequest(r)),
      proofs' = proofs.union(Set(proofOf(LINE.secret, r))),
      inviterUnchanged,
      lineRanOut' = lineRanOut, relayHasTheLine' = relayHasTheLine,
    }
  }

  // What the relay can show the inviting machine as a request of the line: any keys that a line
  // holder made, its own, or either half of a line holder's pair with the relay's other half. With each, a proof
  // that it carried, or one that it makes, which checks only when it has the secret.
  def requestKeys: Set[Keys] = holdersKeys.union(Set(RELAYS))
    .union(holdersKeys.map(k => { sign: k.sign, box: RELAYS_OWN }))
    .union(holdersKeys.map(k => { sign: RELAYS_OWN, box: k.box }))
  def proofsFor(r: Request): Set[Proof] = proofs.union(Set(proofOf(if (relayRead.contains(SECRET)) SECRET else 0, r)))

  // The relay shows the inviting machine a request under an id, and the person approves or
  // declines it in the app. Approve fixes the statement and consumes the line. The machine
  // forgets its secret.
  action personAnswers = {
    nondet id = JOINS.oneOf()
    nondet k = requestKeys.oneOf()
    val r = { invite: inviteId(SECRET), keys: k }
    nondet p = proofsFor(r).oneOf()
    nondet approve = Set(true, false).oneOf()
    all {
      if (approve) all {
        approvable(held, answered, id, r, p),
        prepared' = statementFor(id, r, listedAgents(OWN_AGENTS, KNOWN_AGENTS)),
        held' = 0,
        personApproved' = personApproved.union(Set({ join: id, keys: k })),
        signedAfterItRanOut' = (signedAfterItRanOut or lineRanOut),
        declined' = declined,
      } else all {
        shows(answered, id),
        prepared' = prepared, held' = held, personApproved' = personApproved, signedAfterItRanOut' = signedAfterItRanOut,
        declined' = declined.union(Set(id)),
      },
      signed' = signed, inviterPins' = inviterPins,
      answered' = answered.union(Set(id)),
      newComputerUnchanged,
      relayRead' = relayRead, proofs' = proofs, lineRanOut' = lineRanOut, relayHasTheLine' = relayHasTheLine,
    }
  }

  // "n" denotes the full address from the local account and the authenticated
  // request. No reply from the relay participates in either client's pin.
  pure def approvedAgent(st: Statement): Entry = { address: "n", keys: st.keys }

  action keepApproval = all {
    prepared != NO_STATEMENT,
    prepared' = prepared, held' = held, answered' = answered, personApproved' = personApproved,
    declined' = declined, signedAfterItRanOut' = signedAfterItRanOut,
    newComputerUnchanged,
    relayRead' = relayRead, proofs' = proofs, lineRanOut' = lineRanOut, relayHasTheLine' = relayHasTheLine,
  }

  action saveInviterPin = all {
    keepApproval, inviterPins == Set(),
    inviterPins' = Set(approvedAgent(prepared)), signed' = signed,
  }

  action publishApproval = all {
    keepApproval, inviterPins != Set(), not(signed.contains(prepared)),
    inviterPins' = inviterPins, signed' = signed.union(Set(prepared)),
  }

  // Every statement that the relay can put in an approval: one that the inviting agent signed,
  // or one it wrote itself for the new computer's request, listing its own keys.
  def forgedStatements: Set[Statement] = Set(
    { join: join, invite: inviteId(SECRET), keys: newKeys, agents: Set({ address: "a", keys: INVITER }, { address: "b", keys: RELAYS }, { address: "c", keys: RELAYS }) },
    { join: join, invite: inviteId(SECRET), keys: newKeys, agents: Set({ address: "a", keys: { sign: 1, box: RELAYS_OWN } }) },
  )
  // The relay answers the new computer's poll with "approved" and an approval of its choice.
  // A signature by the inviting agent is one only over a statement that it signed.
  action relayHandsAnApproval = {
    nondet st = signed.union(forgedStatements).oneOf()
    nondet by = (if (signed.contains(st)) Set(INVITER.sign, RELAYS_OWN) else Set(RELAYS_OWN)).oneOf()
    nondet signer = SIGNERS.oneOf()
    nondet at = ADDRESSES.oneOf()
    val a = { statement: st, signedBy: by, signer: signer, signerAddress: at }
    val ok = checkApproval(LINE, join, newKeys, a)
    all {
      status == "waiting",
      status' = if (ok) "joined" else "refused",
      pins' = if (ok) pinsOf(a) else pins,
      joinedBy' = if (ok) st else joinedBy,
      join' = join, newKeys' = newKeys, asked' = asked, holdersKeys' = holdersKeys, sealedFor' = sealedFor,
      inviterUnchanged,
      relayRead' = relayRead, proofs' = proofs, lineRanOut' = lineRanOut, relayHasTheLine' = relayHasTheLine,
    }
  }

  // The relay answers the poll with "declined" or "expired", whatever the person did. The new
  // computer stops waiting on that request.
  action relaySaysNo = {
    nondet answer = Set("declined", "expired").oneOf()
    all {
      status == "waiting",
      status' = answer,
      join' = join, newKeys' = newKeys, asked' = asked, holdersKeys' = holdersKeys, sealedFor' = sealedFor, pins' = pins, joinedBy' = joinedBy,
      inviterUnchanged,
      relayRead' = relayRead, proofs' = proofs, lineRanOut' = lineRanOut, relayHasTheLine' = relayHasTheLine,
    }
  }

  // The line runs out, or the person cancels it: the inviting machine forgets its secret.
  action lineRunsOut = all {
    held != 0,
    held' = 0,
    lineRanOut' = true,
    prepared' = prepared, inviterPins' = inviterPins,
    answered' = answered, signed' = signed, personApproved' = personApproved, declined' = declined, signedAfterItRanOut' = signedAfterItRanOut,
    newComputerUnchanged,
    relayRead' = relayRead, proofs' = proofs, relayHasTheLine' = relayHasTheLine,
  }

  // The relay gets the line itself: the person pasted it where the relay reads it, or the new
  // computer ran an installer that the relay changed, which passes the line on. This is the
  // limit that privacy.md describes.
  action relayGetsTheLine = all {
    not(relayHasTheLine),
    relayHasTheLine' = true,
    relayRead' = relayRead.union(Set(LINE.secret)),
    inviterUnchanged,
    newComputerUnchanged,
    proofs' = proofs, lineRanOut' = lineRanOut,
  }

  // A subset of step for sampling successful joins in test/join-replay.test.ts.
  // This sampling schedule is never used for exhaustive checking.
  action sampleJoin =
    if (status == "none") any { newComputerAsks, relayGetsTheLine }
    else if (status != "waiting") any { newComputerAsks }
    else if (prepared == NO_STATEMENT and asked == 1) any { personAnswers, relaySaysNo }
    else if (prepared == NO_STATEMENT) any { personAnswers }
    else if (inviterPins == Set()) any { saveInviterPin }
    else if (not(signed.contains(prepared))) any { publishApproval }
    else any { relayHandsAnApproval }

  // The person delivers the line privately to the intended computer.
  action secureStep = any { newComputerAsks, personAnswers, saveInviterPin, publishApproval, relayHandsAnApproval, relaySaysNo, lineRunsOut }

  action step = any { newComputerAsks, personAnswers, saveInviterPin, publishApproval, relayHandsAnApproval, relaySaysNo, lineRunsOut, relayGetsTheLine }

  // What the new computer sends to an agent it pinned is encrypted for the box key it pinned,
  // and the relay reads it when that key is its own, as in keys.qnt.
  def relayReadsWhatItSends: bool = pins.exists(e => e.keys.box == RELAYS_OWN)

  // ---- what holds whatever the relay does -----------------------------------------------------

  // P-17: the new computer counts itself joined only with a statement that the line's agent
  // signed (the only statements in `signed`, and the only keys with the line's FP), for its own
  // keys, its own request and its line. A check that fails saves nothing.
  val joinedOnlyByTheLinesMachine = and {
    status == "joined" implies and {
      signed.contains(joinedBy),
      joinedBy.keys == newKeys,
      joinedBy.join == join,
      joinedBy.invite == inviteId(LINE.secret),
    },
    status != "joined" implies pins == Set(),
  }

  // P-18: the inviting machine approves only keys that a holder of its line made, unless the
  // relay has the line itself.
  val approvedOnlyTheLineHolder =
    signed.forall(st => holdersKeys.contains(st.keys) or relayHasTheLine)

  // P-19: the secret never reaches the relay, unless the line itself does.
  val secretNeverReachesTheRelay =
    relayRead.contains(LINE.secret) implies relayHasTheLine

  // P-20: the new computer pins the inviting agent and the agents of the statement with the keys
  // they have, as the line's agent signed them, so the relay reads nothing it sends them.
  val pinsAreTheLinesWord = and {
    pins.forall(e => TRUE_KEYS.get(e.address) == e.keys and signed.exists(st => st.agents.contains(e))),
    not(relayReadsWhatItSends),
    status == "joined" implies pins.contains({ address: "a", keys: INVITER }),
  }

  // P-21: the inviting agent signs only what the person approved, and the new computer joins
  // only by a request of its own that the person approved.
  val joinedOnlyOnThePersonsApprove = and {
    signed.forall(st => personApproved.contains({ join: st.join, keys: st.keys })),
    status == "joined" implies personApproved.contains({ join: join, keys: newKeys }),
  }

  // P-22: a request that the person declined is never approved, nothing is signed once the line
  // ran out, a line is approved once, and a new computer never joins by a request that the
  // person declined.
  val declinedOrRanOutNeverJoins = and {
    signed.forall(st => not(declined.contains(st.join))),
    not(signedAfterItRanOut),
    signed.filter(st => st.invite == inviteId(LINE.secret)).size() <= 1,
    status == "joined" implies not(declined.contains(join)),
  }

  // P-25: check both components before sending, even on a retry.
  val checksBeforeSending = and {
    SIGNERS.forall(k => inviterKeys(LINE, k) == (if (k == INVITER) INVITER else NO_KEYS)),
    sealedFor == (if (asked == 0) Set() else Set(INVITER)),
  }

  // P-24: with an authentic, confidential line the inviter pins only the
  // requested pair. Once published it is present even without a relay reply.
  val authenticatedPairs = and {
    checksBeforeSending,
    inviterPins.forall(e => and {
      e.address == "n",
      e.keys == prepared.keys,
      personApproved.contains({ join: prepared.join, keys: e.keys }),
      proofs.contains(proofOf(SECRET, { invite: inviteId(SECRET), keys: e.keys })),
      holdersKeys.contains(e.keys),
      e.keys.sign != RELAYS_OWN, e.keys.box != RELAYS_OWN,
    }),
    signed.forall(st => st.invite == inviteId(LINE.secret) implies
      inviterPins == Set({ address: "n", keys: st.keys })),
    status == "joined" implies and {
      inviterPins == Set({ address: "n", keys: newKeys }),
      pins == OWN_AGENTS,
      pins.contains({ address: "a", keys: INVITER }),
    },
  }

  val allRules = and {
    checksBeforeSending,
    not(relayHasTheLine) implies authenticatedPairs,
    joinedOnlyByTheLinesMachine,
    approvedOnlyTheLineHolder,
    secretNeverReachesTheRelay,
    pinsAreTheLinesWord,
    joinedOnlyOnThePersonsApprove,
    declinedOrRanOutNeverJoins,
  }

  // ---- what does not hold ---------------------------------------------------------------------

  // This is false, and the model finds the history that shows it: the relay gets the line, asks
  // to join with its own keys and a proof made with the secret, the inviting machine shows the
  // request as the line holder's, and the person approves it. The relay then has an agent of the
  // account that the inviting machine signed for. Nobody is told. What the new computer pins
  // stays right (P-20). See "What this does not protect" in privacy.md.
  val relayNeverJoins = signed.forall(st => st.keys.sign != RELAYS_OWN and st.keys.box != RELAYS_OWN)
}
