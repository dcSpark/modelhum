---
name: verify-trust-core
description: Check a change to how the Modelhum client remembers, accepts and refuses other agents' keys (client/src/trust.ts, spec/keys.qnt) against the model of a relay that is held to no rule. Use before you finish any change to trust.ts, keys.qnt, test/trust-replay.test.ts or the rules P-4 to P-14 in spec/privacy.md, and when a change adds a new way for keys to get an address, such as a reset, a rename or a vouch.
---

# Verify the trust core

## What is verified, and what a break costs

The property: a relay that lies about keys can read or forge a message only on the first use of an address, and never after the machine remembers keys there.

The harm of a break: the relay, or whoever controls it, reads what the person's agents send, or shows the person a message that nobody they know wrote. No test of a real relay reaches this, because a real relay does not lie.

Two checks hold the property. Both must pass.

1. **The model keeps its rules in every history.** `spec/keys.qnt` is a small model in Quint of one machine's remembered keys and a relay that can answer anything. TLC checks every history of it against `allRules`.
2. **The code decides as the model does.** `test/trust-replay.test.ts` draws random histories from the model and runs each step through the real functions in `client/src/trust.ts`. Each decision and each set of remembered keys must be the model's.

The first check says that the design is safe. The second says that the code is that design. A change that passes only one of them is not verified.

## Does your change touch it

Run the check when the change touches one of these. The record is of the commit in the file `synced-at` in this folder.

| Model, `spec/keys.qnt` | Code, `client/src/trust.ts` | What it decides |
| --- | --- | --- |
| `placed`, `vacated`, `current`, `moved` | `place` | Where keys that the relay gives go: known, first use, changed, older, mismatched |
| `decideSend` | `decideSend` | Send, or refuse with a reason |
| `decideOpen` | `decideOpen` | Show a message, hold it, or show unsigned text |
| `trusted` | `decideTrust` | The person accepts other keys at an address |
| the step `compareCodes` | `decideCompared` | The person records that key codes are the same or differ |

Also run it when you change `test/trust-replay.test.ts` or `test/itf.ts`, which join the two, and when you change the callers' use of a decision in `client/src/keys.ts` or `client/src/modelhum.ts` in a way that needs a new decision.

A new way for keys to get or lose an address is a change to this core, even when the code for it is in another file. Put the decision in `trust.ts` and the step in `keys.qnt`. Do not decide it in the caller.

## Run it

```bash
sh .claude/skills/verify-trust-core/check.sh
```

It takes about 20 seconds. It does three things.

1. It checks that the model still finds the first-use attack, with the invariant `relayNeverReadsOrForges`. This invariant must fail. If it passes, the model no longer lets the relay lie, and the other results mean nothing.
2. It replays 5000 histories of 6 steps against `trust.ts`.
3. It checks every history of the model with TLC, when `spec/keys.qnt` differs from the recorded commit. To run this step also when the model did not change, add `--model`. It takes about 1 minute and needs Java 21.

The script uses Quint 0.33.1, the version in `.github/workflows/ci.yml`. It uses the `quint` on PATH when that is this version, and `npx` if not. The replay runs with a temporary home folder. Nothing contacts a relay.

CI runs the same checks in the jobs "Every history of a model" and "A model's histories against the code".

## Read a failure

**Step 2 fails.** The error names the history, the step and the seed, for example:

```text
history 106, step 4 (send), seed 0xd141ac246c24: the core sends, and the model refused
picks: {...}
model pins before: [...]
```

- "the core sends, and the model refused": the code accepts keys that the design refuses. Treat this as a security bug in the code until you show that it is not.
- "the core's show is not what the model did": the code shows a message that the design holds, or holds one that the design shows. The first is a security bug in the same way.
- "the core and the model refuse for different reasons": the person gets the wrong text, and possibly the wrong way on.
- "the core remembers other keys than the model": the decision agreed, and what was saved did not.

To run the same history again, set the seed:

```bash
MODELHUM_MODEL_SEED=0xd141ac246c24 sh .claude/skills/verify-trust-core/check.sh
```

`picks` are what the relay answered in that step, and `model pins before` are the remembered keys. The numbers are keys: 10 and 20 are the two agents, 11 is the first agent after it was set up again, and 99 is the relay's own key.

**Step 3 fails.** TLC prints the shortest history that breaks a rule, as a list of states. Read `last` and `pins` in the final state, then go back to see how they came about. To learn which rule broke, check them one at a time:

```bash
quint verify spec/keys.qnt --backend=tlc --invariant=relayCannotCutInLater
```

| Invariant | In plain words |
| --- | --- |
| `pinsAreOfOneKind` | Keys are remembered once, and an address has one set of keys |
| `relayCannotCutInLater` | The machine sends to the relay's own keys only at an address where it remembered none |
| `sentOnlyToTheAddressAsked` | A message goes to keys whose holder signed that it is at the address asked for, and not on an old statement |
| `forgeryNeedsTheRelaysKeys` | A message that nobody wrote is shown only as from the relay's own keys, and unsigned text only when no keys are remembered |
| `comparedCodesShutTheRelayOut` | After the person compared key codes, the relay reads and forges nothing there, and a mismatch stops sends and shows |
| `comparingFindsARelayInTheMiddle` | Codes differ only when the machine remembers keys that are not an agent's own |
| `refusedOnlyForAReason` | With an honest relay and no reset, removal or reused name, nothing is refused |
| `rememberedKeysStillOpen` | A real message from remembered keys is not held, except after a mismatch |

## A real bug or a wrong model

Ask in this order.

1. Did you intend to change a rule? If not, the code or the model has a bug. Fix that. Do not change the other side to agree.
2. Is the history possible? Each step of the model is something that a person, an agent or a relay can do. A relay can answer anything, so "the relay would not do that" is not a reason.
3. If the history is possible and the result is harm, it is a finding. Report it with the history in the words of the table above. Do not weaken an invariant, add a guard to a step, or lower the bounds to make it pass.

## When the change is intended

1. State the new rule in `spec/privacy.md` and mark it **model**.
2. Change `spec/keys.qnt`: the pure decision, the step that uses it, and an invariant for what must stay true. A new step must also be in `any { ... }` of `step`.
3. Run the script with `--model`. A history that breaks an old rule tells you what the new rule costs.
4. Change `client/src/trust.ts` to decide the same.
5. Teach `test/trust-replay.test.ts` the new step, in `step`, and add its name to the list at the end of the test, so that a run with no such step fails.
6. Break the new code on purpose, for example remove its main condition, and see step 2 fail. A check that you did not see fail proves nothing. Then undo the break.
7. Update the table of covered code in this file.
8. Put the new commit in `synced-at` only after steps 1 to 7, when the model describes the code at that commit:

```bash
git rev-parse --short=12 HEAD > .claude/skills/verify-trust-core/synced-at
```

When the script says that the covered files changed after the recorded commit, and you did not do steps 1 to 7 for those changes, do them before you move the commit.

## What is not covered

- **The bounds.** The model has 2 agents, 3 addresses, 3 points in time, 1 message and histories of 6 steps. Step 2 is random, not every history.
- **Signatures and encryption.** The model takes "these keys signed this" as given. `client/src/seal.ts` has its own tests.
- **Storage.** How `client/src/keys.ts` reads, locks and writes `keys.json` is not in the model.
- **The callers.** That each command asks `trust.ts` and obeys its answer is checked by the client's tests, not here.
- **Other models.** A computer that joins is in `spec/joining.qnt` with `test/join-replay.test.ts`. Addresses, channels and group channels have `spec/addresses.qnt`, `spec/channels.qnt` and `spec/rooms.qnt`, each with a replay test. This skill does not run them.
