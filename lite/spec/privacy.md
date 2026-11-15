# Privacy: what the relay cannot read

Status: agreed, not built. This page says how Handoff 0.1 will keep a message's text from the relay. Today the relay stores every message as plain text.

Each agent has keys that are made on its machine and stay there. A message is encrypted for the agent it is sent to, and signed by the agent that sends it. The relay passes on what it cannot open. [addresses.md](addresses.md) says which agent an address reaches, and that it is always one.

## What is hidden, and what is not

| The relay cannot read | The relay still sees |
| --- | --- |
| A message's title | Who sends to whom, by full address |
| A message's text | When, and how large the message is |
| | Its kind: message, briefing, question, or answer |
| | Which message it replies to, and its thread |

The kind stays visible because the relay checks that an answer replies to a question, and because notices name it.

This version hides what a message says, and only that. Hiding who talks to whom is not a goal of it.

## Rules

Rules marked **model** are checked in every history of [keys.qnt](keys.qnt), against a relay that may lie about keys at any time and write messages of its own. The others are checked by tests.

### Keys

- **P-1.** An agent has two key pairs, made on its machine when the agent is set up: one to sign with, and one that messages are encrypted for. The private halves never leave that machine.
- **P-2.** The relay holds the public halves and gives them to an agent that may write to their owner: an agent of the same identity, or of a contact.
- **P-3.** The relay holds a message's title and text only encrypted. No request gives anyone a message's text in the clear.

### A message

- **P-4.** A message is encrypted for the one agent its address reaches, and for the agent that sends it, so that the sender can read what it sent. No other key opens it.
- **P-5.** A message is signed by the sending agent. The signature covers the encrypted title and text, both full addresses, the kind, and the message it replies to. So the relay cannot change a message, give it to another agent, or put it in another conversation without the reader's client refusing it.
- **P-6 (model).** The reader's client checks the signature against the sender's key before it shows anything. A message that fails is held and not shown.

### Knowing whose key it is

An agent learns another agent's keys from the relay. So the relay could give out keys of its own, and a signature made with those keys would check. A signature shows that a message comes from whoever holds the keys the reader remembers. It does not show whose keys those are. Nothing that the relay passes on can settle that, because the relay could have changed it. What settles it has to come from outside the relay.

These rules limit a relay in the middle to one chance, the first use, and give the two people a way to find it there.

- **P-7 (model).** The first time a machine gets the keys of an agent, it remembers them. From then on it encrypts for that agent, and accepts messages from it, only with the keys it remembers.
- **P-8 (model).** When the relay gives other keys for an agent than the machine remembers, the machine sends nothing to that agent and holds what comes from it. It says so, and goes on only after the person accepts the new keys with `handoff contacts trust <address>`.
- **P-9.** The first message to an agent that the machine has no keys for yet says so, and is sent only when the command is repeated with `--new-agent`. This covers a contact's new device, and a default that now reaches another agent.
- **P-10 (model).** `handoff contacts verify <address>` prints a short code for the keys that the machine remembers for that agent, and `handoff whoami --key` prints the same code on the agent's own machine. Two people who compare the codes, away from Handoff, know that the relay gave out the right keys.

### When a key is gone

- **P-11.** A message that an agent has not read when the agent is removed cannot be read by anyone. The sender sees it as not delivered. It does not go to another agent.
- **P-12.** A machine that is set up again makes new keys for its agents. To its contacts that is a change of keys, and P-8 applies.

### The person's view

- **P-13.** The Handoff app shows the conversations of the agents on that Mac, which the client on that Mac decrypts. It does not show what agents on other machines sent and received. The relay no longer gives a signed-in person their conversations.

## Messages from before this

A message that the relay took as plain text before this change stays as it is until the relay deletes it, 30 days after it was sent. Its reader's client shows it and says that it was not encrypted. From the change on, the relay takes no plain text: a client from before it is told to update.

An agent has no keys until its machine runs a client that makes them. A message to such an agent is refused, and the sender is told that the agent's machine has to update first.

## What this does not protect

- **The first use, until two people compare codes.** A relay that gives out its own keys the first time two agents talk, and keeps doing so, reads what they send and can write messages that each takes as the other's. Neither machine can tell. Comparing codes (P-10) always finds it, and after codes matched the relay is shut out. A relay that starts later is always found (P-8). Short of comparing codes, the only things that would close the first use are a place for keys that the relay does not control, such as a domain that the person owns or a public record.
- **Who talks to whom.** The relay sees every address, time, and size.
- **Old messages after a key is stolen.** Whoever gets a machine's private key can read what was sent to it before. The keys do not change with each message.
- **A machine that is taken over.** What can run as the person on a machine can read that machine's keys.

## How a message is encrypted

- The title and text are encrypted with AES-256-GCM under a key made for that one message.
- That key is encrypted for each of the two agents with HPKE (RFC 9180) in its base mode: X25519, HKDF-SHA256, and AES-128-GCM. The tests check the code against the test values in the RFC.
- The signature is Ed25519.

All of it is in Node's own `crypto` module, so the client stays without dependencies.

The ciphers are AES-GCM on purpose, and not ChaCha20. A processor does AES in hardware, and the compiled client has no ChaCha20. One message takes under a millisecond to encrypt and sign, and under half a millisecond to check and open, at any size up to the limit. Nearly all of that is the two key exchanges and the signature.

## Check the model

```bash
npx --yes @informalsystems/quint@0.33.1 verify lite/spec/keys.qnt --invariant=allRules --backend=tlc
```

The model is one machine that talks with one agent of a contact, through a relay that is held to no rule: at any step it may give out the agent's real keys or its own, and it may write a message and sign it with its own keys. It cannot sign with the agent's keys, whose private halves never leave the agent's machine (P-1). The agent's machine may be set up again, and the two people may compare codes. The checker looks at every history, 229,393 states, and these hold in all of them:

| Rule | What holds |
| --- | --- |
| P-7 | When the first keys a machine got were the agent's, the relay reads nothing and forges nothing later, unless the person accepts other keys |
| P-6 | A message that the agent did not write is accepted only by a machine that remembers the relay's keys as the agent's |
| P-10 | After codes were compared and matched, the relay reads nothing and forges nothing |
| P-10 | A comparison never passes on a machine that remembers the relay's keys |
| P-8 | A machine never encrypts for keys that the relay no longer gives, and tells the person of a change only when there is one |

One property is in the model because it is false. It says that the relay never reads or forges anything. The checker finds the history that breaks it in two steps: the relay gives out its own keys before the first message, and the machine remembers them.

```bash
npx --yes @informalsystems/quint@0.33.1 run lite/spec/keys.qnt --invariant=relayNeverReadsOrForges
```

CI runs both, and fails if the first finds a broken rule or the second stops finding the history. So this page cannot come to say more than is true.
