// -*- mode: Bluespec; -*-

// Rule A-23 of addresses.md: which requests make the watcher start an AI session with no person
// at it. decideStart is the definition of the same name in client/src/start-session.ts, and
// test/start-session-replay.test.ts runs this model's histories against that one.
module startSession {
  pure val FRESH = 5
  pure val MOST_RUNNING = 3
  pure val MOST_STARTS = 10
  pure val IDS = Set(1, 2)
  pure val AGES = Set(0, FRESH, FRESH + 1)
  pure val STEPS = 12

  // The agents that can write to this machine's agent:
  //   line     joined with an invite line of this machine, on another device
  //   signIn   joined by the person's sign-in in a browser, on another device
  //   here     an agent of this machine itself
  //   contact  an agent of another person
  pure val ASKERS = Set("line", "signIn", "here", "contact")

  type Facts = {
    on: bool,
    modesAllowed: bool,
    samePerson: bool,
    otherDevice: bool,
    compared: bool,
    age: int,
    wantsMode: bool,
    answered: bool,
    running: int,
    startsLastHour: int,
  }

  pure def decideStart(f: Facts): str =
    if (not(f.on) or not(f.samePerson) or not(f.otherDevice)) "ignore"
    else if (not(f.compared)) "not compared"
    else if (f.age > FRESH) "old"
    else if (f.wantsMode and not(f.modesAllowed)) "mode"
    else if (f.answered) "answered"
    else if (f.running >= MOST_RUNNING) "too many running"
    else if (f.startsLastHour >= MOST_STARTS) "too many starts"
    else "start"

  // Who approves a computer that asks to join: modelhum agents approve, in client/src/modelhum.ts.
  // An AI session gives a key code, and the approval is for the keys with that code only.
  pure def decideApprove(byThePerson: bool, holdsTheLine: bool, codeIsOfItsKeys: bool): bool =
    holdsTheLine and (byThePerson or codeIsOfItsKeys)

  type Started = { by: str, heldBy: str, compared: bool, on: bool, fresh: bool, modeAllowed: bool }
  type Event = { what: str, asker: str, id: int, facts: Facts, outcome: str, byThePerson: bool, theirs: bool }
  pure val NO_FACTS: Facts = { on: false, modesAllowed: false, samePerson: false, otherDevice: false, compared: false, age: 0, wantsMode: false, answered: false, running: 0, startsLastHour: 0 }
  pure val NOTHING: Event = { what: "", asker: "", id: 0, facts: NO_FACTS, outcome: "", byThePerson: false, theirs: false }

  // "none", "unchecked" (first use), "matched" (compared) or "mismatched", as Pin.comparison in client/src/trust.ts.
  var pin: str -> str
  // Who has the private keys of the asker: "you", "attacker", or "nobody" before it joined.
  var heldBy: str -> str
  // Somebody else than the person saw the invite line before a computer used it.
  var lineLeaked: bool
  var on: bool
  var modesAllowed: bool
  var answered: Set[int]
  var running: int
  var startsLastHour: int
  var started: Set[Started]
  var startsOf: int -> int
  var last: Event
  var steps: int

  action init = all {
    pin' = Map("line" -> "none", "signIn" -> "none", "here" -> "matched", "contact" -> "none"),
    heldBy' = Map("line" -> "nobody", "signIn" -> "nobody", "here" -> "you", "contact" -> "other person"),
    lineLeaked' = false,
    on' = true,
    modesAllowed' = false,
    answered' = Set(),
    running' = 0,
    startsLastHour' = 0,
    started' = Set(),
    startsOf' = IDS.mapBy(i => 0),
    last' = NOTHING,
    steps' = 0,
  }

  action keep = all {
    answered' = answered, running' = running, startsLastHour' = startsLastHour, started' = started, startsOf' = startsOf,
  }

  action lineLeaks = all {
    heldBy.get("line") == "nobody",
    lineLeaked' = true,
    pin' = pin, heldBy' = heldBy, on' = on, modesAllowed' = modesAllowed, keep,
    last' = { ...NOTHING, what: "lineLeaks" },
  }

  // A computer runs the line and asks to join. The person or an AI session answers. The computer
  // is the person's own, or the one that saw the line when it leaked. An AI session has a key
  // code only from a computer that it reached, which is the person's own, or it has none.
  action approve(byThePerson: bool, theirs: bool, aiReadTheCode: bool): bool = all {
    heldBy.get("line") == "nobody",
    theirs implies lineLeaked,
    val approved = decideApprove(byThePerson, true, not(byThePerson) and aiReadTheCode and not(theirs))
    all {
      heldBy' = if (approved) heldBy.set("line", if (theirs) "attacker" else "you") else heldBy,
      pin' = if (approved) pin.set("line", "matched") else pin,
      last' = { ...NOTHING, what: "approve", asker: "line", outcome: if (approved) "approved" else "refused", byThePerson: byThePerson, theirs: theirs },
    },
    lineLeaked' = lineLeaked, on' = on, modesAllowed' = modesAllowed, keep,
  }

  // The person signs in on another computer. This machine gets that computer's keys from the relay.
  action signsIn = all {
    heldBy.get("signIn") == "nobody",
    heldBy' = heldBy.set("signIn", "you"),
    pin' = pin.set("signIn", "unchecked"),
    lineLeaked' = lineLeaked, on' = on, modesAllowed' = modesAllowed, keep,
    last' = { ...NOTHING, what: "signsIn" },
  }

  // The person compares the key code of an asker on both machines, and says what they saw.
  action comparesCodes(asker: str): bool = all {
    Set("unchecked", "matched").contains(pin.get(asker)),
    pin' = pin.set(asker, if (heldBy.get(asker) == "you") "matched" else "mismatched"),
    heldBy' = heldBy, lineLeaked' = lineLeaked, on' = on, modesAllowed' = modesAllowed, keep,
    last' = { ...NOTHING, what: "comparesCodes", asker: asker },
  }

  action turns(toOn: bool): bool = all {
    on' = toOn,
    pin' = pin, heldBy' = heldBy, lineLeaked' = lineLeaked, modesAllowed' = modesAllowed, keep,
    last' = { ...NOTHING, what: "turns" },
  }

  // modelhum remote-sessions modes: an AI session cannot turn it on.
  action allowsModes(toOn: bool, byThePerson: bool): bool = all {
    modesAllowed' = if (toOn and not(byThePerson)) modesAllowed else toOn,
    pin' = pin, heldBy' = heldBy, lineLeaked' = lineLeaked, on' = on, keep,
    last' = { ...NOTHING, what: "allowsModes" },
  }

  // Sessions end, or sessions run that earlier requests started.
  action sessionsRun(n: int): bool = all {
    running' = n,
    pin' = pin, heldBy' = heldBy, lineLeaked' = lineLeaked, on' = on, modesAllowed' = modesAllowed,
    answered' = answered, startsLastHour' = startsLastHour, started' = started, startsOf' = startsOf,
    last' = { ...NOTHING, what: "sessionsRun" },
  }

  // The hour's starts are forgotten, or the machine had a busy hour of starts that ended since.
  action hourCounts(n: int): bool = all {
    startsLastHour' = n,
    pin' = pin, heldBy' = heldBy, lineLeaked' = lineLeaked, on' = on, modesAllowed' = modesAllowed,
    answered' = answered, running' = running, started' = started, startsOf' = startsOf,
    last' = { ...NOTHING, what: "hourCounts" },
  }

  // A signed request arrives, also one that the relay delivers again or late.
  action asks(asker: str, id: int, age: int, wantsMode: bool): bool = {
    val facts = {
      on: on,
      modesAllowed: modesAllowed,
      samePerson: asker != "contact",
      otherDevice: asker != "here",
      compared: pin.get(asker) == "matched",
      age: age,
      wantsMode: wantsMode,
      answered: answered.contains(id),
      running: running,
      startsLastHour: startsLastHour,
    }
    val outcome = decideStart(facts)
    all {
      heldBy.get(asker) != "nobody",
      answered' = if (outcome == "start") answered.union(Set(id)) else answered,
      running' = if (outcome == "start") running + 1 else running,
      startsLastHour' = if (outcome == "start") startsLastHour + 1 else startsLastHour,
      started' = if (outcome == "start") started.union(Set({ by: asker, heldBy: heldBy.get(asker), compared: facts.compared, on: facts.on, fresh: age <= FRESH, modeAllowed: wantsMode implies modesAllowed })) else started,
      startsOf' = if (outcome == "start") startsOf.setBy(id, n => n + 1) else startsOf,
      pin' = pin, heldBy' = heldBy, lineLeaked' = lineLeaked, on' = on, modesAllowed' = modesAllowed,
      last' = { what: "asks", asker: asker, id: id, facts: facts, outcome: outcome, byThePerson: false, theirs: false },
    }
  }

  action step = all {
    steps < STEPS,
    steps' = steps + 1,
    any {
      lineLeaks,
      nondet byThePerson = oneOf(Set(true, false))
      nondet theirs = oneOf(Set(true, false))
      nondet aiReadTheCode = oneOf(Set(true, false))
      approve(byThePerson, theirs, aiReadTheCode),
      signsIn,
      nondet asker = oneOf(ASKERS)
      comparesCodes(asker),
      nondet toOn = oneOf(Set(true, false))
      turns(toOn),
      nondet toOn = oneOf(Set(true, false))
      nondet byThePerson = oneOf(Set(true, false))
      allowsModes(toOn, byThePerson),
      nondet n = oneOf(Set(0, MOST_RUNNING - 1, MOST_RUNNING))
      sessionsRun(n),
      nondet n = oneOf(Set(0, MOST_STARTS - 1, MOST_STARTS))
      hourCounts(n),
      nondet asker = oneOf(ASKERS)
      nondet id = oneOf(IDS)
      nondet age = oneOf(AGES)
      nondet wantsMode = oneOf(Set(true, false))
      asks(asker, id, age, wantsMode),
    },
  }

  val onlyComparedKeysStart = started.forall(s => s.compared)
  val nothingStartsWhileOff = started.forall(s => s.on)
  val onlyThePersonsOtherDevicesStart = started.forall(s => Set("line", "signIn").contains(s.by))
  val onlyAFreshRequestStarts = started.forall(s => s.fresh)
  val aRequestStartsOnce = IDS.forall(i => startsOf.get(i) <= 1)
  val aModeOnlyWhereThePersonAllowedIt = started.forall(s => s.modeAllowed)
  val withinTheLimits = running <= MOST_RUNNING and startsLastHour <= MOST_STARTS
  // A key is compared only by an act of the person, and the sign-in in a browser is not one.
  val signInAloneGivesNoTrust = started.forall(s => s.by == "signIn" implies s.heldBy == "you")
  // An AI session approves only a computer that it reached. Somebody else's computer gets in only by the person's own approval.
  val anAiApprovesOnlyAComputerItReached = (last.what == "approve" and last.outcome == "approved" and last.theirs) implies last.byThePerson
  // What the secrecy of the line holds up: while nobody else saw it, each session is the person's.
  val onlyYouStartWhileTheLineIsSecret = not(lineLeaked) implies started.forall(s => s.heldBy == "you")

  val allRules = and {
    onlyComparedKeysStart,
    nothingStartsWhileOff,
    onlyThePersonsOtherDevicesStart,
    onlyAFreshRequestStarts,
    aRequestStartsOnce,
    aModeOnlyWhereThePersonAllowedIt,
    withinTheLimits,
    signInAloneGivesNoTrust,
    anAiApprovesOnlyAComputerItReached,
    onlyYouStartWhileTheLineIsSecret,
  }

  // Not a rule: a line that somebody else saw, and that the person approves, starts sessions for them.
  val onlyYouEverStart = started.forall(s => s.heldBy == "you")
}
