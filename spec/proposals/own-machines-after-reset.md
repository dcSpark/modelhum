# Proposal: a machine of the person that is set up again

Status: a proposal. Nothing here is built.

## Goal

After a person resets one of their machines and sets it up again, the person connects it to each of their other machines again with one line that they copy from the reset machine. The relay stores nothing new and is trusted with nothing new. Contacts are not part of this proposal.

## What happens today

- `modelhum reset` removes the machine's devices on the relay, and the machine forgets its keys and the keys it remembered (rule A-22, `client/src/reset.ts`).
- Setup makes new keys. With the same device and agent names, the addresses are the same and the keys differ.
- Each other machine remembers the old keys at those addresses in its own `keys.json`. `place` in `client/src/trust.ts` answers `changed`, so the machine sends nothing there and holds what the new keys signed (rule P-8).
- `trust.ts` has no case for the person's own email. The only way on is `modelhum contacts trust <address>`, for each agent, on each machine. Its text is about contacts and about a relay that wants to read, and it takes the keys that the relay gives.
- Nothing tells the other machines that a reset happened. `modelhum doctor` checks only its own machine.
- An invite does half of the work. The machine that joins remembers the inviting machine's agents from a signed statement (rule P-20, `pinsOf` in `client/src/join.ts`). The inviting machine keeps the old keys that it remembers for the machine that joined.
- Rule P-12 names this case for contacts only.

## What the person does

1. The second machine finds that the main machine has other keys than it remembers. It finds this in `modelhum doctor`, in `modelhum status`, in the app, or when an agent sends there.
2. The second machine says what to do: make a line on the main machine. It gives the command to run there.
3. The person runs that command on the main machine. It prints a line.
4. The person pastes the line on the second machine, and says yes to the device that it shows.
5. The second machine contacts the main machine through the relay and finishes the exchange. Each machine then remembers the other's keys. Both say that they are connected.

The person copies one thing, one time, for each machine. A form with two pastes, where the second machine makes a line first and the main machine answers with one, adds a step and no safety, because the line's secret already proves the answer in the other direction (part 2).

## Design

### 1. The reset machine makes a line

On the machine that was set up again, the person asks for a line. The line is like an invite line (`Line` in `client/src/join.ts`). It holds:

- a secret, made for this line, and
- the fingerprint of the key that signs for this machine.

The keys themselves are not in the line. They are post-quantum keys and too long to paste. The fingerprint is enough to check them.

The machine also signs a statement that lists its own agents, with their addresses and keys, as an approval does today (`listedAgents`, `statementFor`). The line is good for one machine, for a short time.

### 2. The person pastes the line on another of their machines

That machine does these steps.

1. It gets the signed statement of the reset machine.
2. It accepts the statement only when the key with the line's fingerprint signed it, and when each address in it is under the email that this machine is set up for.
3. It shows the person the device and the agents, and asks one time.
4. It remembers those keys at those addresses, as compared. Keys that it remembered there before keep no address and stay remembered, so what they signed stays readable (rules P-11 and P-12). A recorded mismatch stays. This is what `pinsOf` does for a machine that joins.
5. It answers with a signed statement of its own agents, and a proof made with the line's secret, as a join request has (rule P-18).

The reset machine takes the answer only when the proof checks with the secret that it kept. It then remembers the other machine's agents the same way. So one paste connects the two machines in both directions, and neither side takes keys on the relay's word.

The person does this one time for each other machine. A new line for each machine is the safe form. Part 4 says what a line for several machines would cost.

### 3. How the two statements travel

Through the relay, which cannot change them: each is signed, and the line carries what checks the signature and the proof.

The first choice is to send them as sealed messages of a new kind that the client reads itself and no AI sees. The relay then stores them as it stores each message, and gets nothing of the secret. If the code shows that the invite's path is the better fit, that path can carry them, but only if it adds nothing to what the relay stores. That is a question to settle before any code, under the rule in `AGENTS.md`.

### 4. What this trusts, against the other designs

- **Only the person carries trust.** The line goes from one machine to the other outside the relay, by the person's hands. It does the work of a key code comparison (rule P-10), without a comparison by eye.
- **No machine speaks for another.** An earlier form of this proposal let one machine approve the new keys and sign that for all the others. That is one step for the person, but a machine that is taken over could then replace keys on every other machine. This design has no such step. It is the safer one, and the cost is one paste for each machine.
- **A line that somebody gives the person.** A machine accepts a line only for addresses under its own email, shows the device, and asks. Keys that the relay does not give for those addresses are refused. So a line from another person cannot put keys at the person's own addresses without the relay's help and the person's yes.
- **A line that the relay gets.** As with an invite line (see "What this does not protect" in `privacy.md`), a relay that gets the line can answer as "the other machine" with keys of its own. The line is a secret until it is used.
- **A line for several machines** would save pastes. Then each machine that has the line can answer as another, so one bad machine could give the reset machine wrong keys for the rest. A line is for one machine for that reason.

### 5. The other machines say that a reset is waiting

This part changes no trust.

- A machine that sees changed keys at an address of its own email says so in `modelhum doctor`, in `modelhum status`, and under My Devices in the app. The text names the device and says: make a line on that machine and paste it here.
- The text for a changed key at the person's own email no longer speaks of contacts.
- After a reset and a new setup, the reset machine says that the person's other machines need a line, and names them.

### 6. `modelhum doctor` checks the person's other machines

Doctor checks only its own machine today. It gets two more checks, for each of the person's other devices. The code has no "main machine", so doctor checks all of them. The relay already lists them for an agent of the account.

- **The keys, with no message.** Doctor asks the relay for the keys of each agent on the other devices, as a send does, and compares them with what the machine remembers. It reports each device as one of: the keys are the remembered ones, the keys changed, or the machine never wrote to it. This finds a reset at once. It needs nothing from the other machine, and it sends and stores nothing.
- **A round trip.** Doctor sends a sealed check to one agent on each other device, and that machine's watcher answers with a sealed reply. A reply proves that each side accepts the other's keys and that the other watcher runs. No reply in a short time is reported as "no answer", with the reason when doctor knows one: the keys changed, or the other watcher is not running.

A changed key in the first check gives the step in part 5.

## Rules and checks to add

- New rules in `spec/privacy.md`, marked **model**: what a line holds, what a machine accepts from it, and that old keys stay remembered. Rule P-12 gets the person's own machines.
- In `spec/keys.qnt` the result on one machine is the result of two steps that the model has: the person accepts other keys at an address (`trust`), and the codes are compared as the same (`compareCodes`). So the key model needs a small change or none. The skill `verify-trust-core` checks it.
- The exchange itself is of the kind in `spec/joining.qnt`: a line, a proof, a signed statement, and a relay that is held to no rule. It gets a step there, and an invariant: a machine remembers keys from a line only when the key with the line's fingerprint signed them, and the reset machine only when the proof checks.
- `client/src/join.ts` gets the pure decisions, and `test/join-replay.test.ts` replays them.

## Stages

1. The key check in doctor, and the texts in doctor, status and the app. This finds the problem, and changes no trust.
2. The line, with its command on both machines, the model step and the replay.
3. The same in the app, under My Devices.
4. The round trip in doctor.

## Questions for the person

1. Which names do the two commands and the app use?
2. Does stage 1 go first, by itself?
3. Is one line for each machine correct, or is a line for several machines worth its cost?
