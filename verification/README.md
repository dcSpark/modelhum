# Modelhum protocol proofs

**Scope.** Dafny checks safety of an abstract client protocol against an active relay.
The core result is conditional on correct client checks and trusted endpoints. A separate
test compares selected decisions with the shipping TypeScript. A proof that every
production execution implements this model remains open.

## What to review first

1. Read [Enabled and Run](Protocol.dfy) for the exact client checks and the actions an honest endpoint may take.
2. Read [PacketStep](Transport.dfy) for incoming packet checks and the proof that a symbolic packet history gives a valid client history.
3. Read [Learn](Knowledge.dfy) for the relay's powers and [SafeStep and ModelhumSecurity](Security.dfy) for the conclusion.
4. Read [Witnesses](Witnesses.dfy) for reachable executions, including counterexamples.
5. Compare the checks with the [privacy rules](../spec/privacy.md) and [address rules](../spec/addresses.md).

For every finite execution of arbitrary length, every index in it, every natural number
and every finite relay computation, `ModelhumSecurity` proves the following.

- The event satisfies the corresponding `SafeStep` clause in its prefix.
- The computation cannot produce an honest private capability or an invitation secret.
- The computation cannot produce the protected payload for that index, even if it can
  use traffic from later in the execution. Protection covers an encrypted join, a
  direct send to a matched peer, or a broadcast to a roster where every other peer
  has matched keys. The atom represents the payload of one transmission.

`PairedMessage` derives the direct confidentiality condition from a completed pairing.
It covers replies to the signed list of the inviter's own agents and sends from the
inviter to the new device. A message need not arrive. An approved device need never
finish setup.

## Where the guarantees stop

| Verified example | Consequence |
| --- | --- |
| [FirstContact](Witnesses.dfy) | An opt-in first send to a relay-controlled key is readable with that key. The proof gives the exact decryption computation. |
| [HiddenRetirement](Witnesses.dfy) | A sender can still use a previously compared key after its owner retires it. The relay can withhold that fact. The modeled ciphertext stays secret. |
| [AmbiguousDefault](Trust.dfy) | Two distinct signed full addresses can both satisfy the same account or device lookup. An address signature alone cannot establish the current default. |
| [PairToLaunch](Witnesses.dfy) | Both pairing variants can finish. The new device can send a confidential request that the inviter accepts for launch. `PacketExample` supplies relay computations for those deliveries. |
| [RoomExample](Witnesses.dfy) | Two members can appear in a signed room that a client adopts and uses to broadcast. |

## Threat model

The relay can choose lookup answers, make its own keys, interleave sessions, lie about
accounts and tokens, and replay, reorder, delay, split or omit observations. No server
database invariant, fairness or delivery assumption appears in `Run`. A dropped packet
needs no event. A failed check has no successful action. The relay can present different
valid histories to machines that have no common later checkpoint.

- Assume an authentic private invitation handoff from the person to the intended device,
  honest out-of-band comparisons and approval of the displayed request. The person
  controls these inputs. A browser login by itself adds no comparison evidence.
- Assume authentic client software, honest local execution, durable local state without rollback,
  correct time and counter inputs, fresh independent keys and secrets, and no compromise
  of honest endpoints. A generation number labels two distinct key roles. Matching
  generation numbers have no implication that the signing and encryption bytes are equal.
- Model signatures and MACs as unforgeable for unknown keys, hashes and fingerprints
  as binding and preimage resistant, and a sealed box as authenticated encryption
  accessible to its listed key holders. This assumes unambiguous encodings, domain
  separation and correct library use. No primitive implementation is proved here.
- The relay knows public data, including public keys. `Public` abstracts metadata.
  `Learn` gives the relay every foreign private capability, arbitrary public encryption,
  signing with a known key, hashing, MACs, pairing, projection and decryption. Claims
  on signatures denote the typed signed content. They do not grant access to plaintext.
  `TagsIssued` checks MAC provenance even inside boxes the relay cannot open.
- Secrecy concerns fresh symbolic payloads. It gives no traffic analysis protection,
  unlinkability, forward secrecy after compromise, guarantee about copied or guessed
  application text, or assurance that a recipient keeps a message private.

## Proof and implementation coverage

| Area | Checked in Dafny | Abstraction or remaining work |
| --- | --- | --- |
| Device invitations, P-17 to P-22, P-24 and P-25 | [Pairing](Pairing.dfy), [Protocol](Protocol.dfy), [Knowledge](Knowledge.dfy) and [Lifecycle](Lifecycle.dfy) check both keys, request and approval origins, consent, pin-before-publication, single publication and the signed own-agent list. | [join.ts](../client/src/join.ts) and [invites.ts](../client/src/invites.ts) implement the actual cryptography and storage. The signed projection omits program and machine labels. The relay assigns the join ID. Expiry and decline are events. Legacy and encrypted runs represent distinct handoffs. Upgrade storage, concurrency, padding and parsing need refinement. |
| Addressing, trust and reset, P-4 to P-12 and P-14 to P-16 | [Trust](Trust.dfy) checks address scope, key continuity after verification, local erasure effects, and rollback of a stored room view. [Security](Security.dfy) checks display labels, hold and unsigned restrictions. | [trust.ts](../client/src/trust.ts) also merges pin sets, handles explicit replacements, allows re-comparison and processes older messages. The trace uses persistent blocks and abstracts those paths. `MayPlace` separately checks normalized send conditions. A reset retires one generation at a time. |
| Channels and remote sessions, A-21 and A-23 | [Channels](Channels.dfy) checks session visibility after filtering by channel and owner, peer continuity and promotion. [Lifecycle](Lifecycle.dfy) checks launch provenance. [Security](Security.dfy) checks mode, freshness, limits and duplicate launch IDs. | [channels.ts](../client/src/channels.ts) and [start-session.ts](../client/src/start-session.ts) also maintain files, choose sessions and spawn processes. Session zero denotes an absent ID. The model takes normalized facts as input and keeps launch IDs across crashes. It does not verify those files or determine the actual counters. |
| Rooms | [Rooms](Rooms.dfy), [Stream](Stream.dfy) and [Lifecycle](Lifecycle.dfy) check authorized membership changes, admin succession, grants, local view extension, event order, sender membership and notification restrictions. | [rooms.ts](../client/src/rooms.ts) and [room-client.ts](../client/src/room-client.ts) handle precise seat ordering and invite signatures. The model permits any eligible admin successor and abstracts invite possession. The last signed close sets the send deadline. History remains readable. The time in the proof is the time of the client check, independent of relay delivery time. Stream checks are a separate theorem on accepted batches. |
| Browser setup, defaults, account actions | Login alone cannot create a match. Account labels are untrusted. Only local retirement affects the key generation. | [link.ts](../client/src/link.ts), relay-side identity, billing, recovery, deletion, global names, quotas, token issuance and installer authenticity have no end-to-end proof here. A malicious relay can violate server-only guarantees. |

The authentication rules in `Enabled` work on typed events. They use earlier signing
or request events as the ideal verification condition. `SignatureOrigin`,
`DeliveredJoinOrigin` and `DeliveredApprovalOrigin` justify individual conditions for
symbolically constructed packets. [PacketSecurity](Transport.dfy) proves the same
safety result from a packet history. For approval, completion, direct display, remote
launch, room read and wake, the input is a relay computation over the prefix.
The proof derives the required prior actions from the authenticated terms. Other
steps, including roster validation and local inputs, still use `Enabled` directly.
There is no general wire-parser-to-trace refinement.
Several clauses of `SafeStep` directly audit a specified guard. Others require proof
across many actions, such as deriving recipient key origin from pairing and deriving
payload secrecy from those keys.

## Reproduce

Use Node 26, Python 3 and Dafny 4.11.0 on PATH. From the checkout root run

```sh
npm ci --ignore-scripts
bash verification/check.sh
```

The [workflow](../.github/workflows/dafny.yml) pins the archive checksum.
The script compiles and verifies all Dafny files together. It disallows assumption
statements and verifier attributes. [vectors.py](vectors.py) calls the compiled
Dafny policies. [replay.mjs](replay.mjs) compares 8,112 cases with the client,
including the real invitation fingerprint check. These comparisons are finite.
[mutations.py](mutations.py) weakens seven rules in temporary copies and requires
a failing proof in each case. The script also runs the join, trust, room-core and
sealing tests in an isolated home.

Run one proof during development with

```sh
cd verification
dafny verify --filter-symbol=PairedMessage *.dfy
```

Keep the project's Quint models and replay tests. To close the implementation gap,
first connect packet decoding and local state persistence to the transition relation.
Then prove that every accepted client action preserves that relation, including
upgrade, concurrent approval, crash recovery, key replacement and storage of closure deadlines.
Report any stronger identity or availability requirement separately with the
additional trust assumption it requires.
