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

- Exit 0 means all five rules hold in this bound and the replay agrees.
- Exit 1 means at least one invariant failed. A matching graph can still describe incorrect behavior. Read the failing traces in the printed temporary directory.
- Exit 2 means the projection differs, the verification is incomplete or the tool failed. Inspect the first `App only` and `Model only` transitions, any unsafe histories and tool output. A change that fixes a defect can also produce drift.
- A coverage warning means the covered files changed or the recorded commit is unavailable. Review the changes even when the command exits 0.

## Read the evidence

The first check explores the graph including successors of failures. Every rule then gets its own breadth-first TLC run so an earlier failure cannot mask a later one. The replay compares the projected state and transition sets in both directions. The 10 terminal `Done` loops at the recorded commit have no product operation.

The replay against the app at the sync commit reached 42 states and 45 transitions excluding terminal loops. All five rules passed. The real app model produced the same graph with 14 distinct histories and no unsafe history. The live owner must still complete sign-out, including when contacts fail.

At the original PR commit `0451d4b`, the original four rules failed and eight of 11 histories were unsafe. The fixed version rejects the earlier failures and adds checks for errors and expiry during confirmation.

| Rule | Original counterexample at 0451d4b |
| --- | --- |
| MatchingRelay | The app signs in on another relay under the same email. Confirming sign-out sends a reset. |
| MatchingEmail | A different profile loads. Contacts return 503. Dismissing the error leaves the old email. Settings accepts a reset. |
| LiveConfirmation | The owner opens the confirmation. The session ends. The old confirmation still sends a reset. |
| OtherDeviceIntact | After the cross-relay reset, the client keeps the last registration. The app asks the signed-in relay to remove an unrelated device with the same name. |

The fifth rule, `SignedOutEmailHidden`, requires the displayed email to be empty before sign-in, when the session expires and after sign-out. The client still knows the owner of the local setup. The replay checks that the device list and tray groups are also empty after sign-out. The headless app tests check the window and sign-in flow.

History fields are identity, contacts, session, then observed destructive calls. `owner` is the local account. `other` is a different email on the same relay. `remote` is the same email on a different relay. The identity comes from the scenario, independently of the displayed email. A transition prints phase, identity, contacts, displayed email class, expiry flag, reset dispatch and removal dispatch, in that order.

## Coverage

Sync commit: `4dbe5eb35130a23c5ff8682ab753c5cbccba19fa`

| Product source | Model steps and replay boundary |
| --- | --- |
| `app/src/model.ts` · `AppModel.start`, `sessionChanged`, `signUp`, `syncSession`, `refreshState` | Init through DismissError. The client is configured before sign-in. A single `POST /v1/person` succeeds before the first `GET /v1/person`. The initial profile read succeeds. The app displays the profile before reading contacts. The replay observes request boundaries and the published email. |
| `app/src/views.tsx` · `Root`, `OtherAccountSheet`, `LocalReset`, `Settings` | SignOutOnly, AskToSignOut, DismissExpiry and Confirm. Replay uses `setUpForAnother` and passes the original `signOutConfirmation` to the action, even after expiry. React event wiring and the lifetime of the confirmation are assumptions. Check these separately in headless Chrome. |
| `app/src/signin.ts` · `ClerkSignIn.ask`, `end`, `tell` and `AppModel.syncSession` | SessionEnds and ReadLocalStatus. Replay changes the test sign-in input to absent and invokes `sessionChanged`. It does not run Clerk or measure refresh timing. |
| `app/src/model.ts` · `setUpForAnother`, `setupConfirmation`, `signOutHere`, `factoryReset`, `finishReset`, `checkAccounts`, `forgetThisComputer`, `removeKeptDevices`, `request` | Confirm through Finish. Observe the client reset and the exact device removal request. Finish and SignOutOnly record the displayed email after sign-out completes. |
| `client/src/reset.ts` · `reset`, `removeDevices`, `keptForThePerson` and `app/src/types.ts` · `clientStatus`, `personProfile`, `contactList`, `resetDone` | ResetReturns uses the real response shape for the last registration on a sign-in relay. The client, local erasure and relay writes are simulated. The TypeScript response readers run. |

The bound is one configured computer, one last device and one sign-out attempt. A different account or relay can have a device of the same name. The initial refresh completes before the user acts. For each identity and contacts result, run five cases. The owner can confirm successfully, lose the session before confirming, lose it during the final profile request, receive an unreadable status, or receive a failed profile response. For both mismatches, the replay selects **Sign out only**. This choice preserves the local setup and produces one distinct path per contacts result. The 30 runs therefore give 14 distinct histories.

The check covers the five sign-out rules only. It excludes arbitrary interleavings, expiry after dispatch, device renames, migration, and multiple devices. The explicit **Switch accounts**, **Reset and sign out** and signed-out **Reset** actions are separate from a Settings sign-out. Check those with `test/app.test.ts`, `test/app-onboarding.test.ts` and `test/put-away.test.ts`. A last registration can stay on the previous account while setup continues. A local-only reset must leave both accounts unchanged.

## Maintain the check

1. Diff the covered functions against the sync commit. Check the session source, when Settings publishes an email, whether a confirmation can still be used, the last-device reply and which relay receives removal.
2. Reproduce the shortest trace using temporary homes, the local test relay and the headless harness in `test/app.test.ts`. Compare the selected account, the devices on each account and the presence of local setup. Never start the native app. Treat any disagreement with the real flow as a model or fixture issue until explained.
3. For intended changes update transitions, fixtures, chart labels and bounds together. Keep the ownership rule unless the product contract explicitly changes. Recheck normal owner sign-out and mismatched sign-out as controls. Do not accept missing histories as evidence of a fix.
4. In a disposable source copy, change the comparison in `setUpForAnother` to consider only `this.onSetupRelay`. The unchanged TLA+ model should pass. The replay must exit 2 and report both `other ok live reset remove` and `other failed live reset remove`. Restore the scratch file and rerun. To check the fifth rule, change `ReadLocalStatus` in a scratch model to set `shown' = "local"`. TLC must report a violation of `SignedOutEmailHidden`. Update these examples if the guards move.
5. Move the sync commit forward only after confirming the model, real replay and UI still describe the new commit. Refresh the recorded results and the file list in `check.mjs` together. Use `/maintain-formal-verification-skill` after changes that missed this check.
