// -*- mode: Bluespec; -*-
// What a relay that sits between two agents can and cannot do. The rules are in privacy.md,
// and each property below names the rule it checks.
//
// One machine, the holder, talks with one agent of a contact, the subject. The holder learns
// the subject's keys from the relay, so the relay may give out the subject's real keys or keys
// of its own. The holder encrypts what it sends for the keys it remembers, and accepts what it
// receives only when it is signed with them. The subject's machine may be set up again, which
// gives the subject new real keys. The two people may compare the short code of the keys, away
// from the relay.
//
//   quint verify lite/spec/keys.qnt --invariant=allRules --backend=tlc
//
// checks every rule in every history. The relay is not held to any rule: it may lie about keys
// at any time and make up messages. What a relay that lies from the first message can do is
// shown, not hidden, by a property that is expected to fail:
//
//   quint run lite/spec/keys.qnt --invariant=relayNeverReadsOrForges

module keys {
  // A set of keys is a number. The subject's real keys are 1, 2, 3 as its machine is set up
  // again, and the relay's own keys are 99. 0 means that the holder remembers no keys.
  pure val RELAYS_OWN = 99
  pure val LAST_REAL = 3
  pure val EVENTS = 4

  // Something the holder sent or accepted.
  type Event = {
    // "sent": the holder encrypted a message for `used`.
    // "accepted": the holder took a message as the subject's, signed with `used`.
    what: str,
    used: int,
    // The subject's real keys at that time, the keys the relay gave out, and the keys the
    // holder remembered once the message was sent or accepted.
    real: int,
    given: int,
    pinned: int,
    // Whether the subject wrote the message. The relay writes the others.
    genuine: bool,
    // Whether the two people had compared codes, and they matched, with no change since.
    compared: bool,
  }

  var real: int
  // What the relay says the subject's keys are.
  var given: int
  // The keys the holder remembers for the subject.
  var remembered: int
  // Whether the two people compared codes for the remembered keys and they matched.
  var compared: bool
  var log: List[Event]
  // What the last step told the person: "" for nothing, "refused" when a send was refused or a
  // message held because the keys differ, "codes differ" when a comparison failed.
  var told: str
  // What has happened so far: the relay gave out keys that are not the subject's, and the
  // person accepted a change of keys.
  var relayLied: bool
  var personTrusted: bool

  action init = all {
    real' = 1,
    given' = 1,
    remembered' = 0,
    compared' = false,
    log' = [],
    told' = "",
    relayLied' = false,
    personTrusted' = false,
  }

  // The subject's machine is set up again. The relay hears of the new keys.
  action setUpAgain = all {
    real < LAST_REAL,
    real' = real + 1,
    given' = real + 1,
    remembered' = remembered,
    compared' = compared,
    log' = log,
    told' = "",
    relayLied' = relayLied,
    personTrusted' = personTrusted,
  }

  // The relay gives out the real keys, or its own.
  action relayGives(which: int): bool = all {
    given' = which,
    real' = real,
    remembered' = remembered,
    compared' = compared,
    log' = log,
    told' = "",
    relayLied' = (relayLied or which != real),
    personTrusted' = personTrusted,
  }

  // P-7 and P-8, as the client decides them for both sending and reading: with no keys
  // remembered, the keys at hand are remembered and used. With the same keys, go on. With
  // other keys, stop and tell the person.
  pure def mayUse(have: int, atHand: int): str =
    if (have == 0) "first use" else if (have == atHand) "same" else "changed"

  // The holder sends a message, encrypted for the keys the relay gives.
  action send = all {
    log.length() < EVENTS,
    real' = real,
    given' = given,
    relayLied' = relayLied,
    personTrusted' = personTrusted,
    if (mayUse(remembered, given) != "changed") all {
      remembered' = given,
      compared' = compared,
      log' = log.append({ what: "sent", used: given, real: real, given: given, pinned: given, genuine: true, compared: compared }),
      told' = "",
    } else all {
      remembered' = remembered,
      compared' = compared,
      log' = log,
      told' = "refused",
    },
  }

  // A message arrives for the holder that says it is from the subject. The subject wrote it and
  // signed it with its real keys, or the relay wrote it and signed it with the relay's own. The
  // relay cannot sign with the subject's keys, because their private halves never leave the
  // subject's machine (P-1).
  action receive(genuine: bool): bool = {
    val signedWith = if (genuine) real else RELAYS_OWN
    all {
      log.length() < EVENTS,
      real' = real,
      given' = given,
      relayLied' = relayLied,
      personTrusted' = personTrusted,
      // The reader compares the relay's keys for the sender with the remembered ones (P-8),
      // and then checks the signature against them (P-6).
      if (mayUse(remembered, given) != "changed" and signedWith == given) all {
        remembered' = given,
        compared' = compared,
        log' = log.append({ what: "accepted", used: signedWith, real: real, given: given, pinned: given, genuine: genuine, compared: compared }),
        told' = "",
      } else all {
        remembered' = remembered,
        compared' = compared,
        log' = log,
        told' = if (mayUse(remembered, given) == "changed") "refused" else "",
      },
    }
  }

  // P-8: the person accepts the keys that the relay now gives. A comparison made for the keys
  // from before says nothing about these.
  action trust = all {
    remembered != 0,
    given != remembered,
    remembered' = given,
    compared' = false,
    personTrusted' = true,
    real' = real,
    given' = given,
    log' = log,
    told' = "",
    relayLied' = relayLied,
  }

  // P-10: the two people compare codes away from the relay. The holder's machine shows the code
  // of the keys it remembers, and the subject's machine shows the code of its real keys. The
  // relay has no part in this step.
  action compareCodes = all {
    remembered != 0,
    compared' = (remembered == real),
    told' = if (remembered == real) "" else "codes differ",
    remembered' = remembered,
    real' = real,
    given' = given,
    log' = log,
    relayLied' = relayLied,
    personTrusted' = personTrusted,
  }

  action step = any {
    setUpAgain,
    relayGives(real),
    relayGives(RELAYS_OWN),
    send,
    receive(true),
    receive(false),
    trust,
    compareCodes,
  }

  def relayReads(e: Event): bool = e.what == "sent" and e.used == RELAYS_OWN
  def forged(e: Event): bool = e.what == "accepted" and not(e.genuine)
  val firstKeys = if (log.length() > 0) log[0].used else 0

  // ---- what holds whatever the relay does -----------------------------------------------------

  // P-7: when the holder's first keys for the subject were real, the relay reads nothing later
  // and forges nothing later, unless the person accepts a change of keys. A relay cannot start
  // to sit in the middle of two agents that have already talked.
  val relayCannotCutInLater =
    (firstKeys != 0 and firstKeys != RELAYS_OWN and not(personTrusted)) implies
      log.indices().forall(n => not(relayReads(log[n])) and not(forged(log[n])))

  // P-6: the holder accepts a message that the subject did not write only while it remembers
  // the relay's keys as the subject's. With the subject's real keys remembered, a forged or
  // changed message is never accepted.
  val forgeryNeedsTheRelaysKeys = log.indices().forall(n => forged(log[n]) implies log[n].pinned == RELAYS_OWN)

  // P-10: after the two people compared codes and they matched, the relay reads nothing and
  // forges nothing, until the person accepts other keys.
  val comparedCodesShutTheRelayOut = log.indices().forall(n =>
    log[n].compared implies (not(relayReads(log[n])) and not(forged(log[n]))))

  // P-10: a comparison never passes while the holder remembers the relay's keys, and it fails
  // only when the remembered keys are not the subject's. A relay in the middle is always found
  // by it. (A comparison that passed stays true of the keys it was made for when the subject's
  // machine is set up again later. The holder then remembers keys that no longer open anything,
  // and P-8 stops it from sending.)
  val comparingFindsARelayInTheMiddle = and {
    compared implies remembered != RELAYS_OWN,
    told == "codes differ" implies remembered != real,
  }

  // P-8: the holder encrypts only for the keys the relay gives at that time, never for ones it
  // remembers and the relay no longer gives, such as those of a machine that was set up again.
  val neverSendsForKeysThatChanged = log.indices().forall(n => log[n].what == "sent" implies log[n].used == log[n].given)

  // P-8: the person is told that keys changed only when they did. With an honest relay and a
  // subject whose machine is never set up again, nothing is ever refused.
  val refusedOnlyForChangedKeys = and {
    told == "refused" implies (remembered != 0 and given != remembered),
    (not(relayLied) and real == 1) implies told == "",
  }

  val allRules = and {
    relayCannotCutInLater,
    forgeryNeedsTheRelaysKeys,
    comparedCodesShutTheRelayOut,
    comparingFindsARelayInTheMiddle,
    neverSendsForKeysThatChanged,
    refusedOnlyForChangedKeys,
  }

  // ---- what does not hold ---------------------------------------------------------------------

  // This is false, and the model finds the history that shows it: the relay gives out its own
  // keys the first time, the holder remembers them, and from then on the relay reads what the
  // holder sends and can write messages that the holder takes as the subject's. Nobody is told.
  // Only comparing codes (P-10) ends it. See "What this does not protect" in privacy.md.
  val relayNeverReadsOrForges = log.indices().forall(n => not(relayReads(log[n])) and not(forged(log[n])))
}
