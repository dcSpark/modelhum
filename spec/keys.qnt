// -*- mode: Bluespec; -*-
// What a relay that sits between two people's agents can and cannot do. The rules are in
// privacy.md, and each property below names the rule it checks.
//
// One machine, the holder, talks with the two agents of a contact. Everything the holder
// learns about them comes through the relay, and the relay is held to no rule: it may answer a
// question about one address with any keys and any address, show an agent's old statement
// again, write messages itself, deliver a real message under another id or in another
// conversation, and deliver text with no signature at all. The contact's agents are renamed,
// swap names, are removed, and have their machines set up again.
//
// The holder's decisions are the pure definitions decideSend, decideOpen and trusted. They are
// the same decisions as client/src/trust.ts makes, and test/trust-replay.test.ts
// runs histories of this model against that code.
//
//   quint verify spec/keys.qnt --invariant=allRules --backend=tlc
//
// checks every rule in every history. What a relay that lies from the first message can do is
// shown, not hidden, by a property that is expected to fail:
//
//   quint run spec/keys.qnt --invariant=relayNeverReadsOrForges

module keys {
  // A set of keys is a number. Agent 1 has keys 10, then 11 once its machine is set up again,
  // and agent 2 has 20. The relay's own keys are 99. 0 means no keys.
  pure val RELAYS_OWN = 99
  pure val AGENTS = Set(1, 2)
  pure val ADDRESSES = Set("a", "b", "c")
  pure val LAST_TIME = 2
  pure val IDS = Set(1, 2)
  // How long a history is. Every history of this many steps is checked: 391,941 states.
  pure val STEPS = 6
  
  // An agent's signed word that it is at an address, with the time it said so (P-9).
  type Statement = { key: int, address: str, at: int }
  // What the holder remembers of one set of keys. The address is "" when the holder knows none
  // for them now.
  type Pin = { key: int, address: str, comparison: str, statedAt: int }
  // A message as its writer signed it: its id and its conversation are under the signature.
  type Signed = { id: int, thread: int, key: int }

  pure val NO_STATEMENT: Statement = { key: 0, address: "", at: 0 }
  // ---- the holder's decisions (client/src/trust.ts) --------------------------------------

  pure def pinOf(pins: Set[Pin], key: int): Set[Pin] = pins.filter(p => p.key == key)
  pure def pinAt(pins: Set[Pin], address: str): Set[Pin] = pins.filter(p => p.address == address)
  pure def keyAt(pins: Set[Pin], address: str): int = pinAt(pins, address).fold(0, (none, p) => p.key)

  // The remembered keys of a statement go to its address.
  pure def moved(pins: Set[Pin], s: Statement): Set[Pin] =
    pins.map(p => if (p.key == s.key) { ...p, address: s.address, statedAt: s.at } else p)

  // Whether a statement may be believed: its signature holds, and it is not older than the
  // newest one the holder has seen from the same keys.
  pure def current(pins: Set[Pin], s: Statement, signed: bool): bool =
    signed and pinOf(pins, s.key).forall(p => s.at >= p.statedAt)

  // The holder's pins once the keys that it remembers at an address have said that they left
  // it, for an address that no other keys hold but the ones that now come to this one, as when
  // two agents swap names. Without their word, nothing changes: remembered keys keep their
  // address (P-7).
  pure def vacated(pins: Set[Pin], address: str, coming: int, left: Statement, leftSigned: bool): Set[Pin] =
    if (left.key != 0 and left.key == keyAt(pins, address) and left.key != coming and left.address != address
        and current(pins, left, leftSigned) and pinAt(pins, left.address).forall(p => p.key == coming))
      moved(pins, left)
    else pins

  // P-7 and P-8, for sending and for reading alike: what the holder does with keys that the
  // relay gives for an address.
  //   "known"      it remembers the keys. They may have a new address.
  //   "first use"  it remembers nothing at the address, and not these keys.
  //   "changed"    it remembers other keys at the address, and they did not say they left.
  //   "wrong address", "bad statement"   the answer is not about the address, or not signed
  //                by the keys it gives, or older than one already seen.
  pure def placed(pins: Set[Pin], asked: str, s: Statement, signed: bool, left: Statement, leftSigned: bool): { outcome: str, pins: Set[Pin] } =
    if (s.address != asked) { outcome: "wrong address", pins: pins }
    else if (not(current(pins, s, signed))) { outcome: "bad statement", pins: pins }
    else if (pinOf(pins, s.key).exists(p => p.comparison == "mismatched")) { outcome: "mismatched", pins: pins }
    else {
      val free = vacated(pins, asked, s.key, left, leftSigned)
      val there = keyAt(free, asked)
      if (there != 0 and there != s.key) { outcome: "changed", pins: pins }
      else if (pinOf(free, s.key).size() > 0) { outcome: "known", pins: moved(free, s) }
      else { outcome: "first use", pins: free.union(Set({ key: s.key, address: asked, comparison: "unchecked", statedAt: s.at })) }
    }

  // A first message to an agent the holder does not know needs the person's word (P-9).
  pure def decideSend(pins: Set[Pin], asked: str, s: Statement, signed: bool, left: Statement, leftSigned: bool, newAgent: bool): { outcome: str, pins: Set[Pin] } = {
    val p = placed(pins, asked, s, signed, left, leftSigned)
    if (p.outcome == "first use" and not(newAgent)) { outcome: "new agent", pins: pins } else p
  }

  // P-8: the person accepts the keys that the relay gives for an address. The keys remembered
  // there lose the address, and stay remembered.
  pure def trusted(pins: Set[Pin], asked: str, s: Statement, signed: bool): { outcome: str, pins: Set[Pin] } = {
    val freed = pins.map(p => if (p.address == asked and p.key != s.key) { ...p, address: "" } else p)
    placed(freed, asked, s, signed, NO_STATEMENT, false)
  }

  // P-5 and P-6: a message is shown when it is signed with keys the holder remembers, whatever
  // the relay says of its sender now. With none remembered that fit, the relay's word about
  // the sender is taken as for a send. What the relay says of the id and the conversation has
  // to be what the writer signed. Text with no signature is from before encryption, and it is
  // shown only on a machine that remembers no keys of the contact at all.
  pure def decideOpen(pins: Set[Pin], m: Signed, saysId: int, saysThread: int, s: Statement, signed: bool, plainAllowed: bool): { outcome: str, pins: Set[Pin] } =
    if (m.key == 0) { outcome: if (plainAllowed and pins.size() == 0) "plain" else "held", pins: pins }
    else if (saysId != m.id or saysThread != m.thread) { outcome: "held", pins: pins }
    else if (pinOf(pins, m.key).exists(p => p.comparison == "mismatched")) { outcome: "held", pins: pins }
    else if (pinOf(pins, m.key).size() > 0) { outcome: "known", pins: pins }
    else if (s.key != m.key) { outcome: "held", pins: pins }
    else {
      val p = placed(pins, s.address, s, signed, NO_STATEMENT, false)
      if (p.outcome == "first use") p else { outcome: "held", pins: pins }
    }

  // ---- the world ------------------------------------------------------------------------------

  // What the last step did, as far as the properties need it.
  type Event = {
    // "sent": the holder encrypted a message for `key`, to reach the address `asked`.
    // "shown": the holder showed a message as the contact's, signed with `key`. "plain": the
    // same, with no signature. "held": it did not show a message signed with `key`, and
    // `anyKeys` says whether it remembered those keys. "": nothing was sent or looked at.
    what: str,
    key: int,
    asked: str,
    // The keys the holder remembered at that address, unless they had said that they left it,
    // and whether it remembered any keys.
    keyThere: int,
    anyKeys: bool,
    // For a message shown or held: whether the contact's agent wrote it, with this id and in
    // this conversation. For one sent: whether the statement it went by was the newest that the
    // holder had seen from those keys.
    genuine: bool,
    // Whether the two people compared the code of `key`, and it matched.
    compared: bool,
  }
  pure val NOTHING: Event = { what: "", key: 0, asked: "", keyThere: 0, anyKeys: false, genuine: false, compared: false }

  // The contact's agents: which of its machines' keys each has, and its address, "" once it
  // is removed.
  var generation: int -> int
  var address: int -> str
  // What each agent last said of its address, and all that was ever said.
  var latest: int -> Statement
  var said: Set[Statement]
  var time: int
  // The messages the contact's agents wrote.
  var written: Set[Signed]
  // What the holder remembers.
  var pins: Set[Pin]
  var last: Event
  // What the last step told the person.
  var told: str
  // What has happened so far.
  var relayLied: bool
  var personTrusted: bool
  var setUpAgainOrRemoved: bool
  var nameReused: bool
  var steps: int

  def keyNow(agent: int): int = agent * 10 + generation.get(agent)
  // The relay can sign anything with its own keys, and nothing with an agent's (P-1).
  def signs(s: Statement): bool = s.key == RELAYS_OWN or said.contains(s)
  // What an honest relay answers for an address: the last statement of the agent there.
  def honest(asked: str, s: Statement): bool = AGENTS.exists(a => address.get(a) == asked and s == latest.get(a))
  // What an honest relay gives as the word of the keys that the holder remembers at an address.
  // Everything the relay can put in front of the holder as a statement: what an agent signed
  // at any time, what the relay signs with its own keys, old or new, and a statement with no
  // good signature, which stands for all of those.
  def claims: Set[Statement] = said
    .union(tuples(ADDRESSES, Set(0, LAST_TIME)).map(t => { key: RELAYS_OWN, address: t._1, at: t._2 }))
    .union(ADDRESSES.map(a => { key: 20, address: a, at: LAST_TIME + 1 }))
    .union(Set(NO_STATEMENT))
  // Whether the keys that the holder remembers at an address said, since the holder last heard
  // of them, that they are somewhere else.
  def leftIt(where: str): bool =
    pinAt(pins, where).exists(p => said.exists(st => st.key == p.key and st.address != where and st.at > p.statedAt))
  def honestLeft(asked: str, left: Statement): bool = {
    val there = keyAt(pins, asked)
    left == NO_STATEMENT or AGENTS.exists(a => keyNow(a) == there and left == latest.get(a))
  }

  action init = all {
    generation' = AGENTS.mapBy(a => 0),
    address' = Map(1 -> "a", 2 -> "b"),
    latest' = Map(1 -> { key: 10, address: "a", at: 0 }, 2 -> { key: 20, address: "b", at: 0 }),
    said' = Set({ key: 10, address: "a", at: 0 }, { key: 20, address: "b", at: 0 }),
    time' = 0,
    written' = Set(),
    pins' = Set(),
    last' = NOTHING,
    told' = "",
    relayLied' = false,
    personTrusted' = false,
    setUpAgainOrRemoved' = false,
    nameReused' = false,
    steps' = 0,
  }

  // An agent says where it is, with its present keys.
  action states(agent: int, where: str, usedBefore: bool, again: bool): bool = {
    val s = { key: agent * 10 + (if (again) 1 else generation.get(agent)), address: where, at: time + 1 }
    all {
      time < LAST_TIME,
      time' = time + 1,
      address' = address.set(agent, where),
      generation' = if (again) generation.set(agent, 1) else generation,
      latest' = latest.set(agent, s),
      said' = said.union(Set(s)),
      nameReused' = (nameReused or usedBefore),
      setUpAgainOrRemoved' = (setUpAgainOrRemoved or again),
      written' = written, pins' = pins, last' = NOTHING, told' = "", relayLied' = relayLied, personTrusted' = personTrusted,
    }
  }

  // An agent, or its device, is renamed to an address that no agent has now.
  action renamed = {
    nondet agent = AGENTS.oneOf()
    nondet where = ADDRESSES.oneOf()
    all {
      address.get(agent) != "",
      AGENTS.forall(a => address.get(a) != where),
      states(agent, where, said.exists(s => s.address == where), false),
    }
  }

  // An agent's machine is set up again, which gives it new keys (P-12).
  action setUpAgain = {
    val agent = 1
    all { address.get(agent) != "", generation.get(agent) == 0, states(agent, address.get(agent), false, true) }
  }

  // An agent is removed (P-11).
  action removed = {
    nondet agent = AGENTS.oneOf()
    all {
      address.get(agent) != "",
      address' = address.set(agent, ""),
      setUpAgainOrRemoved' = true,
      generation' = generation, latest' = latest, said' = said, time' = time, written' = written, pins' = pins,
      last' = NOTHING, told' = "", relayLied' = relayLied, personTrusted' = personTrusted, nameReused' = nameReused,
    }
  }

  // An agent writes a message, and signs it with its id and its conversation. One message is
  // enough to show what the relay can do with it.
  action writes = {
    nondet agent = AGENTS.oneOf()
    all {
      address.get(agent) != "",
      written.size() == 0,
      written' = Set({ id: 1, thread: 1, key: keyNow(agent) }),
      generation' = generation, address' = address, latest' = latest, said' = said, time' = time, pins' = pins,
      last' = NOTHING, told' = "", relayLied' = relayLied, personTrusted' = personTrusted,
      setUpAgainOrRemoved' = setUpAgainOrRemoved, nameReused' = nameReused,
    }
  }

  action unchangedWorld = all {
    generation' = generation, address' = address, latest' = latest, said' = said, time' = time, written' = written,
    setUpAgainOrRemoved' = setUpAgainOrRemoved, nameReused' = nameReused,
  }

  // The holder sends to an address. The relay answers with any statement it likes, and with any
  // statement it likes as the word of the keys the holder remembers there.
  action send = {
    nondet asked = ADDRESSES.oneOf()
    nondet s = claims.oneOf()
    // Only the word of the keys remembered at the address can matter, so the relay picks among those.
    nondet left = claims.filter(c => c.key == keyAt(pins, asked)).union(Set(NO_STATEMENT)).oneOf()
    nondet newAgent = Set(true, false).oneOf()
    val d = decideSend(pins, asked, s, signs(s), left, signs(left), newAgent)
    val goes = d.outcome == "known" or d.outcome == "first use"
    all {
      pins' = d.pins,
      told' = if (goes) "" else d.outcome,
      last' = if (goes) { what: "sent", key: s.key, asked: asked, keyThere: if (leftIt(asked)) 0 else keyAt(pins, asked), anyKeys: pins.size() > 0, genuine: not(pinOf(pins, s.key).exists(p => s.at < p.statedAt)), compared: pinOf(d.pins, s.key).exists(p => p.comparison == "matched") } else NOTHING,
      relayLied' = (relayLied or not(honest(asked, s)) or not(honestLeft(asked, left))),
      personTrusted' = personTrusted,
      unchangedWorld,
    }
  }

  // A message arrives that says it is from the contact. The relay delivers one that an agent
  // wrote, or one it signed itself, or text with no signature. It names any id and any
  // conversation, and gives any statement as the sender's.
  action receive = {
    nondet m = written.union(Set({ id: 1, thread: 1, key: RELAYS_OWN }, { id: 1, thread: 1, key: 0 })).oneOf()
    nondet saysId = IDS.oneOf()
    nondet saysThread = IDS.oneOf()
    nondet s = claims.oneOf()
    nondet plainAllowed = Set(true, false).oneOf()
    val d = decideOpen(pins, m, saysId, saysThread, s, signs(s), plainAllowed)
    val shows = d.outcome == "known" or d.outcome == "first use"
    all {
      pins' = d.pins,
      told' = if (d.outcome == "held") "held" else "",
      last' =
        if (shows) { what: "shown", key: m.key, asked: s.address, keyThere: 0, anyKeys: pins.size() > 0, genuine: written.contains({ id: saysId, thread: saysThread, key: m.key }), compared: pinOf(d.pins, m.key).exists(p => p.comparison == "matched") }
        else if (d.outcome == "plain") { what: "plain", key: 0, asked: "", keyThere: 0, anyKeys: pins.size() > 0, genuine: false, compared: false }
        else { what: "held", key: m.key, asked: "", keyThere: 0, anyKeys: pinOf(pins, m.key).size() > 0, genuine: written.contains(m) and saysId == m.id and saysThread == m.thread, compared: false },
      relayLied' = (relayLied or not(written.contains(m)) or saysId != m.id or saysThread != m.thread
        or not(AGENTS.exists(a => keyNow(a) == m.key and address.get(a) != "" and s == latest.get(a)))),
      personTrusted' = personTrusted,
      unchangedWorld,
    }
  }

  // P-8: the person accepts the keys that the relay now gives for an address.
  action trust = {
    nondet asked = ADDRESSES.oneOf()
    nondet s = claims.oneOf()
    val d = trusted(pins, asked, s, signs(s))
    all {
      d.outcome == "known" or d.outcome == "first use",
      pins' = d.pins,
      personTrusted' = true,
      told' = "", last' = NOTHING, relayLied' = (relayLied or not(honest(asked, s))),
      unchangedWorld,
    }
  }

  // P-10: the two people compare codes away from the relay. The holder's machine shows the code
  // of keys it remembers at an address, and the contact's machine shows the code of its agent's
  // keys. The relay has no part in this step.
  action compareCodes = {
    nondet where = ADDRESSES.oneOf()
    val mine = keyAt(pins, where)
    val matches = AGENTS.exists(a => address.get(a) != "" and keyNow(a) == mine)
    all {
      mine != 0,
      pins' = pins.map(p => if (p.key == mine) { ...p, comparison: if (matches) "matched" else "mismatched" } else p),
      told' = if (matches) "" else "codes differ",
      last' = NOTHING, relayLied' = relayLied, personTrusted' = personTrusted,
      unchangedWorld,
    }
  }

  action step = all {
    steps < STEPS,
    steps' = steps + 1,
    any { renamed, setUpAgain, removed, writes, send, receive, trust, compareCodes },
  }

  def relayReads: bool = last.what == "sent" and last.key == RELAYS_OWN
  def forged: bool = (last.what == "shown" and not(last.genuine)) or last.what == "plain"

  // ---- what holds whatever the relay does -----------------------------------------------------

  // The holder remembers a set of keys once, and one set of keys at an address.
  val pinsAreOfOneKind = and {
    pins.forall(p => pinOf(pins, p.key).size() == 1),
    pins.forall(p => p.address == "" or pinAt(pins, p.address).size() == 1),
  }

  // P-7: the relay reads a message only when the holder remembered no keys at the address it
  // sent to, or remembered the relay's own there. Keys that the holder remembers at an address
  // lose it only by their own signed word that they left. The relay cannot displace them,
  // whatever it answers, and neither can keys of the relay's that the holder took on first use
  // for another address.
  val relayCannotCutInLater =
    relayReads implies (last.keyThere == 0 or last.keyThere == RELAYS_OWN)

  // P-4: what the holder sends is encrypted for keys whose holder said, under its signature,
  // that it is at the address the message is for. The relay cannot point one address of the
  // contact at the keys of another.
  val sentOnlyToTheAddressAsked = and {
    (last.what == "sent" and last.key != RELAYS_OWN) implies said.exists(s => s.key == last.key and s.address == last.asked),
    // P-9: and not by a statement that the relay kept from before the keys moved on.
    last.what == "sent" implies last.genuine,
  }

  // P-5 and P-6: a message that the contact's agent did not write, with that id and in that
  // conversation, is shown only when it is signed with the relay's own keys, and the holder
  // took those on first use. Text with no signature is shown only by a machine that remembers
  // no keys of the contact.
  val forgeryNeedsTheRelaysKeys = and {
    (last.what == "shown" and not(last.genuine)) implies last.key == RELAYS_OWN,
    last.what == "plain" implies not(last.anyKeys),
  }

  // P-10: with keys whose code the two people compared, the relay reads nothing and forges
  // nothing.
  val comparedCodesShutTheRelayOut = and {
    last.compared implies (not(relayReads) and not(forged)),
    pins.forall(p => (p.comparison == "matched") implies p.key != RELAYS_OWN),
    Set("sent", "shown").contains(last.what) implies not(pinOf(pins, last.key).exists(p => p.comparison == "mismatched")),
  }

  // P-10: a comparison fails only when the holder remembers keys that no agent of the contact
  // has. A relay in the middle is always found by it.
  val comparingFindsARelayInTheMiddle =
    told == "codes differ" implies pins.exists(p => not(AGENTS.exists(a => address.get(a) != "" and keyNow(a) == p.key)))

  // P-8: with an honest relay, the person is stopped only for a reason that is true. While no
  // machine was set up again, no agent removed, and no name given to a second agent, nothing
  // is refused but a first message to an agent the machine does not know, and nothing is held.
  // Renaming an agent or a device stops nobody.
  val refusedOnlyForAReason =
    (not(relayLied) and not(setUpAgainOrRemoved) and not(nameReused)) implies (told == "" or told == "new agent")

  // P-11, P-12: a message that an agent wrote, delivered as it was signed, is never held while
  // the holder remembers the keys it is signed with and has not rejected them. That holds after its sender was renamed,
  // removed, or set up again, and whatever the relay says of the sender now.
  val rememberedKeysStillOpen =
    (last.what == "held" and last.genuine) implies (not(last.anyKeys) or pinOf(pins, last.key).exists(p => p.comparison == "mismatched"))

  val allRules = and {
    pinsAreOfOneKind,
    relayCannotCutInLater,
    sentOnlyToTheAddressAsked,
    forgeryNeedsTheRelaysKeys,
    comparedCodesShutTheRelayOut,
    comparingFindsARelayInTheMiddle,
    refusedOnlyForAReason,
    rememberedKeysStillOpen,
  }

  // ---- what does not hold ---------------------------------------------------------------------

  // This is false, and the model finds the history that shows it: the relay gives out its own
  // keys the first time the holder asks for an address, the holder remembers them, and from
  // then on the relay reads what the holder sends there and can write messages that the holder
  // takes as the contact's. Nobody is told. Only comparing codes (P-10) ends it. See "What this
  // does not protect" in privacy.md.
  val relayNeverReadsOrForges = not(relayReads) and not(forged)
}
