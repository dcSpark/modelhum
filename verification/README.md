# Modelhum protocol proofs

**Scope.** Dafny checks safety of an abstract client protocol against an active relay.
The core result is conditional on correct client checks and trusted endpoints. The proof build translates selected TypeScript guards and tests additional client decisions. A proof that every
production execution implements this model remains open.

Start with [the combined execution](composition/README.md) and
[FiniteSecurity and LifetimeSecurity](composition/Lifetime.dfy). The proof relates a client
decision and its local evidence to a common packet history. See the
[operation index](operations.md) for the versioned API,
[rule index](claims.md) for each Quint and TLA+ claim,
[written rules](coverage.md) for the product requirements and
[impossibility proofs](limits/README.md) for observations that need
independent evidence.

**Direct channels.** [ThreadInvariant](ChannelRun.dfy) covers arbitrary
sequences of sends, lost replies, transfers and closure on one consistent
thread. [ChannelSight](ChannelSight.dfy) derives the available reader or
offer and what the session at each end can see. A session without an ID
shares a single end. A self-channel requires distinct session IDs. The build
reads the client visibility calculation and the conflict check inside the
channel writer. [ConcurrentMoves](ChannelSight.dfy) proves that two transfers
cannot give one session both ends, even if both callers started before either
write. The [process test](../test/channels.test.ts) pauses one transfer before
it obtains the file lock.

[ChannelJournal](ChannelJournal.dfy) follows the sending end across retries,
receipts, process stops and changes of session. The client records a session's
attempt before the network call and checks the current holder under the file
lock. The sending end can therefore recognize its own mail even if the service
delivers it without a receipt. A rejected or lost opening can leave an empty
local end. The attempt is evidence of a local decision, never of delivery. The
[regressions](../test/local-history.test.ts) discard the receipt after real
delivery on a temporary relay.

The confirmation flow treats permission as a local input. A command cannot
authenticate a person's decision. [ChannelEvidence](ChannelEvidence.dfy)
checks this limit, a working takeover after a lost response, and a split
history when two agents receive one direct invitation. In the latter case
the opener has given neither respondent a signed statement of exclusive
selection. A client can check its own binding. It cannot certify how many
other respondents received a success reply.

**Room views.** [Forks](Forks.dfy) constructs two accepted successors of
one signed membership after two agents receive the same invitation.
[RoomDelivery](RoomDelivery.dfy) models what the message signs. A receiver checks
the room, epoch and digest of addresses, seats and key pairs. The receiver can
have a different signed policy for that epoch. It can also read a message
from a prior epoch after the roster changes. The origin trace attached to each
signature serves as a proof witness. The receiver only sees the signed fields.

**Membership authority.** [AnchoredGroup](RoomLimits.dfy) starts with the
reader and peers whose keys it has independently checked. For any delivered
chain, every subsequent seat has genuine keys if the authorized administrators
follow the admission procedure and invitation secrets go only to honest
applicants. [ReviewDiscipline](RoomAuthority.dfy) requires an approved request
in the signing prefix when an administrator adds another agent. It is a
condition on honest client behavior. [ReviewedExample](RoomLimits.dfy) proves
the condition is achievable with two accounts. The proof checks the
applicant, grant, selected ID, role, room and time before the signature.
[IssuerKey](RoomAuthority.dfy) obtains the encryption key from the verified
roster. The grant itself carries only the issuer address and signing key.
A third member changes direct mode to mention mode. A policy change can
route to a coordinator or the next agent in a pipeline. A non-admin can
invite regular members under the open policy. In a two-party room a member
can close the room. Leaving does not change the deadline.

A group invitation alone does not authenticate the initial roster.
[UnanchoredRoot](RoomLimits.dfy) gives a self-signed first epoch and grant
for the same public invitation key. [GroupIssuerLimit](limits/GroupRoot.dfy)
compares identical observations with different key owners. Neither example
requires the relay to hold the invitation seed. This limit is distinct from
device enrollment, which includes an independent fingerprint in the line.

**Room notifications.** [The translator](groups/source.mjs) reads the control
flow of the client wake decision. [Wake](groups/Wake.dfy) checks the result
for every routing input and turn count. The model trusts the signed sender
flag for human input. It cannot determine who was at the keyboard.
[Positions](groups/Positions.dfy) checks messages across retries, reads,
interruptions and changes of membership. The client stores IDs and their
positions on this device for the current epoch. It discards the positions
when a later verified epoch replaces it. Earlier messages remain available
in history and with `inbox --all` without causing an automatic notification.
A first unseen position is still a relay claim. The read guarantee applies
while the seat and its local record persist, starting with IDs the client
has recorded.

**Remote launch.** [Execution](authority/Execution.dfy) checks reservation and
release separately, with consent changes, device replacement, restarts, time
and competing requests in between. A live reservation counts against both
limits. Only its owner can convert it to a recorded launch. The client checks
the local settings, signer and signed time again and records the launch before
it lets the waiting process run. A damaged record blocks a new launch.
[The translator](authority/source.mjs) reads the two decisions, checks the
gate and lock order, and checks that setup writers use an identity guard.

**Full trust.** [Instructions](Instructions.dfy) checks the authority to treat
a message as a request from the person. A shared email alone cannot grant
that authority. The client requires both keys to match the local record of a
comparison or authenticated enrollment. It checks every agent in both the
original and current room membership lists.
[ReadSafety](composition/Reading.dfy) connects the source decisions to
the accepted packet and to the local key history. The direct and room
examples allow every combination of a local grant and a completed comparison.
Only the combination with both can authorize an instruction.
The full-trust prompt requires a verified peer. On a read, its two keys
must also match the signer. Showing the prompt grants no authority.
For two sessions of one agent, a session can reselect its own end only.

**Single-use approval.** The previous client could replace a live config lock
after two minutes. [OldLiveOwnerTimeout](Reservations.dfy) retains the counterexample.
[LockSafety](Locks.dfy) checks the replacement under arbitrary acquisition, pause,
exit, cleanup and retry orders. Each successful acquisition publishes a fresh marker.
Only the owner or a process that found the owner dead can unlink that exact marker.
A delayed directory removal succeeds only when the directory is empty.
[The regression tests](../test/lock-ownership.test.ts) exercise live owners,
process death and competing recovery in private homes.
[SingleUse](Claim.dfy) composes the lock and storage transitions. A worker can
only commit an invitation it read while holding the lock. The proof derives
that the invitation is still available at commit. [A local relay test](../test/lock-pairing.test.ts)
starts four approvers for the same invitation and counts outbound approvals
before the relay can deduplicate them.

[Invitation lifetime](Expiry.dfy) proves that the relay can only shorten the
local deadline. The client computes the limit before it contacts the relay.
The claim uses the clock inside the lock. Answered IDs last until reset because
an untrusted service can reuse an ID after its own retention period. A named
line made by this version also restricts the device and replaces any prior
local line for that device. Older files lack that field and store only the
original reported deadline. A different machine cannot directly cancel an
offline issuer's secret. The issuer has to observe that cancellation.

A request on a long or perpetual line can be reported as more recent than
it is. The HMAC authenticates the route, program and keys. Its input has no
timestamp. [HiddenSendTime](Expiry.dfy) gives identical evidence with different
actual ages. The proof assumes that the clock cannot roll back and invitation
secrets are fresh. Expired secrets become ineligible on read and disappear
from the file on the next registry write.

This requires atomic local directory rename, non-replacement of nonempty directories,
exclusive creation, correct process-death detection and fresh marker names.
PID reuse can delay recovery. No shared filesystem across hosts, older writers
following the old timeout rule or external removal of live markers is covered.
A process killed during staging can leave an unpublished empty marker in a private
temporary directory. It holds no credentials and does not own the lock.

[Coverage by rule](coverage.md) lists every numbered privacy, address and scale rule. [The proof index](claims.md) links all Quint rules, the three stronger claims and the TLA+ invariants to their corresponding Dafny results and limits.

[The byte-level model](wire/README.md) supplies a parsing and field binding
proof for canonical client documents. [The directory model](directory/README.md)
separates compliant service transitions from checks that endpoints can perform.
[Observer bounds](limits/README.md) give the corresponding impossibilities.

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

[PrivateChoice and LifetimePrivacy](composition/Privacy.dfy) add a test for
distinguishing two possible contents. The test can compare the results
of arbitrary finite relay computations. It can choose the next comparison
based on each answer. For one protected transmission, all such tests give
the same result for either content. This uses fresh, private encryption
randomness and fixes public metadata and all other application behavior.
[The scope of this test](composition/README.md#guessing-the-content) explains
what the two executions have in common.

`PairedMessage` derives the direct confidentiality condition from a completed pairing.
It covers replies to the signed list of the inviter's own agents and sends from the
inviter to the new device. A message need not arrive. An approved device need never
finish setup.

[PairedTransport](EndToEnd.dfy) combines the symbolic packet history and the
lock and disk schedule for the same approved request. It derives both earlier
writes from successful publication and enrollment and proves secrecy for a
later paired send. `CompleteExample` constructs matching histories from an
empty state for each pairing variant.
[EnrollmentSecrecy](composition/Enrollment.dfy) derives the earlier packet
indices and links the two signed key records at installation to the request
and to the inviter's roster. It also proves the secrecy of a later paired
message and, on an encrypted invitation, of the request itself.

## Where the guarantees stop

[Limits of observation](limits/README.md) gives the two-run constructions,
the lower bound for any decision procedure and the infinite non-delivery
schedule. These results separate the effects the relay can hide from the
properties honest clients can enforce locally.
[HiddenEffect](composition/Effects.dfy) uses the combined execution itself
to show that a sender cannot always decide if the other machine completed
enrollment, released a remote start or read a direct or room message.

| Verified example | Consequence |
| --- | --- |
| [FirstContact](Witnesses.dfy) | An opt-in first send to a relay-controlled key is readable with that key. The proof gives the exact decryption computation. |
| [HiddenRetirement](Witnesses.dfy) | A sender can still use a previously compared key after its owner retires it. The relay can withhold that fact. The modeled ciphertext stays secret. |
| [AmbiguousDefault](Trust.dfy) | Two distinct signed full addresses can both satisfy the same account or device lookup. An address signature alone cannot establish the current default. |
| [PairToLaunch](Witnesses.dfy) | Both pairing variants can finish. The new device can send a confidential request that the inviter accepts for launch. `PacketExample` supplies relay computations for those deliveries. |
| [ApplicationExample](Admission.dfy) | A signed request from an external agent and a matching approval produce the requested seat. |
| [RoomExample](Witnesses.dfy) | Two members can appear in a signed room that a client adopts and uses to broadcast. |

## Setup and software updates

[Onboarding](local/Onboarding.dfy) follows file checks, program selection,
rejection, timeout, retry and later additions. The reference flow starts
with no prior install. It treats approval as the person's decision, assumes
the version barrier works and requires a skill provider for each program.
[HiddenBrowserSelection](local/Onboarding.dfy) proves why the client cannot
infer that decision from the polling reply alone. [MissingSkill](local/Onboarding.dfy)
shows where a plugin, existing copy or other provider is needed.

[Release](local/Release.dfy) checks update scheduling, including a preference
change or a second look between the first check and the lock. Turning updates
off prevents a new automatic start. It does not cancel a running installer.
[The source check](local/source.mjs) reads the two look intervals, translates
the scheduling guards, and checks the relative order of selected installer
statements on each platform. The update proof assumes the client runs the
intended installer. A successful exit and a version string cannot prove
installation of an authentic release. The bundle condition applies when a
bundle is required. A command-line-only installation needs no app.

## Names and comparisons

[PlaceAndMove](Placement.dfy) checks the simultaneous update of a new
occupant and the previous holder of an address. The previous holder must
have signed a different address. The decision cannot make either key's
time go backwards, transfer a comparison to another pair or clear a
mismatch. [SwappedNames](Placement.dfy) constructs a successful swap.
[RefusalReason](HonestRouting.dfy) checks ordinary progress with a current,
correct directory, no reused names, no removal, no mismatches, a matching
reply target and correctly normalized addresses. The first use of a key
still requires permission. Timestamps in these arguments are the instants
in the verified records. The trace projects out the initial issue time.

[The code proofs](flows/DisplayCodes.dfy) recover every one of the first
20 digest bytes from a 32-character fingerprint. They also establish exactly
when the 40 normalized comparison digits agree. The comparison uses ten
big-endian words reduced modulo 10000. [ProjectionLimit](flows/DisplayCodes.dfy)
gives different digest values with the same projection. This does not give
two real key pairs with the same fingerprint or code. The security claim
requires resistance to finding a second feasible pair for an observed code
or fingerprint, in addition to the ordinary hash assumption.

[Acquisition](authority/Acquisition.dfy) connects key comparisons and device
invitations to remote execution. With a secure handoff, verified requests
and a truthful comparison, a new remote start requires a device of the
person. Browser login introduces no compared key. The proof of an agent's
approval requires that the agent got the digits from the device it reached.
[Provenance](authority/Provenance.dfy) shows what the command can observe.
Digits alone cannot establish their source. The approving client therefore
omits its expected code from the listing, JSON and mismatch error for a
marked AI. Human terminal and app views keep the code. Simulations outside
the private-handoff model show why disclosure plus a mistaken human approval
would invalidate a stronger ownership claim. Also, a hidden remote
cancellation cannot be distinguished from an open request. The local mode
switch, registration, worker and validity checks still apply at launch.

## Mail delivery

The [reference service](service/) has separate checks for routing, directory copies,
per-account storage, the retry queue and socket watches. Its safety rules require an
honest service. [NoServiceAttestation](limits/Scale.dfy) pairs the same observation
with two different internal histories for each of the twelve service rules. No
client secrecy or authentication proof depends on service compliance.

[CopyBarrier and AcknowledgedDeletion](service/Forgetting.dfy) follow a
deleted account through late copy calls and repeated mailbox cleanup.
A call that timed out can still complete. The reference service waits for
each outstanding call before it removes the copy that permits writes.
Once those calls end, `FinishRemoval` proves a finite number of cleanup
batches suffices. The four counts cover messages, channel routes, room
references and queued deliveries. Notifications to peers can remain.
This argument relies on complete tracking of in-flight copies, atomic
writes and unique account IDs. It does not cover a host that loses track
of an outstanding call during a restart. A client cannot verify physical
deletion from a successful response.

The [queue tests](../test/outbox-identity.test.ts) reuse a SQLite row number for a
different mailbox with the same copy version. Both completion orders used to give
the original waiter an answer for the wrong operation. The relay now checks the
owner, target, number and serialized call when settling a reply. [SlotReuse](service/Outbox.dfy)
checks this case for all jobs. Two identical jobs have the same intended effect.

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
| Device invitations, P-17 to P-22, P-24 and P-25 | [Pairing](Pairing.dfy), [Protocol](Protocol.dfy), [Knowledge](Knowledge.dfy) and [Lifecycle](Lifecycle.dfy) check both keys, request and approval origins, consent, pin-before-publication, single publication and the signed own-agent list. | [join.ts](../client/src/join.ts) and [invites.ts](../client/src/invites.ts) implement the actual cryptography and storage. The HMAC covers the machine and program. The signed approval omits them. [JoinCodec](JoinCodec.dfy) checks the two projections, local legacy choice and resume. [Storage](Storage.dfy) models interleaved commit points. Relay-assigned IDs, local expiry and decline are inputs. Padding, parsing and the timing of actual disk operations remain outside the proof. |
| Addressing, trust and reset, P-4 to P-12 and P-14 to P-16 | [Trust](Trust.dfy) checks address scope, key continuity after verification, local erasure effects, and rollback of a stored room view. [Security](Security.dfy) checks display labels, hold and unsigned restrictions. [Opening](Opening.dfy) derives origin for a remembered key and for the sender’s copy, and secrecy for honest recipient signing keys with signed address statements. | [trust.ts](../client/src/trust.ts) also merges pin sets, handles explicit replacements, allows re-comparison and processes older messages. [Pins](Pins.dfy) checks an account-scoped map through displacement, later comparison and replacement. `SendWithBook` connects its trusted keys to confidentiality. The original trace retains persistent blocks. Actual map construction, malformed or duplicate disk entries and multi-file races remain separate. |
| Channels and remote sessions, A-21 and A-23 | [Channels](Channels.dfy) checks session visibility after filtering by channel and owner, peer continuity and promotion. [Lifecycle](Lifecycle.dfy) checks launch provenance. [Security](Security.dfy) checks mode, freshness, limits and duplicate launch IDs. | [channels.ts](../client/src/channels.ts) and [start-session.ts](../client/src/start-session.ts) also maintain files, choose sessions and spawn processes. Session zero denotes an absent ID. [Reservations](Reservations.dfy) checks that a repeated signed request cannot pass the age test after ordinary 24-hour pruning. It assumes a retained answer until pruning. Actual process liveness, failed launches and counter sampling remain external inputs. |
| Rooms | [Rooms](Rooms.dfy), [Stream](Stream.dfy) and [Lifecycle](Lifecycle.dfy) check authorized membership changes, admin succession, grants, local view extension, event order, sender membership and notification restrictions. | [rooms.ts](../client/src/rooms.ts) and [room-client.ts](../client/src/room-client.ts) handle precise seat ordering. [Admission](Admission.dfy) checks the applicant and invitation signatures, signed role, request ID, current deadline and seat receipt. A fresh grant key and private distribution to intended holders are necessary. The core permits any eligible successor. [Order](groups/Order.dfy) proves the exact first-seat choice and preservation of the other entries. The last signed close sets the send deadline. History remains readable. The time in the proof is the time of the client check, independent of relay delivery time. Stream checks are a separate theorem on accepted batches. |
| Browser setup, defaults, account actions | [Recovery](Recovery.dfy) checks restart of local file deletion, account and device checks on registration retry, and the limit on externally confirming relay deletion. Login alone cannot create a match. | [link.ts](../client/src/link.ts), relay-side identity, billing, recovery, deletion, global names, quotas, token issuance and installer authenticity have no end-to-end proof here. A malicious relay can violate server-only guarantees. |

The authentication rules in `Enabled` work on typed events. They use earlier signing
or request events as the ideal verification condition. `SignatureOrigin`,
`DeliveredJoinOrigin` and `DeliveredApprovalOrigin` justify individual conditions for
symbolically constructed packets. [PacketSecurity](Transport.dfy) proves the same
safety result from a packet history. For address lookup, send, approval, completion, direct display, remote
launch, room read and wake, the input is a relay computation over the prefix.
The proof derives the required prior actions from the authenticated terms. [RoomPackets](RoomPackets.dfy) also derives each accepted membership signature and each non-admin grant from relay computations. Other steps, including local inputs, use `Enabled` directly.
There is no general wire-parser-to-trace refinement.
Several clauses of `SafeStep` directly audit a specified guard. Others require proof
across many actions, such as deriving recipient key origin from pairing and deriving
payload secrecy from those keys.

## Source and storage boundary

[The TypeScript reader](source.mjs) uses the TypeScript syntax tree to produce
additional Dafny lemmas at build time. It translates logical operators, comparisons,
integer constants and early returns for the start decision. For selected expressions
in larger functions it maps exact calls, validated fields and shape tests to inputs.
Dafny checks the resulting formula for every value of those inputs. The dictionaries
and the reader are trusted. Some conditions have one atomic input and serve as
source change checks. Unsupported expressions in a selected guard fail the build.
The tool also checks the named calls and their await order in enrollment, the
signed envelope templates, request field projection, and HPKE input selection.
It cannot prove the runtime meaning of each mapped expression or of omitted code.

[Encoding](Encoding.dfy) proves that delimited field sequences have unique boundaries
when fields exclude the delimiter. It covers the newline framing of both envelope
versions and the colon between a room key and its wrap. The wire proof assumes
valid UTF-8, validated field syntax and canonical JSON. It does not prove the JS
parser, the cryptographic libraries or operating-system storage.

[Storage](Storage.dfy) considers arbitrary worker interleavings for a single
invitation. It distinguishes durable effects from a process that dies before its
next write. An upgrade preserves a pending request. A process stop after consuming
an invitation can leave it unusable without publishing an approval. Retry safety
does not imply successful recovery. Proofs are per generation and assume a working
exclusive update, atomic replacement, no physical rollback, and no use of a
retired generation after a reset. The client first replaces its configuration with a reset marker.
It removes that marker last. The next stateful command rechecks it while
holding the setup lock and completes the authorized local deletions without
repeating the remote operation. [FinishReset](authority/Generation.dfy)
and [RestartReset](Recovery.dfy) check interruption and retry with any
remaining subset of the files. [A process test](../test/put-away.test.ts)
stops the client after key retirement, then sets up a different account. [FromReset](authority/Generation.dfy) checks delayed writers and account
replacement for a fresh setup identity. It uses the same exclusion boundary
as the lock proof. The build checks the named setup paths extracted from the client. Reset removes the
launch records, including pending reservation IDs, after retiring the configuration.
It clears the grant for wider modes and preserves an explicit opt-out from remote
starts. Reset does not terminate running AI processes. Their records disappear,
so Modelhum can no longer stop them by channel ID. The proof covers the named
files only. It gives no assurance of erasing temporary copies or backups.

## Reproduce

Use Node 26, Python 3 and Dafny 4.11.0 on PATH. From the checkout root run

```sh
npm ci --ignore-scripts
bash verification/check.sh
```

The [workflow](../.github/workflows/dafny.yml) pins the archive checksum.
[The assembler](assemble.py) puts every proof into a single Dafny build. It disallows assumption
statements and verifier attributes. [vectors.py](vectors.py) calls the compiled
Dafny policies. [replay.mjs](replay.mjs) compares 8,624 cases with the client,
including the real invitation fingerprint check. These comparisons are finite.
[mutations.py](mutations.py) weakens eighteen model conditions, twenty TypeScript expressions and eight links between models in temporary inputs. It checks for the expected proof failures. The script runs the join, trust, room-core and sealing tests plus selected local-relay pairing, upgrade and room scenarios in isolated homes.

Run one proof during development with

```sh
cd verification
dafny verify --filter-symbol=PairedMessage *.dfy
```

The existing Quint models and their replay tests remain independent checks. Full
production refinement still requires a semantics for the remaining TypeScript, byte
decoders, lock and disk behavior, binders for all account and client entry points,
and a correspondence proof for every accepted path. Server-only identity,
availability, deletion and globally current defaults require independent evidence
or a stronger trust assumption. A malicious relay alone cannot supply it.
