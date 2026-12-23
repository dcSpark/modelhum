---
name: verify-mutual-pairing
description: Verify both signing and encryption keys during Modelhum invite pairing. Use for changes to invite creation, request proofs, approvals, address registration, trust storage, or relay responses during device enrollment.
---

# Verify mutual pairing

Before the new computer sends a request, it must check both inviter keys against the private invitation and encrypt the request for that agent. Both computers must remember the intended peer’s signing and encryption keys at the approved full address. If either computer trusts a replacement, messages could go to someone else or appear to come from the wrong sender.

From the repository root run

```sh
node .agents/skills/verify-mutual-pairing/check.mjs
```

Use Node 26, JDK 21 and Quint 0.33.1. Run `npm ci` in a fresh checkout and install Quint with `npm install -g @informalsystems/quint@0.33.1` if needed. Set JAVA_HOME to JDK 21 and QUINT to the executable if they are outside PATH. Quint caches its evaluator and Apalache under QUINT_HOME or ~/.quint. The first run may download those tools. The runner uses temporary homes and a local test relay. Never use a real invitation.

Add `--trust` when changing messaging, enrollment or pin handling. This also checks the separate six-step keys model and replays 400 histories of the trust code. Run `npm run typecheck` after TypeScript edits.

## Read the result

The private handoff check uses secureStep and authenticatedPairs. It must exhaust the state queue. The second run checks allRules with the original broader environment. The fixed-seed replay alternates 5,000 histories of each environment and adds three successful traces, including a retry. Only these extra traces use sampleJoin. A failed assertion, missing successful trace, missing tester or unfinished queue makes the run incomplete or failing. Read every TLC result with pstack /statechart when working with the generated TLA+ and its config. On a violation follow the shortest path. On a pass inspect the reachable chart. Quint source is not itself a TLA+ file.

The original failure was a request, person approval and publication while the inviter still had no peer pin. A missing acknowledgment could leave just one side protected. The regression test observes the pin file at publication, without needing a particular reply. The expected order is

```mermaid
stateDiagram-v2
  [*] --> Lookup: Send invitation ID
  Lookup --> Stopped: Either public key differs
  Lookup --> Waiting: Match fingerprint and seal request with proof
  Waiting --> Refused: Decline or expire
  Refused --> Lookup: Retry
  Waiting --> Approved: Decrypt, check proof and consume invite
  Approved --> Pinned: Save both peer keys on inviter
  Pinned --> Published: Release signed approval
  Published --> Joined: Verify fingerprint and signature, save inviter keys
  Published --> Refused: Reject invalid approval
```

An absent reply can stop a run at any prefix. The inviter may keep a valid pin even if the peer never finishes. Compare a failing trace with the actual operations below before classifying it. If the code permits it, retain a regression test and fix the code when authorized. If the abstraction omitted a guard, address or intermediate state, update both the model and replay, then rerun. Never accept fewer outcomes to hide a failure.

## Coverage

Sync commit `760853d72bbf1d55c1da52e2e2c7ad8edc08bf91`

| Source | What to check |
| --- | --- |
| spec/joining.qnt and spec/privacy.md | P-17 through P-22, P-24 and P-25, especially checksBeforeSending, saveInviterPin, publishApproval and authenticatedPairs |
| client/src/join.ts | fingerprint, inviterKeys, sealJoin, openJoin, proofOf, verify, approvable, approvedAgent, listedAgents, statementFor, signApproval, checkApproval and pinsOf must cover both components and one unambiguous signer |
| client/src/invites.ts | makeInvite, fetchInviter, ask, waitingOf, approveJoin, sendApproval and joinLocked must use local and authenticated addresses. Save pins before releasing approval or activating the new agent. An approval sent again must be the statement that the person approved |
| relay/src/directory.ts and test/relay.test.ts | inviteKeys, requestJoin, joinView and approvalIn must keep new keys and proof encrypted in waiting requests. Only the signed approval supplies the new public keys for registration |
| client/src/keys.ts and client/src/lib.ts | updatePinsLocked, enrollLocked and settleLocked must preserve pins and the approved address on retry |
| client/src/seal.ts and client/src/trust.ts | hpkeSeal, hpkeOpen, publicKeysOf, registration, sameKeys, decideSend and decideOpen. The independent spec/keys.qnt treats each pair as a single identity |
| test/join.test.ts and test/join-replay.test.ts | Check names, both key components, signed list and refusal reasons. Replay both sets of pins after each transition |
| test/harness.ts, test/lying-relay.ts and test/client.test.ts | The local proxy observes approval before forwarding to either Node or Workers. P-25 verifies each key independently and rejects plaintext. joinWith and P-24 exercise actual storage, registration, refusal of changed pairs and encrypted messages in both directions |
| test/trust-replay.test.ts | Compare post-pairing key decisions with the separate keys model |

Review `git diff 760853d72bbf1d55c1da52e2e2c7ad8edc08bf91 -- client/src relay/src spec test` when the runner warns or dependencies change. Check callers too. Move the sync commit forward only after confirming the correspondence, testing a broken variant in an isolated copy and rerunning the restored code. Update the runner’s file list when coverage changes. Use /maintain-formal-verification-skill to resync after unchecked edits.

For P-25, omit one key at a time from fingerprint in a scratch client. The client test must catch the extra request. In the model, compare only the signing key in inviterKeys and confirm checksBeforeSending fails. Restore the original code.

For a negative control in a scratch copy, move the inviter's updatePinsLocked call after the approval POST. P-24 must fail at publication. Separately omit the signer entry check in checkApproval. P-17 must reject the resulting behavior. For the model, allow publishApproval before saveInviterPin and confirm authenticatedPairs fails. Restore each change and repeat the normal run.

The client tests also cover upgrades on both computers, renamed inviters, cancellation and fixed ciphertext length. A locally recorded fingerprint requires encrypted pairing. Only a pre-upgrade invitation record can allow a legacy plaintext request. The joining client may poll a saved legacy request but must never send a plaintext request.

For negative controls, remove padding in sealJoin or ignore the locally saved fingerprint in waitingOf. Check that the length and plaintext replacement tests fail respectively. Restore the changes before running the skill again.

## Limits

Assume honest endpoints, a private authentic invitation, fresh keys, reliable local storage, unforgeable signatures and HMACs, ideal HPKE, and an ideal hash and fingerprint. The model excludes file migration, renames and padding. It checks the set of recipients that pass the fingerprint check. It conservatively permits proof replay. The replay tests check actual encryption and decryption. The relay can see the invitation ID, machine ID, device and agent names during setup. The relay may reorder, withhold or repeat messages or supply its own keys. One live invitation, one prior approval, two requests, three request IDs and fixed symbolic full addresses bound the pairing model. Honest and relay signing and encryption components vary separately. Names, wire parsing and storage order are also checked by tests. The proof covers the model. The TypeScript correspondence is sampled. The checks do not establish liveness, private key possession by a dishonest device, cryptographic implementation correctness, simultaneous enrollments, account recovery, later address changes or existing installations’ trust records.
