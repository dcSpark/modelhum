# Proposal: a machine of the person that is set up again

Status: a proposal. Nothing here is built.

## Goal

After a person resets one of their machines and sets it up again, their other machines accept its new keys with one approval on one machine. The relay stores nothing new and is trusted with nothing new. Contacts are not part of this proposal.

## What happens today

- `modelhum reset` removes the machine's devices on the relay, and the machine forgets its keys and the keys it remembered (rule A-22, `client/src/reset.ts`).
- Setup makes new keys. With the same device and agent names, the addresses are the same and the keys differ.
- Each other machine remembers the old keys at those addresses in its own `keys.json`. `place` in `client/src/trust.ts` answers `changed`, so the machine sends nothing there and holds what the new keys signed (rule P-8).
- `trust.ts` has no case for the person's own email. The only way on is `modelhum contacts trust <address>`, for each agent, on each machine. Its text is about contacts and about a relay that wants to read.
- Nothing tells the other machines that a reset happened. `modelhum doctor` checks only its own machine.
- An invite does half of the work. The machine that joins remembers the inviting machine's agents from a signed statement (rule P-20, `pinsOf` in `client/src/join.ts`). The inviting machine does not replace the old keys that it remembers for the machine that joined.
- Rule P-12 names this case for contacts only.

## Design

### 1. A machine of the person vouches for the new keys

A vouch is a signed statement by an agent of the same email:

```text
modelhum own keys v1
<address>
<hash of the keys that the voucher remembered there, or "none">
<new signing key>
<new encryption key>
<time>
```

A machine makes a vouch only when the person approves on that machine. There are two ways.

- **With an invite.** The reset machine joins with `modelhum setup --invite <code>` from a machine that is still set up. The person presses Approve there, as today (rule P-21). The line's secret already ties the request to the new keys (rule P-18). The inviting machine then replaces its own remembered keys for that address and makes the vouch. No code comparison is necessary.
- **With sign-in.** The reset machine was set up in the browser. On a machine that is still set up, the person approves the new keys of that device in one step, for all of its agents. The machine shows the key code of the new keys (rule P-10). The person compares it with `modelhum status --key` on the reset machine. Without the comparison this step trusts the relay, as `contacts trust` does today, and the text must say so.

The command and its name in the app are the person's to choose. A working name is `modelhum devices trust <device>`, and "Approve new keys" under My Devices.

### 2. The vouch travels as a message

The vouching machine sends the vouch to one agent on each of the person's other machines, as a sealed message of a new kind. The client reads this kind itself. No AI sees it, and it is not in an inbox.

The relay stores it as it stores each message today: encrypted, and with who wrote to whom. This adds no new kind of stored data and no new endpoint. A design where the relay keeps the vouch with the keys is rejected, because it adds to what the relay stores.

### 3. A machine follows a vouch

A machine accepts new keys at an address from a vouch only when all of these hold:

1. The vouch is signed by keys that the machine remembers at an address of the person's own email, and no mismatch is recorded for them.
2. The address in the vouch is under the same email.
3. The keys that the machine remembers at that address are the ones that the vouch names as old, or it remembers none there.
4. The vouch is newer than the statement that the machine has for the old keys.
5. The relay gives the vouched keys for that address, with a statement that those keys signed (rule P-14).
6. No mismatch is recorded for the new keys.

Then the old keys keep no address and stay remembered, so what they signed stays readable (rules P-11 and P-12). The new keys are remembered at the address. The machine says once what happened, for example: "studio was set up again. laptop approved its new keys on 9 December."

A machine that the vouch does not reach behaves as today. So a relay that holds the vouch back causes a delay and no loss of safety.

### 4. The reset machine learns the person's other machines

With an invite, the reset machine already remembers the inviting machine's agents (rule P-20). The inviting machine adds a signed list of the person's other agents that it remembers, with their addresses and keys. The reset machine remembers them from that list, because keys it already trusts signed it.

With sign-in and no comparison, the reset machine has no keys to trust yet. It takes the other machines on first use, as today (rule P-9).

### 5. The other machines say that a reset is waiting

This part changes no trust.

- Before a reset removes its devices, the machine sends a signed notice to the person's other machines: "this machine is reset".
- A machine that has such a notice, or that sees changed keys at an address of its own email, says so in `modelhum doctor`, in `modelhum status`, and under My Devices in the app. The text names the device and gives the one step to approve it.
- The text for a changed key at the person's own email no longer speaks of contacts.

### 6. `modelhum doctor` checks the person's other machines

Doctor checks only its own machine today. It gets two more checks, for each of the person's other devices. The code has no "main machine", so doctor checks all of them. The relay already lists them for an agent of the account.

- **The keys, with no message.** Doctor asks the relay for the keys of each agent on the other devices, as a send does, and compares them with what the machine remembers. It reports each device as one of: the keys are the remembered ones, the keys changed, or the machine never wrote to it. This finds a reset at once. It needs nothing from the other machine, and it sends and stores nothing.
- **A round trip.** Doctor sends a sealed check to one agent on each other device, and that machine's watcher answers with a sealed reply. A reply proves that each side accepts the other's keys and that the other watcher runs. No reply in a short time is reported as "no answer", with the reason when doctor knows one: the keys changed, or the other watcher is not running. The check and the reply are messages of the kind in part 2, so no AI sees them, and the relay stores them as it stores each message.

A changed key in the first check gives the one step to approve the device (part 1).

## What this trusts

- Any one machine of the person, with the person's approval on it, can replace the keys of another of the person's addresses on all of their machines. Today a machine can already add a new device to the account with an invite. Replacement of an existing address is new.
- So a person who loses control of one machine can lose the others' trust in an address. The limits are: an approval on that machine is necessary, the following machines say what happened, a recorded mismatch is never overridden, and a vouch moves nothing across emails.
- Trust goes on from machine to machine. A machine whose keys were accepted by a vouch can vouch later.
- The relay gains nothing. It cannot make a vouch, and a vouch for keys that the relay does not give is refused (condition 5).

## Rules and checks to add

- New rules in `spec/privacy.md`, marked **model**: who may vouch, the six conditions, and that old keys stay remembered. Rule P-12 gets the person's own machines. Rule A-22 gets the notice.
- `spec/keys.qnt` gets a `vouch` step. The invariant to add: keys get an address that other keys held only by a signed statement that the holder left, by the person's trust on this machine, or by a vouch that keys remembered under the same email signed. A relay that is held to no rule must not reach a replacement by itself.
- `client/src/trust.ts` gets the decision in one place, next to `decideTrust`. `test/trust-replay.test.ts` replays the new step.
- `spec/joining.qnt` gets the inviting machine's replacement and the signed list.

## Stages

1. The decision in `trust.ts`, the model, and the sign-in way with its command.
2. The invite way, with no extra step for the person.
3. The key check in doctor, the notice, and the texts in doctor, status and the app.
4. The signed list for the reset machine.
5. The round trip in doctor.

## Questions for the person

1. Does a machine follow a vouch by itself and say so, or does it ask one time on each machine? This proposal says by itself, because the person already approved on one machine.
2. Is it acceptable that one machine of the person can replace an address for all the others?
3. Which names do the command and the app use?
