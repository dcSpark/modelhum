---
name: verify-start-session
description: Check a change against rule A-23, which says when Modelhum's watcher starts an AI session with no person at it for another device. Use before you finish any change to client/src/start-session.ts, to the approval of a computer that asks to join (modelhum agents approve, approveJoin in client/src/invites.ts), to how keys become approved or compared (client/src/trust.ts, modelhum devices approve, modelhum contacts verify), to modelhum remote-sessions, or to spec/start-session.qnt.
---

# Verify the start of a session on another device

## The promise

The watcher on a machine starts an AI session with no person at it only for a request from another device of the same person, signed with keys that the person approved or compared on this machine, while the person did not turn the feature off.

The harm when it breaks: somebody else's computer, or a contact's agent, runs an AI program on the person's machine, which can read the person's files and send them out.

## What is checked

A Quint model, `spec/start-session.qnt`, holds the decision and the events around it. The checker tries every order of those events, 12 steps deep. A replay test then gives the same facts to the client's real function and compares the answers. Quint is the tool because this repository already checks its other rules that way, in CI.

| Rule in the model | In plain words | Code that it describes |
| --- | --- | --- |
| `onlyComparedKeysStart` | No session starts for keys that the person neither approved nor compared. | `decideStart` in `client/src/start-session.ts`; `isApproved` in `client/src/trust.ts` |
| `nothingStartsWhileOff` | No session starts after `modelhum remote-sessions off`. | `decideStart`; `remoteSessions` |
| `onlyThePersonsOtherDevicesStart` | No session starts for a contact's agent or for an agent of this machine. | `decideStart`; `samePerson` and `otherDevice` in `answerStartRequests` |
| `onlyAFreshRequestStarts` | No session starts for a request that is more than 5 minutes old. | `decideStart`; `REQUEST_FRESH_MS` |
| `aRequestStartsOnce` | A request that arrives two times starts one session. | `decideStart`; `answered` in `startFor` |
| `aModeOnlyWhereThePersonAllowedIt` | A wider mode needs `modelhum remote-sessions modes on`, which no AI can run. | `decideStart`; `remoteSessionsCommand` |
| `withinTheLimits` | At most 3 sessions run, and at most 10 start in an hour. | `decideStart`; `MOST_RUNNING`, `MOST_STARTS_AN_HOUR` |
| `signInAloneGivesNoTrust` | A computer that joined by the sign-in in a browser starts nothing until the person approves it or compares its key code. | keys at first use stay `unchecked`; `approvesDevice` is `modelhum devices approve`, `comparesCodes` is `modelhum contacts verify` |
| `onlyThePersonClicks` | An AI session on a computer cannot approve a device with the one-click approval. | the `personDecides()` check in `approveDevice` in `client/src/device-commands.ts`; it also refuses a run of the app with `--do` |
| `comparingFindsSomebodyElsesKeys` | A comparison of the key codes finds false keys, also after a click. | `decideCompared` in `client/src/trust.ts` |
| `anAiApprovesOnlyAComputerItReached` | An AI session approves a computer only with the key code that the computer itself printed, so it cannot approve a computer that somebody else joined with the line. | the `atTerminal()` and `--key-code` check of `agents approve` in `client/src/modelhum.ts`; the code check in `approveJoin` |
| `onlyYouStartWithASecretLineAndTrueKeys` | While nobody else saw the invite line, and the relay gave out the keys of the person's own computer, each session that starts is the person's own. | `approveJoin` in `client/src/invites.ts`; `decideApproved` in `client/src/trust.ts` |

`onlyYouEverStart` is not a rule, and it must break. When somebody else sees the invite line and the person approves their request with no key code, their computer can start sessions. The person accepted this on 2026-12-11: a computer is added by hand or through the person's AI, and the line is the proof. An AI's approval does not have this gap, because it is for one key code. The check fails if the model stops showing this path, so that nobody thinks it is closed.

`onlyYouStartWhileTheLineIsSecret` is not a rule either since the one-click approval, and it must break. The click compares no codes, so it trusts the keys that the relay gives at that moment. `spec/privacy.md` says this under "What this does not protect".

## Run it

From the repository root:

    sh spec/check-start-session.sh

It takes about 75 seconds. It needs Node, Java 17 or later, and Quint 0.33.1, which it gets with `npx` when `quint` is not that version. It uses a temp `HOME` and `MODELHUM_HOME`, a local relay, and stand-in programs. It starts no app, no real AI program, and needs no token.

The last line of a pass is: `Rule A-23 holds in the model, and the client decides as the model does.`

## Read a failure

- **Step 1 fails with "Invariant violated".** The model itself breaks a rule. If you changed only the model, your change is wrong or the rule must change: stop and tell the person which rule, in the plain words of the table. To see the path, run `quint run spec/start-session.qnt --invariant=<rule> --verbosity=3`, and tell it as a list of events: who joined how, what the person did, which request arrived.
- **Step 2 fails.** The model no longer shows the leaked-line path or the click on false keys. Either the design closed it, which is a decision of the person and needs the table and rule A-23 in `spec/addresses.md` changed, or the model lost an event.
- **Step 3 fails.** The client's `decideStart` and the model's `decideStart` give different answers for the facts that the message prints. One of them changed and the other did not. Read both definitions next to each other. If the code change was intended, it changes the rule: tell the person before you change the model to agree.
- **Step 4 fails.** A test with two machines fails. These tests hold what the model cannot: that the watcher reads the facts correctly from a real signed message, that an approval makes the keys compared, and that an AI session approves only with the code that the computer printed.

A failure is a real bug unless you can name the exact line of the model that no longer describes the code. Do not weaken a rule, and do not remove an event from the model, to make the check pass.

## What this does not cover

- The checker goes 12 steps deep, with 2 request ids and one agent of each kind. The replay uses random histories, 5000 by default.
- The cryptography. That a signature cannot be forged is taken as given here. `spec/keys.qnt` and `test/trust-replay.test.ts` cover how keys are remembered.
- How a computer joins. `spec/joining.qnt` covers that. This model takes one fact from it: a computer that the person approves holds the line.
- Where an AI session got a key code. The model takes as given that an AI has the code only of a computer that it reached. An AI that bad text tricked into approving with a code that an attacker gave it is outside the model.
- What the started program does, its permission modes, and whether the program or the folder is on the machine.
- The asking side, `modelhum start-session-on-device`, and the result message.
- The watcher's two early filters in `answerStartRequests` (setting off, sender not the person's other device). They only skip work. `decideStart` decides again from the signed message.
- Windows, where the watcher starts nothing.

## When you change the code on purpose

1. Change `decideStart` in the client and in `spec/start-session.qnt` together, with the same order of checks.
2. A new fact goes in `StartFacts`, in the model's `Facts`, in `asks`, and in `ModelFacts` of `test/start-session-replay.test.ts`.
3. A new answer goes in the list of answers at the end of the replay test, so that the test fails when no history reaches it.
4. Change the table above and rule A-23 in `spec/addresses.md`.
5. Run the check. Then break your new check in the client on purpose, run the check again and see it fail, and put the code back.

## In step with the code

This skill described the code at the commit `61d5c5979c22`. To see what changed since:

    git log --oneline 61d5c5979c22.. -- client/src/start-session.ts client/src/invites.ts client/src/trust.ts client/src/modelhum.ts spec/start-session.qnt test/start-session-replay.test.ts test/start-session.test.ts

If that lists commits that did not run the check, read each one against the table before you trust a pass. Move the commit in this section forward only after you read the covered code at the new commit, confirmed that the table and the model still describe it, and saw the check pass.
