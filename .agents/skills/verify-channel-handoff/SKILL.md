---
name: verify-channel-handoff
description: Check local Modelhum channel invitations, joins, task names, retries, mentions and the difference between a saved connection and signed membership. Use after changes to the connection line, the local group launcher, routing or the release handoff.
---

# Verify a channel invitation

Sync commit: `8eb42f8fa5ce3e4112577f03f7e7e9d1ae8c4a92`

## Run

From the repository root use Node 26, Quint 0.33.1, JDK 21, and the pstack statechart command. Install the repository dependencies with `npm ci` if needed. Set `QUINT_HOME` to the Quint evaluator and Apalache cache. Set `TLA2TOOLS` to the absolute path of tla2tools 1.7.4 and `JAVA` to Java if mise is unavailable.

```sh
STATECHART=/path/to/statechart/scripts/statechart sh spec/check-channel-handoff.sh
```

The runner prints a fresh output directory. It uses temporary homes, a local relay and stand-ins for local programs. The live Claude Code and Codex release test is skipped. The four local tests of that exchange run. Do not set a live relay or start the app.

Read each flow's `report.md` and `chart.mmd` in the output directory. Inspect `tlc.out` if a rule fails. A missing chart, a skipped verification rule, or a tool error is an incomplete check. A replay pass only establishes agreement with the model. It does not establish the safety of the behavior.

**Known failure.** The complete check must report the false connection while the bug below exists. Do not drop the truncated input to get a pass. The Quint command for the complete property is `quint verify spec/handoff.qnt --backend=tlc --invariant=allRules`. The separate `routingAndNames` run lets TLC exhaust the other rules even if that property fails.

## Correspondence and bounds

| Check | Product boundary | Assumptions |
| --- | --- | --- |
| `spec/invitations.qnt`, `spec/channels.qnt`, `spec/flows/channel` | `connectToChannel`, `reserveJoin`, `finishJoin`, `requireFreeEnd` | Three sessions reuse a valid grant or pair line. The direct model retains five steps, five sessions, two local agents and one remote agent. Replay runs 34 random eight-step histories by default plus each answer. |
| `spec/handoff.qnt`, `spec/flows/handoff` | `createChannelHere`, `openRoomHere`, `joinRoomWithSeed`, `saveJoinedEnd`, `attachExistingRoomEnd`, `joinChannel`, `place` in `relay/src/mailbox.ts`, `verifyLocal1to1Promotion` | One new room, one local account, no prior messages. The copied line is complete or lacks the token. The two paths each have a relay step and a local save. TLA+ follows Claude and Codex. Quint also permits a third session. |
| Local names and routing | `markedBy`, `agentForProgram`, `joiningName`, `membersWithLocalNames`, `extractMentions`, `shouldWake` | Codex, Gemini CLI with inherited Codex markers and Gemini without an agent. One title, one override and two identical titles. Check the recipient of a named mention. The CLI tests also check renames and competing names. |
| `spec/flows/group-channel`, `test/start-group.test.ts` | `startGroup`, `openRoomHere`, `inviteToRoom`, `joinRoomWithSeed` | One host, two guests and one optional colleague. The abstract turn budget is one. The launcher uses stand-ins. Gemini through Antigravity is distinct from Gemini CLI. |
| `test/e2e/claude-codex.test.ts`, `test/channels-replay.test.ts` | `joinLine`, `CONNECT_LINE`, member list, inbox and read | The release parser keeps the signed token. The separate negative replay omits it on purpose. CLI observations are at command boundaries. The seven handoff outcomes use up to eight transitions. |

The room replay uses 800 histories of 16 steps. Models assume valid keys and a valid, unexpired invitation with enough uses. They do not prove cryptography, unrestricted concurrency, the AI's choice of a meaningful name, automatic session monitoring, arbitrary names or recovery after every storage failure. The app's waiting title is checked separately in `test/app-groups.test.ts`. Device enrollment, remote start authorization and sign-out have separate checks.

## Maintenance

Review `git log --oneline 8eb42f8.. -- client/src relay/src/mailbox.ts app/src/model.ts test/e2e spec` and follow moved functions and new writers. Before this skill existed, the last invitation and group-flow check was `87bc0ca`. Only move the sync commit after reading the covered changes and running the comparisons. It records correspondence even when a safety property fails.

- `68aff27` added local names and Gemini detection. `8fa6142` deferred default names until join. `test/local-names.test.ts` and `test/gemini.test.ts` are the concrete examples.
- `0d3cfa3` added the local launch path. The two-member direct-mode promise still holds for ordinary creation. Local group launch intentionally starts in mention mode with full trust. See `startGroup` and `test/start-group.test.ts`.
- `fcd4de9`, `b4cd736` and `179d75e` update child status and diagnostics. They do not change signed seat assignment. `252da43` repaired the release parser, not the bare-line fallback.

A truncated line still takes a distinct pair route. Check for CLI success, one signed member, a failed read and a refused retry. The false success reproduces at `e62ad90` with `--mode mention`. Retry rejection reproduces at `6e8d6d7`. `87bc0ca` made signed rooms the default. After a product fix, update the modeled transitions and replay together. Keep the requirement that every reported connection belongs to the room.

For negative controls, use scratch copies. Give both automatic names the same value in Quint. The unique-name rule must fail. Set the local launch mode to direct in TLA+ and the test client separately. Both checks must fail. Remove the token from the release parser, ignore the explicit name, or remove Gemini detection in separate scratch checks. The local exchange, override and identity cases must catch these changes. Never change the live product to perform these controls.
