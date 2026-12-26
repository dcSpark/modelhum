// -*- mode: Bluespec; -*-

module keys {
  pure val RELAYS_OWN = 99
  pure val AGENTS = Set(1, 2)
  pure val ADDRESSES = Set("a", "b", "c")
  pure val LAST_TIME = 2
  pure val IDS = Set(1, 2)
  pure val STEPS = 6
  
  type Statement = { key: int, address: str, at: int }
  type Pin = { key: int, address: str, comparison: str, statedAt: int }
  type Signed = { id: int, thread: int, key: int }

  pure val NO_STATEMENT: Statement = { key: 0, address: "", at: 0 }

  pure def pinOf(pins: Set[Pin], key: int): Set[Pin] = pins.filter(p => p.key == key)
  pure def pinAt(pins: Set[Pin], address: str): Set[Pin] = pins.filter(p => p.address == address)
  pure def keyAt(pins: Set[Pin], address: str): int = pinAt(pins, address).fold(0, (none, p) => p.key)

  pure def moved(pins: Set[Pin], s: Statement): Set[Pin] =
    pins.map(p => if (p.key == s.key) { ...p, address: s.address, statedAt: s.at } else p)

  pure def current(pins: Set[Pin], s: Statement, signed: bool): bool =
    signed and pinOf(pins, s.key).forall(p => s.at >= p.statedAt)

  pure def vacated(pins: Set[Pin], address: str, coming: int, left: Statement, leftSigned: bool): Set[Pin] =
    if (left.key != 0 and left.key == keyAt(pins, address) and left.key != coming and left.address != address
        and current(pins, left, leftSigned) and pinAt(pins, left.address).forall(p => p.key == coming))
      moved(pins, left)
    else pins

  pure def freed(pins: Set[Pin], address: str, coming: int): Set[Pin] =
    pins.map(p => if (p.address == address and p.key != coming) { ...p, address: "" } else p)

  pure def placed(pins: Set[Pin], asked: str, s: Statement, signed: bool, left: Statement, leftSigned: bool, trusts: bool): { outcome: str, pins: Set[Pin] } =
    if (s.address != asked) { outcome: "wrong address", pins: pins }
    else if (not(current(pins, s, signed))) { outcome: "bad statement", pins: pins }
    else if (pinOf(pins, s.key).exists(p => p.comparison == "mismatched")) { outcome: "mismatched", pins: pins }
    else {
      val vacant = vacated(pins, asked, s.key, left, leftSigned)
      val free = if (trusts) freed(vacant, asked, s.key) else vacant
      val there = keyAt(free, asked)
      if (there != 0 and there != s.key) { outcome: "changed", pins: pins }
      else if (pinOf(free, s.key).size() > 0) { outcome: "known", pins: moved(free, s) }
      else { outcome: "first use", pins: free.union(Set({ key: s.key, address: asked, comparison: "unchecked", statedAt: s.at })) }
    }

  pure def decideSend(pins: Set[Pin], asked: str, s: Statement, signed: bool, left: Statement, leftSigned: bool, newAgent: bool, trusts: bool): { outcome: str, pins: Set[Pin] } = {
    val p = placed(pins, asked, s, signed, left, leftSigned, trusts)
    if (p.outcome == "first use" and not(newAgent or trusts)) { outcome: "new agent", pins: pins } else p
  }

  pure def trusted(pins: Set[Pin], asked: str, s: Statement, signed: bool): { outcome: str, pins: Set[Pin] } =
    placed(freed(pins, asked, s.key), asked, s, signed, NO_STATEMENT, false, false)

  pure def decideOpen(pins: Set[Pin], m: Signed, saysId: int, saysThread: int, s: Statement, signed: bool, plainAllowed: bool, trusts: bool): { outcome: str, pins: Set[Pin] } =
    if (m.key == 0) { outcome: if (plainAllowed and pins.size() == 0) "plain" else "held", pins: pins }
    else if (saysId != m.id or saysThread != m.thread) { outcome: "held", pins: pins }
    else if (pinOf(pins, m.key).exists(p => p.comparison == "mismatched")) { outcome: "held", pins: pins }
    else if (pinOf(pins, m.key).size() > 0) { outcome: "known", pins: pins }
    else if (s.key != m.key) { outcome: "held", pins: pins }
    else {
      val p = placed(pins, s.address, s, signed, NO_STATEMENT, false, trusts)
      if (p.outcome == "first use") p else { outcome: "held", pins: pins }
    }

  type Event = {
    what: str,
    key: int,
    asked: str,
    keyThere: int,
    anyKeys: bool,
    genuine: bool,
    compared: bool,
  }
  pure val NOTHING: Event = { what: "", key: 0, asked: "", keyThere: 0, anyKeys: false, genuine: false, compared: false }

  var generation: int -> int
  var address: int -> str
  var latest: int -> Statement
  var said: Set[Statement]
  var time: int
  var written: Set[Signed]
  var pins: Set[Pin]
  var last: Event
  var told: str
  var relayLied: bool
  var personTrusted: bool
  var trustsContact: bool
  var setUpAgainOrRemoved: bool
  var nameReused: bool
  var steps: int

  def keyNow(agent: int): int = agent * 10 + generation.get(agent)
  def signs(s: Statement): bool = s.key == RELAYS_OWN or said.contains(s)
  def honest(asked: str, s: Statement): bool = AGENTS.exists(a => address.get(a) == asked and s == latest.get(a))
  def claims: Set[Statement] = said
    .union(tuples(ADDRESSES, Set(0, LAST_TIME)).map(t => { key: RELAYS_OWN, address: t._1, at: t._2 }))
    .union(ADDRESSES.map(a => { key: 20, address: a, at: LAST_TIME + 1 }))
    .union(Set(NO_STATEMENT))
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
    trustsContact' = false,
    setUpAgainOrRemoved' = false,
    nameReused' = false,
    steps' = 0,
  }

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
      written' = written, pins' = pins, last' = NOTHING, told' = "", relayLied' = relayLied, personTrusted' = personTrusted, trustsContact' = trustsContact,
    }
  }

  action renamed = {
    nondet agent = AGENTS.oneOf()
    nondet where = ADDRESSES.oneOf()
    all {
      address.get(agent) != "",
      AGENTS.forall(a => address.get(a) != where),
      states(agent, where, said.exists(s => s.address == where), false),
    }
  }

  action setUpAgain = {
    val agent = 1
    all { address.get(agent) != "", generation.get(agent) == 0, states(agent, address.get(agent), false, true) }
  }

  action removed = {
    nondet agent = AGENTS.oneOf()
    all {
      address.get(agent) != "",
      address' = address.set(agent, ""),
      setUpAgainOrRemoved' = true,
      generation' = generation, latest' = latest, said' = said, time' = time, written' = written, pins' = pins,
      last' = NOTHING, told' = "", relayLied' = relayLied, personTrusted' = personTrusted, trustsContact' = trustsContact, nameReused' = nameReused,
    }
  }

  action writes = {
    nondet agent = AGENTS.oneOf()
    all {
      address.get(agent) != "",
      written.size() == 0,
      written' = Set({ id: 1, thread: 1, key: keyNow(agent) }),
      generation' = generation, address' = address, latest' = latest, said' = said, time' = time, pins' = pins,
      last' = NOTHING, told' = "", relayLied' = relayLied, personTrusted' = personTrusted, trustsContact' = trustsContact,
      setUpAgainOrRemoved' = setUpAgainOrRemoved, nameReused' = nameReused,
    }
  }

  action unchangedWorld = all {
    generation' = generation, address' = address, latest' = latest, said' = said, time' = time, written' = written,
    setUpAgainOrRemoved' = setUpAgainOrRemoved, nameReused' = nameReused,
  }

  action trustsTheContact = all {
    not(trustsContact),
    trustsContact' = true,
    pins' = pins, last' = NOTHING, told' = "", relayLied' = relayLied, personTrusted' = personTrusted,
    unchangedWorld,
  }

  action send = {
    nondet asked = ADDRESSES.oneOf()
    nondet s = claims.oneOf()
    nondet left = claims.filter(c => c.key == keyAt(pins, asked)).union(Set(NO_STATEMENT)).oneOf()
    nondet newAgent = Set(true, false).oneOf()
    val d = decideSend(pins, asked, s, signs(s), left, signs(left), newAgent, trustsContact)
    val goes = d.outcome == "known" or d.outcome == "first use"
    all {
      pins' = d.pins,
      told' = if (goes) "" else d.outcome,
      last' = if (goes) { what: "sent", key: s.key, asked: asked, keyThere: if (leftIt(asked)) 0 else keyAt(pins, asked), anyKeys: pins.size() > 0, genuine: not(pinOf(pins, s.key).exists(p => s.at < p.statedAt)), compared: pinOf(d.pins, s.key).exists(p => p.comparison == "matched") } else NOTHING,
      relayLied' = (relayLied or not(honest(asked, s)) or not(honestLeft(asked, left))),
      personTrusted' = personTrusted, trustsContact' = trustsContact,
      unchangedWorld,
    }
  }

  action receive = {
    nondet m = written.union(Set({ id: 1, thread: 1, key: RELAYS_OWN }, { id: 1, thread: 1, key: 0 })).oneOf()
    nondet saysId = IDS.oneOf()
    nondet saysThread = IDS.oneOf()
    nondet s = claims.oneOf()
    nondet plainAllowed = Set(true, false).oneOf()
    val d = decideOpen(pins, m, saysId, saysThread, s, signs(s), plainAllowed, trustsContact)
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
      personTrusted' = personTrusted, trustsContact' = trustsContact,
      unchangedWorld,
    }
  }

  action trust = {
    nondet asked = ADDRESSES.oneOf()
    nondet s = claims.oneOf()
    val d = trusted(pins, asked, s, signs(s))
    all {
      d.outcome == "known" or d.outcome == "first use",
      pins' = d.pins,
      personTrusted' = true, trustsContact' = trustsContact,
      told' = "", last' = NOTHING, relayLied' = (relayLied or not(honest(asked, s))),
      unchangedWorld,
    }
  }

  action compareCodes = {
    nondet where = ADDRESSES.oneOf()
    val mine = keyAt(pins, where)
    val matches = AGENTS.exists(a => address.get(a) != "" and keyNow(a) == mine)
    all {
      mine != 0,
      pins' = pins.map(p => if (p.key == mine) { ...p, comparison: if (matches) "matched" else "mismatched" } else p),
      told' = if (matches) "" else "codes differ",
      last' = NOTHING, relayLied' = relayLied, personTrusted' = personTrusted, trustsContact' = trustsContact,
      unchangedWorld,
    }
  }

  action step = all {
    steps < STEPS,
    steps' = steps + 1,
    any { renamed, setUpAgain, removed, writes, send, receive, trust, compareCodes, trustsTheContact },
  }

  def relayReads: bool = last.what == "sent" and last.key == RELAYS_OWN
  def forged: bool = (last.what == "shown" and not(last.genuine)) or last.what == "plain"

  val pinsAreOfOneKind = and {
    pins.forall(p => pinOf(pins, p.key).size() == 1),
    pins.forall(p => p.address == "" or pinAt(pins, p.address).size() == 1),
  }

  val relayCannotCutInLater =
    relayReads implies (trustsContact or last.keyThere == 0 or last.keyThere == RELAYS_OWN)

  val sentOnlyToTheAddressAsked = and {
    (last.what == "sent" and last.key != RELAYS_OWN) implies said.exists(s => s.key == last.key and s.address == last.asked),
    last.what == "sent" implies last.genuine,
  }

  val forgeryNeedsTheRelaysKeys = and {
    (last.what == "shown" and not(last.genuine)) implies last.key == RELAYS_OWN,
    last.what == "plain" implies not(last.anyKeys),
  }

  val comparedCodesShutTheRelayOut = and {
    last.compared implies (not(relayReads) and not(forged)),
    pins.forall(p => (p.comparison == "matched") implies p.key != RELAYS_OWN),
    Set("sent", "shown").contains(last.what) implies not(pinOf(pins, last.key).exists(p => p.comparison == "mismatched")),
  }

  val comparingFindsARelayInTheMiddle =
    told == "codes differ" implies pins.exists(p => not(AGENTS.exists(a => address.get(a) != "" and keyNow(a) == p.key)))

  val refusedOnlyForAReason =
    (not(relayLied) and not(setUpAgainOrRemoved) and not(nameReused)) implies (told == "" or told == "new agent")

  val aTrustedContactNeedsNoQuestion =
    trustsContact implies not(Set("changed", "new agent").contains(told))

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
    aTrustedContactNeedsNoQuestion,
  }

  val relayNeverReadsOrForges = not(relayReads) and not(forged)
}
