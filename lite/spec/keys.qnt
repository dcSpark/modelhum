// -*- mode: Bluespec; -*-
// Which key a machine encrypts for, when the relay tells it the keys. The rules are in
// privacy.md, and each invariant below names the rule it checks.
//
// One machine writes to one agent of a contact. The relay says what that agent's key is, and
// may say the real key or one of its own. The agent's machine may be set up again, which
// gives the agent a new real key.
//
//   quint verify lite/spec/keys.qnt --invariant=allRules --backend=tlc

module keys {
  // Keys are numbers. The agent's real keys are 1, 2, 3 as its machine is set up again, and
  // the relay's own key is 99. 0 means that the machine remembers no key.
  pure val RELAYS_OWN = 99
  pure val LAST_REAL = 3
  pure val MESSAGES = 4

  // A message: the key it was encrypted for, and the key the relay gave at that time.
  type Message = { key: int, given: int }

  var real: int
  // What the relay says the agent's key is.
  var given: int
  // The key the machine remembers for the agent.
  var remembered: int
  var sent: List[Message]
  // Whether the last try to send was refused.
  var refused: bool
  // What has happened so far: the relay gave a key that is not the agent's, and the person
  // accepted a change of keys.
  var relayLied: bool
  var personTrusted: bool

  action init = all {
    real' = 1,
    given' = 1,
    remembered' = 0,
    sent' = [],
    refused' = false,
    relayLied' = false,
    personTrusted' = false,
  }

  // The agent's machine is set up again, and the relay hears of the new key.
  action setUpAgain = all {
    real < LAST_REAL,
    real' = real + 1,
    given' = real + 1,
    remembered' = remembered,
    sent' = sent,
    refused' = false,
    relayLied' = relayLied,
    personTrusted' = personTrusted,
  }

  // The relay gives out the real key, or one of its own.
  action relayGives(key: int): bool = all {
    given' = key,
    real' = real,
    remembered' = remembered,
    sent' = sent,
    refused' = false,
    relayLied' = (relayLied or key != real),
    personTrusted' = personTrusted,
  }

  // P-7 and P-8: the machine remembers the first key it is given, sends for the key it
  // remembers, and sends nothing when it is given another.
  action send = all {
    sent.length() < MESSAGES,
    real' = real,
    given' = given,
    relayLied' = relayLied,
    personTrusted' = personTrusted,
    if (remembered == 0 or given == remembered) all {
      remembered' = given,
      sent' = sent.append({ key: given, given: given }),
      refused' = false,
    } else all {
      remembered' = remembered,
      sent' = sent,
      refused' = true,
    },
  }

  // P-8: the person accepts the keys that the relay now gives.
  action trust = all {
    remembered != 0,
    given != remembered,
    remembered' = given,
    personTrusted' = true,
    real' = real,
    given' = given,
    sent' = sent,
    refused' = false,
    relayLied' = relayLied,
  }

  action step = any {
    setUpAgain,
    relayGives(real),
    relayGives(RELAYS_OWN),
    send,
    trust,
  }

  // P-7: when the first message went to a key of the agent's, no later message goes to the
  // relay's own key unless the person accepted a change of keys. A relay cannot get messages
  // by changing a key that a machine already remembers.
  val relayCannotSwapARememberedKey =
    (sent.length() > 0 and sent[0].key != RELAYS_OWN and not(personTrusted)) implies
      sent.indices().forall(n => sent[n].key != RELAYS_OWN)

  // P-8: a message is encrypted for the key the relay gives at that time, and never for one
  // that the machine remembers and the relay no longer gives, such as the key of a machine
  // that has been set up again.
  val neverSendsForAKeyThatChanged = sent.indices().forall(n => sent[n].key == sent[n].given)

  // P-8: a send is refused only when the relay gives another key than the one remembered.
  // With an honest relay and an agent whose machine is never set up again, none is refused.
  val refusedOnlyForAChangedKey = and {
    refused implies (remembered != 0 and given != remembered),
    (not(relayLied) and real == 1) implies not(refused),
  }

  val allRules = and {
    relayCannotSwapARememberedKey,
    neverSendsForAKeyThatChanged,
    refusedOnlyForAChangedKey,
  }
}
