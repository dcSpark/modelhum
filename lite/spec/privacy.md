# Privacy: what the relay cannot read

This page says how Handoff 0.1 keeps a message's text from the relay, and what a relay that lies can and cannot do.

Each agent has keys that are made on its machine and stay there. A message is encrypted for the agent it is sent to, and signed by the agent that sends it. The relay passes on what it cannot open. [addresses.md](addresses.md) says which agent an address reaches, and that it is always one.

## What is hidden, and what is not

| The relay cannot read | The relay still sees |
| --- | --- |
| A message's title | Who sends to whom, by full address |
| A message's text | When, and how large the message is |
| | Its kind: message, briefing, question, or answer |
| | Which message it replies to, and its thread |
| | When the agent it is for listed it, and when that agent read it |

The kind stays visible because notices name it.

The relay holds a message only until the agent it is for has read it (P-17). After that, the message is on the two machines that keep it, and nowhere else.

This version hides what a message says, and only that. Hiding who talks to whom is not a goal of it.

## Rules

Rules marked **model** are checked in [keys.qnt](keys.qnt), against a relay that is held to no rule. The client decides them in one place, `client/src/trust.ts`, and a test runs the model's histories against that code. The others are checked by tests.

### Keys

- **P-1.** An agent has two key pairs, made on its machine when the agent is set up: one to sign with, and one that messages are encrypted for. The private halves never leave that machine.
- **P-2.** The relay holds the public halves and gives them to an agent that may write to their owner: an agent of the same identity, or of a contact.
- **P-3.** The relay holds a message's title and text only encrypted. No request gives anyone a message's text in the clear.

### A message

- **P-4 (model).** A message is encrypted for the one agent its address reaches, and for the agent that sends it, so that the sender can read what it sent. No other key opens it. The keys it is encrypted for are keys whose holder signed that it is at that address (P-14).
- **P-5 (model).** A message is signed by the sending agent. The signature covers the encrypted title and text, and an envelope that the sender makes: the message's id, its conversation, both full addresses, the key it was encrypted for, the kind, the message it replies to, and the time it was sent. Everything a reader is shown of a message comes from that envelope. When the relay says something else of a message than its envelope does, the message is held. So the relay cannot change a message, give it another sender, move it to another conversation, or deliver it again as a new one.
- **P-6 (model).** The reader's client checks the signature before it shows anything, first against the keys it remembers for the sender's identity. A message that one of them signed is shown, whatever the relay says of the sender now. Only when none of them signed it do the keys that the relay gives for the sender count, by P-7 and P-8. A message that fails is held and not shown.

### Knowing whose key it is

An agent learns another agent's keys from the relay. So the relay could give out keys of its own, and a signature made with those keys would check. A signature shows that a message comes from whoever holds the keys the reader remembers. It does not show whose keys those are. Nothing that the relay passes on can settle that, because the relay could have changed it. What settles it has to come from outside the relay.

These rules limit a relay in the middle to one chance, the first use, and give the two people a way to find it there.

- **P-7 (model).** The first time a machine gets the keys of an agent, it remembers them, with the address they are at. From then on those keys keep that address on this machine until their holder signs that it left it (P-14), or the person accepts other keys there (P-8). Nothing the relay answers moves them, and neither do keys that the machine took on first use for another address.
- **P-8 (model).** When the relay gives keys for an address where the machine remembers others, which did not sign that they left, the machine sends nothing there and holds what those new keys signed. It says so, and goes on only after the person accepts the new keys with `handoff contacts trust <address>`. That happens when an agent's machine was set up again, when its name was given to another agent while this machine could not learn that it left, and when a relay wants to read. With an honest relay, renaming an agent or a device stops nobody.
- **P-9.** The first message to an agent that the machine has no keys for yet says so, and is sent only when the command is repeated with `--new-agent`. This covers a contact's new device, and a default that now reaches another agent.
- **P-10 (model).** `handoff contacts verify <address>` prints a short code for the keys that the machine remembers for that agent, and `handoff whoami --key` prints the same code on the agent's own machine. Two people who compare the codes, away from Handoff, know that the relay gave out the right keys. The person records the result with `--same` or `--differ`.
- **P-14 (model).** An agent signs a statement that its keys are at its full address, with the time, and signs a new one when its address changes. The relay passes the statement on with the keys and cannot make one. A machine believes a statement only when the keys it is about signed it, and when it is not older than one it has seen from those keys. An answer about another address than the one asked for is refused. So a machine can tell an agent that was renamed, which it follows without a word, from keys that were swapped under an address, which it refuses.

### When a key is gone

- **P-11 (model).** A message that an agent has not read when the agent is removed cannot be read by anyone. The sender sees it as not delivered. It does not go to another agent. What a removed agent sent stays readable by every machine that remembers its keys.
- **P-12 (model).** A machine that is set up again makes new keys for its agents. To its contacts that is a change of keys, and P-8 applies. What it sent with its old keys stays readable by the machines that remember them.

### Where a message is kept

- **P-16.** A machine keeps what its agents sent and what they read, in `messages` in its state folder, one file for each message. A message is kept as it came: encrypted, signed, and with the envelope that the signature covers. Nothing of it is in the clear. Each time a kept message is shown it is opened with the agent's keys, by the same rules as a message that arrives (P-5, P-6), so a file that something else wrote there shows nothing that its sender did not sign. A message that is held is not kept. Nothing else holds the history of a conversation: not the relay, and not the person's other machines. So a machine shows what it keeps when the relay cannot be reached, and says that what waits on the relay is left out. A machine whose state folder is lost, or whose agent is set up again with new keys, can no longer show what it kept. When an agent is removed from a machine, the machine goes on remembering the public halves of its keys, so what that agent sent to the machine's other agents still opens there (P-11).
- **P-17.** The relay holds a message until the agent it is for has read it, and then lets go of all of it: what was encrypted, and what the relay knew of it. The reader's machine keeps the message first and tells the relay then, and the sender's machine has kept it since it sent it. From then on no request gives anyone the message, and `handoff read` shows it from what the machine keeps, without asking the relay. For a day the relay keeps that the sender sent a message at that time, and nothing of whom it was for, so that reading a message does not give its sender a place back under the daily limit. A message that nobody reads is deleted 30 days after it was sent, as before. The relay tells a machine that keeps its messages from one that does not by the version it asks in: a message stays for its 30 days when the machine of its sender or of its reader runs a client from before this, which keeps nothing. Such a machine keeps what the relay still holds for it the first time its conversations or its sent messages are looked at after it is brought up to date.
- **P-18.** The relay tells the sender's machine what became of a message, in a receipt: that the agent it is for listed it, that this agent read it, or that the agent was removed before it read it (P-11). The machine keeps that with the message. Its watcher collects receipts as they come, and so does `handoff sent`. The relay lets go of a receipt once the machine has it, and after 30 days when no machine collects it. A receipt is the relay's word, as the state of a message was before.

### The person's view

- **P-13.** A person sees the conversations of the agents on a machine there: in the Handoff app on a Mac, or with `handoff conversations` in a terminal. The client on that machine opens them from what the machine keeps (P-16) and from what still waits on the relay for its agents. Neither shows what agents on other machines sent and received. The relay no longer gives a signed-in person their conversations. `handoff conversations` refuses to run inside an agent program, whatever it is told about the program it runs in. Without `--json`, which is the app's form, it also refuses when its input is not a terminal, and it takes out every character that changes what a terminal shows.

## Messages from before this

A message that the relay took as plain text before this change stays as it is until the relay deletes it, 30 days after it was sent. From the change on, the relay takes no plain text: a client from before it is told to update, on every request, before anything is read or changed.

- **P-15 (model).** Text with no signature could have been written by the relay. A machine shows it only when both of these hold: the machine was set up before this change and was brought up to date less than 30 days ago, and it remembers no keys of the sender's identity. It says that the text is not signed. In every other case the text is held.

An agent has no keys until its machine runs a client that makes them. A message to such an agent is refused, and the sender is told that the agent's machine has to update first.

## What this does not protect

- **The first use, until two people compare codes.** A relay that gives out its own keys the first time two agents talk, and keeps doing so, reads what they send and can write messages that each takes as the other's. Neither machine can tell. Comparing codes (P-10) always finds it, and after codes matched the relay is shut out. A relay that starts later is always found (P-8). Short of comparing codes, the only things that would close the first use are a place for keys that the relay does not control, such as a domain that the person owns or a public record.
- **Who talks to whom.** The relay sees every address, time, and size.
- **Old messages after a key is stolen.** Whoever gets a machine's private key can read what was sent to it before. The keys do not change with each message.
- **A machine that is taken over.** What can run as the person on a machine can read that machine's keys, and with them what the machine keeps of its agents' messages.
- **A relay that keeps a copy.** The rules say when an honest relay lets go of a message (P-17). One that keeps it anyway holds what it could not read before.
- **Receipts.** A relay that lies can say that a message was read that was not, or never say that it was (P-18). It cannot show a machine a message again as new: one that the machine keeps is shown from what it keeps, and says when it was read.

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

The model is one machine that talks with the two agents of a contact, through a relay that is held to no rule. At any step the relay may:

- answer a question about one address with any keys, any address, and any statement, signed or not
- show an agent's old statement again
- write a message and sign it with its own keys
- deliver a real message under another id or in another conversation
- deliver text with no signature

It cannot sign with an agent's keys, whose private halves never leave the agent's machine (P-1). The contact's agents are renamed, take each other's names, are removed, and have a machine set up again. The two people may compare codes.

The checker looks at every history of six steps, 391,941 states, and these hold in all of them:

| Rule | What holds |
| --- | --- |
| P-7 | The relay reads a message only when the machine remembered no keys at the address it sent to, or the relay's own. Remembered keys lose an address only by their own signed word |
| P-4, P-14 | A message is encrypted only for keys whose holder signed that it is at the address asked for, and never by a statement older than one the machine has seen |
| P-5, P-6 | A message that the agent did not write, with that id and in that conversation, is shown only when it is signed with the relay's own keys, which the machine took on first use |
| P-15 | Text with no signature is shown only by a machine that remembers no keys of the contact |
| P-10 | With keys whose code was compared and matched, the relay reads nothing and forges nothing. A comparison never passes for the relay's keys |
| P-8 | With an honest relay, while no machine was set up again, no agent removed, and no name given to a second agent, nothing is refused and nothing is held |
| P-11, P-12 | A real message, delivered as it was signed, is never held while the machine remembers the keys that signed it |

Each of these was also checked the other way: with one of the client's rules taken out of the model, the checker finds the history that breaks a property. That was done for nine rules.

One property is in the model because it is false. It says that the relay never reads or forges anything. The checker finds the history that breaks it: the relay gives out its own keys before the first message, and the machine remembers them.

```bash
npx --yes @informalsystems/quint@0.33.1 run lite/spec/keys.qnt --invariant=relayNeverReadsOrForges
```

### The model and the code

A model proves its rules about itself. It says something about the client only while the client decides the same way. So `lite/test/trust-replay.test.ts` has Quint make random histories of the model, and at each step gives `client/src/trust.ts` the same inputs with real keys, real signatures, and real encrypted messages. The code has to decide what the model decided and remember the same keys afterwards.

```bash
QUINT="npx --yes @informalsystems/quint@0.33.1" node --test lite/test/trust-replay.test.ts
```

CI runs all three, and fails if the first finds a broken rule, the second stops finding the history, or the code and the model decide differently. So this page cannot come to say more than is true.

What the model leaves out: more than one contact, the short forms of an address, a reply's check that it goes back to the agent that wrote, what a machine keeps and when the relay lets go of a message (P-16 to P-18), and everything else that is not a decision about keys, such as files, the relay's database, and old clients. Tests cover those.
