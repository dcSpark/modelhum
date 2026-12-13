---
name: verify-sign-out
description: Check Modelhum sign-out against the local account, relay and active session. Use when editing Settings confirmation, sign-in refresh, account mismatch handling, reset or last-device removal.
---

# Verify sign-out

Only a live session for the local email on the local relay may start a Settings reset or remove that account’s device. A wrong decision can erase local keys and unregister an unrelated computer with the same name.

## Run

From the repository root run

```sh
node .agents/skills/verify-sign-out/check.mjs
```

Use Node 26 (tested on 26.7.0) and Java 17 or 21. The runner checks the SHA-256 of TLA+ tools 1.7.4, which reports TLC 2.19. It uses curl on first use to cache the jar under the XDG cache directory or `~/.cache/modelhum-checks`. For offline use, set `TLA2TOOLS` to a local copy of that jar. Set `JAVA` to a Java executable if needed. No npm install, build, credentials, native app, or live service is required. The in-memory replay runs with temporary homes.

Read **every result** with pstack `/statechart`. Give it scratch copies of the adjacent `SignOut.tla`, `SignOut.cfg` and `view.mjs`. Read the shortest path for each violation, or review the reachable chart on success. If it skips a rule, treat that rule as unchecked.

- Exit 0 means all four rules hold in this bound and the replay agrees.
- Exit 1 means at least one invariant failed. A matching graph can still describe incorrect behavior. Read the failing traces in the printed temporary directory.
- Exit 2 means the projection differs, the verification is incomplete or the tool failed. Inspect the first `App only` and `Model only` transitions, any unsafe histories and tool output. A change that fixes a defect can also produce drift.
- A coverage warning means the covered files changed or the recorded commit is unavailable. Review the changes even when the command exits 0.

## Read the evidence

The first check explores the graph including successors of failures. Every rule then gets its own breadth-first TLC run so an earlier failure cannot mask a later one. The replay compares the projected state and transition sets in both directions. The 11 terminal `Done` loops at the recorded commit have no product operation.

The reference run at the sync commit reached 67 states and 66 transitions excluding terminal loops. Four rules failed. Eight of 11 distinct histories were unsafe. These are open findings, never a passing baseline.

| Rule | Shortest counterexample at the sync commit |
| --- | --- |
| MatchingRelay | The app signs in on another relay under the same email. Confirming sign-out sends a reset. |
| MatchingEmail | A different profile loads. Contacts return 503. Dismissing the error leaves the old email. Settings accepts a reset. |
| LiveConfirmation | The owner opens the confirmation. The session ends. The old confirmation still sends a reset. |
| OtherDeviceIntact | After the cross-relay reset, the client keeps the last registration. The app asks the signed-in relay to remove an unrelated device with the same name. |

History fields are identity, contacts, session, then observed destructive calls. `owner` is the local account. `other` is a different email on the same relay. `remote` is the same email on a different relay. The identity comes from the scenario, independently of the displayed email. A transition prints phase, identity, contacts, displayed email class, expiry flag, reset dispatch and removal dispatch, in that order.

## Coverage

Sync commit: `0451d4b426f1906d26b21e53d3fd438289fa6d19`

| Product source | Model steps and replay boundary |
| --- | --- |
| `app/src/model.ts` · `AppModel.start`, `sessionChanged`, `syncSession`, `refreshState` | Init through DismissError. The client is configured before sign-in. The person request succeeds. Only the contacts response varies. The replay observes request boundaries and the published email. |
| `app/src/views.tsx` · `Root`, `OtherAccountSheet`, `Settings` | SignOutOnly, AskToSignOut, DismissExpiry and Confirm. Replay selects `signOut` or `signOutHere` using the real `setUpForAnother` getter. React event wiring and the lifetime of the confirmation are assumptions. Check these separately in headless Chrome. |
| `app/src/signin.ts` · `ClerkSignIn.ask`, `end`, `tell` and `AppModel.syncSession` | SessionEnds and ReadLocalStatus. Replay changes the test sign-in input to absent and invokes `sessionChanged`. It does not run Clerk or measure refresh timing. |
| `app/src/model.ts` · `setUpForAnother`, `signOutHere`, `factoryReset`, `forgetThisComputer`, `request` | Confirm through Finish. Observe the client reset and the exact device removal request. Finish retains the email used for the decision, before the final signed-out refresh. |
| `client/src/reset.ts` · `reset`, `removeDevices`, `keptForThePerson` and `app/src/types.ts` · `clientStatus`, `personProfile`, `contactList`, `resetDone` | ResetReturns uses the real response shape for the last registration on a sign-in relay. The client, local erasure and relay writes are simulated. The TypeScript response readers run. |

The bound is one sign-in followed by one sign-out attempt on one configured machine. One other machine may have the same name. Explore three identity cases, contacts success or failure, and expiry or no expiry while a confirmation is open. The mismatch choice signs out without confirmation, so the two expiry choices coincide there. Each scenario waits for the refresh to settle before the person acts. The app may make other calls between observed steps. No arbitrary interleaving, timeouts, logout during a reset, deliberate account migration, failed status read, renamed device, multi-device reset, or full-system guarantee is covered.

## Maintain the check

1. Diff the covered functions against the sync commit. Check the session source, when Settings publishes an email, whether a confirmation can still be used, the last-device reply and which relay receives removal.
2. Reproduce the shortest trace using temporary homes, the local test relay and the headless harness in `test/app.test.ts`. Compare the selected account, the devices on each account and the presence of local setup. Never start the native app. Treat any disagreement with the real flow as a model or fixture issue until explained.
3. For intended changes update transitions, fixtures, chart labels and bounds together. Keep the ownership rule unless the product contract explicitly changes. Recheck normal owner sign-out and mismatched sign-out as controls. Do not accept missing histories as evidence of a fix.
4. In a disposable checkout, temporarily make `setUpForAnother` return null even for a different email. At the recorded commit the command must exit 2 and add `other ok live reset` to the unsafe histories. The later email check still blocks relay removal in this specific mutation. Restore that scratch change and rerun. Update the expected counterexample if the guard moves.
5. Move the sync commit forward only after confirming the model, real replay and UI still describe the new commit. Refresh the recorded results and the file list in `check.mjs` together. Use `/maintain-formal-verification-skill` after changes that missed this check.
