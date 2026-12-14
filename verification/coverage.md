# Protocol security claims

This index uses the identifiers in [Privacy](../spec/privacy.md),
[Addresses](../spec/addresses.md) and [Scale](../spec/scale.md). A row describes the exact part checked.
A counterexample is a successful proof that a stronger claim fails. A relay
obligation is a server behavior that a hostile server can violate.

The [impossibility results](limits/README.md) give the observer, assumptions and different hidden outcomes for each group of server obligations.

## Privacy

| Rules | Client result | Limits |
| --- | --- | --- |
| P-1, P-2 | [NoDerivation](Knowledge.dfy) excludes recovery of honest private capabilities. Public data is available to the relay. [BothAgreed](directory/Contacts.dfy) checks contact authorization for an honest directory. | Key generation, key storage and authentic client distribution are trusted. A hostile directory can disclose public keys. |
| P-3, P-4 | [DirectWire](Opening.dfy) derives recipient key origin from a signed address and excludes plaintext recovery when the signing key is honest. [RoomKeys](Security.dfy) checks every recipient. [LifetimePrivacy](composition/Privacy.dfy) proves equality of relay test outcomes when only protected contents differ. | [FirstContact](Witnesses.dfy) exposes the payload when the person accepts a relay key. A recipient can copy plaintext. |
| P-5, P-6 | [PacketRefines](Transport.dfy), [RememberedDelivery](Opening.dfy) and [PayloadUnique](Boundary.dfy) check signature origin, labels, signer continuity and field boundaries. | A replay of an authentic packet is authentic. The theorem prevents relabelling. It does not promise exactly-once delivery. |
| P-7, P-8, P-9, P-10 | [PinChange and TrustedKeys](Pins.dfy), [PlaceAndMove](Placement.dfy) and [RefusalReason](HonestRouting.dfy) check displacement, comparison, first use and replacement. [CodeEquality](flows/DisplayCodes.dfy) checks the decimal projection. [SourceSendDecision](source.mjs) checks the client refusal branches. | Human code comparison, local sequence of decisions and normalized lookups are inputs. Old and new identity records must be parsed correctly. |
| P-11, P-12 | [LocalErasure](Trust.dfy) excludes subsequent action under the retired local generation. [HiddenRetirement](Witnesses.dfy) shows why the sender can still use an old key. | Suppression of pending traffic, delivery status and deletion by the relay are relay obligations. Physical erasure is outside the model. |
| P-13, P-16 | [CallerIsolation and HeldMessage](Boundary.dfy) restrict person-only history, dismissal and held display. [NeverListDeleted and OldSelfSend](History.dfy) check replay after omission and arbitrary waiting. The build reads the CLI guards. | This requires correct harness identification. [UnmarkedCallerLimit](History.dfy) shows why a program that supplies identical caller data is indistinguishable. A hostile relay can lie about read status. [Terminal and Quoted](local/Display.dfy) check control removal and line prefixing. UI rendering uses the operating system. |
| P-14 | [AddressOrigin](Transport.dfy) authenticates the two keys at the signed address. Placement checks statement age and the previous holder's move. [SourceRemoteRename](source.mjs) checks the local email, machine and full address before a signature. | [RemoteNamePair and FreshStatementPair](limits/Experiments.dfy) distinguish two gaps. The device cannot verify a remote rename request from the directory alone. A signed statement cannot establish that the relay returned the newest statement. |
| P-15 | [LegacyDisplay](Trust.dfy) and the source early returns restrict unsigned text to the legacy window and unknown identity. | Local upgrade time and clock are inputs. Unsigned text has no authenticated origin. |
| P-17, P-18, P-19 | [DeliveredJoinOrigin, DeliveredApprovalOrigin and ProofOrigin](Knowledge.dfy) derive origins of delivered evidence. [RouteBinding](JoinCodec.dfy) binds the route to encrypted request fields. | Requires the private handoff and an honest installer. A legacy request discloses its proof. |
| P-20, P-21 | [MutualAuthentication](Protocol.dfy), [PairedTransport](EndToEnd.dfy) and [EnrollmentSecrecy](composition/Enrollment.dfy) derive consent, the signed list, durable writes and confidentiality. [WireAgreement](wire/Pairing.dfy) binds the serialized request, roster and approval. The build checks the agent key-code requirement. | The human decision and how the agent obtained its comparison code are external. This proves approval of keys. Ownership of an email account requires independent evidence. |
| P-22 | [SingleUse](Claim.dfy) and [LockSafety](Locks.dfy) bound publication to one under competing writes. [ClaimEligibility and NoLateClaim](Expiry.dfy) enforce local time, device restriction, replacement, cancellation and permanent declined IDs within a setup. | [HiddenSendTime](Expiry.dfy) rules out distinguishing a hidden delay over a day on a longer invitation. [ShortLineBoundsAge](Expiry.dfy) gives a bound when the line lasts at most a day. A crash can prevent publication after consumption. |
| P-23 | [PayloadUnique](Boundary.dfy) separates client version, title and multiline body. The client tests exercise what the person and agent see. | [VersionProjection and NewestSeen](local/Display.dfy) separate the agent payload from the latest version in display order. A hidden update may be newer. |
| P-24, P-25 | [CompleteExample](EndToEnd.dfy) supplies both pairing variants. [NoDowngrade](JoinCodec.dfy) and the packet proof cover lookup, encrypted delivery, approval and the first paired message. | Length, traffic timing, and routing metadata are public. [UniqueDocument](wire/RoundTrip.dfy) and [PaddingDoesNotMerge](wire/Pairing.dfy) check normalized JSON and padding. The host string and number primitives, cryptographic implementations and OS entropy are trusted. |

## Addressing and authority

[Directory and browser enrollment](directory/README.md) defines the reference service and the endpoint guarantees separately.

| Rules | Client result | Limits |
| --- | --- | --- |
| A-1, A-2, A-3, A-4, A-5, A-6, A-7 | [AddressPolicy](Lifecycle.dfy) checks exact components. [AmbiguousDefault](Trust.dfy) supplies two valid answers to a shortened lookup. [Resolution, Addition, Removal and ChooseWithinScope](directory/Defaults.dfy) establish default behavior. [SentOnce](directory/Migration.dfy) freezes the recipient. | Global uniqueness, current defaults, their stability and remote authorization of default changes require an honest directory or independent evidence. |
| A-8, A-11, A-12, A-15 | [NameAlphabet and NameAvailable](local/Names.dfy) bound slugs and distinct suffixes. Registration retry binds the stored account, device, agent and machine in [RecoveryBinding](Recovery.dfy). | [AtomicReservation and CannotStealSlot](directory/Reservations.dfy) require an honest allocating service. Physical machine identity requires independent evidence. Identifier syntax cannot prohibit a sequence of letters with meaning to a reader. |
| A-9, A-10, A-16, A-17 | [UpgradeResume](JoinCodec.dfy) checks outstanding invitations. No authentication claim depends on a legacy server enforcing minimum versions. | [LegacyName, InterruptedMove, HistoricalMail and VersionBarrier](directory/Migration.dfy) check the reference migration and old-client refusal. A hostile relay can retain a different mapping. |
| A-13, A-18 | [PairedTransport](EndToEnd.dfy) checks authenticated device enrollment. [SignInCannotAuthorize](Recovery.dfy) shows that a login alone introduces no compared key. | A relay cannot attest to its own honesty. Browser login, identity-provider ownership and token issuance remain external. |
| A-14, A-21 | [ThreadEndpoints](ChannelRun.dfy), [OnlyTheHolder, ReaderOrOffer and ConcurrentMoves](ChannelSight.dfy), [Promotion](Channels.dfy) and [DeliveryOrigin](Stream.dfy) check each history, local ownership and ordering. [SplitDirectThread](ChannelEvidence.dfy) constructs conflicting replies. | Remote fan-out, assignment of fresh IDs, reports of unread messages and enforcement of direct-channel closure are relay obligations. |
| A-19, A-20 | [AgentAuthority](Boundary.dfy) checks explicit selection, anonymous and administrative commands. [NamesSeparate and Installation](local/Install.dfy) check the installed skill paths, plugin exceptions and verified copies. | The program markers, user command, trusted package and filesystem are inputs. A package checked only against its own server's hash has no independent issuer evidence. |
| A-22 | [RestartReset, ClearKeysBeforeReservations and NoInheritedGrant](Recovery.dfy) check deletion order and permission reset. [RemoteDeletionLimit](Recovery.dfy) constructs identical observations for a relay that retained a record and one that erased it. | [NoReenrollment](JoinOwnership.dfy) rejects outstanding join workers across reset, retries and newer enrollments. [FromReset and FinishReset](authority/Generation.dfy) excludes old writers after reset and replacement. Channel and session writers use a shared setup lock. Reset cannot certify remote erasure or remove backups. |
| A-23 | [OnlyAuthorizedDevice](authority/Acquisition.dfy), [ForeignStartNeedsConsent](authority/Provenance.dfy), [NoRelayAuthority](Lifecycle.dfy), [CannotReplay](Reservations.dfy), [NoRepeatedLaunch](composition/Schedule.dfy), [SourceRelease](authority/source.mjs) and [OnRelease, NoReplay and Schedules](authority/Execution.dfy) check origin, consent, freshness, replay retention and limits. | Actual process identity, PID liveness, available programs and folders, counter collection and process creation are external. |

## Group messaging

[AuthenticateChain](RoomPackets.dfy) checks signed transitions and grant origin.
[AdmitSelected, NoRelabel and SelfJoinOrigin](Admission.dfy) bind the request
ID, room, agent keys, role, seat and invitation key. The client checks the
deadline before signing. The receipt checks the agent in the signed roster.
An approval status alone supplies no membership. The client checks the room
and epoch of replies before it saves them. A matching reply cannot prove
that the service stored anything. [The local relay tests](../test/room-admission.test.ts)
cover both waiting and immediate replies, the signer address and altered IDs.
[AdminSuccession](Lifecycle.dfy) preserves an administrator in a nonempty
roster. [SeatUnique and RemoveOne](groups/Order.dfy) prove the ordering
of address and seat keys, the first eligible successor, and preservation
of both keys and the introduction record. [StreamOrder](Stream.dfy) checks increasing sequence numbers and epoch
order within an accepted batch. [NoLateBroadcast](Lifecycle.dfy) checks the
last signed closure deadline. [SameEmailAlone](Boundary.dfy) constructs a
roster whose address labels all match yet contains a foreign key. It is a
counterexample to deriving cryptographic ownership from the full-trust label
alone. It does not show a relay bypassing a signed membership transition.
[DirectInstruction and RoomInstruction](Instructions.dfy) require an explicit
grant and key evidence from a comparison, authenticated enrollment or this
computer. Direct messages must match the bound peer. Room messages must pass
for both the sending roster and the current roster. [The client tests](../test/verified-trust.test.ts)
check that matching email alone leaves full trust off, then compare the keys
and check the same messages again.
The room confidentiality theorem requires matched keys for every other member.
[HistoricalReceipt and RoomHold](RoomDelivery.dfy) bind the sender to the
seat at the message epoch and reject either disputed key. The inbox, read
command and app use the same check. [NoRollbackAtWake](Lifecycle.dfy)
requires extension of the locally accepted chain. [NoRepeatWake](groups/Positions.dfy)
covers changes of position after a read and [SupersededSilent](groups/Wake.dfy)
excludes earlier epochs. [SourceWake](groups/source.mjs) checks every branch
of the wake decision given the sender, mention and stage matches.
[BoundedTurns](groups/Wake.dfy) counts automatic turns under a serial schedule
between signed human events. It does not bound the number of attempts to notify
a program that never reads its mail.

[SingleLineage and ForkedUse](Forks.dfy) separate the bound for one
signed chain from a global bound. Both holders of the same one-use
invitation can sign a valid successor when they see the same predecessor.
The first holder sees identical evidence if the relay hides the second use.
[PolicyIsHidden](RoomDelivery.dfy) shows that a message does not identify
which policy the sender saw. The digest covers seats and key pairs.
An observer with the same message and its own chain cannot distinguish
two valid policies with that digest. Sending a digest of the entire epoch
or comparing checkpoints would give the reader additional evidence.

## Delivery service

[NoServiceAttestation](limits/Scale.dfy) supplies two possible internal
histories for each row with the same client observation. The following
reference-service results are conditional on the listed local behavior.
[The source checks](service/source.mjs) cover the queue guard, copy rule,
deadline constants, contact window, socket request, callback and fallback.

| Rule | Reference result | What the client cannot verify |
| --- | --- | --- |
| S-1 | [AllMail and SameAccount](service/Mail.dfy) preserve ownership and combine local copies. | A server may keep extra copies or omit them. |
| S-2 | [TwoMailboxes](service/Mail.dfy) confines changes to the two account rows. [RouteIsHint](service/Directory.dfy) bounds extra routing lookups. | Private service calls to other objects are invisible. |
| S-3 | [Latest and CopyRetry](service/Directory.dfy) keep the highest directory revision after any list of copies. | A service can return a stale copy or conceal a newer one. |
| S-4 | [ReadAfterWrite, WaitingForOwnCopy, OwnCopyDeadline and ContactWindow](service/Directory.dfy) check acknowledgements, rollback of a new agent, stale contacts and the shared retry deadline. | Completion assumes a truthful version comparison, uniqueness of a revision, a functioning timer and no token reuse. |
| S-5 | [RouteIsHint](service/Directory.dfy) requires a mailbox token check even on a cached or named route. | A dishonest endpoint can authorize a request itself. |
| S-6 | [Serial, FirstOnly, Deadline, SlotReuse and NeverRevive](service/Outbox.dfy) check the ordered queue and late replies. [Retry, ReceiptRetry and RepeatSchedule](service/Mail.dfy) check repeated effects. | A service can skip, replay or suppress work. A timeout cannot cancel remote execution. |
| S-7 | [EdgeChecks](service/Directory.dfy) checks the order of refusals given the parsed shape and scope. The reference state changes in one transaction. | Edge resource usage, physical atomicity and validation inside a remote process are outside the client's view. |
| S-8 | [RefusalTiming](service/Mail.dfy) distinguishes a refusal before acknowledgement from a later refusal and a lost answer. | A queued reply does not prove storage. A read receipt does not prove that anyone saw the message. |
| S-9 | [Isolation and ExactReader](service/Mail.dfy) preserve the account and agent scope. | Actual SQL isolation needs an honest engine and implementation. |
| S-10 | [Alarm](service/Watch.dfy) proves the next deadline from pending work and the oldest mail. | Actual scheduling, idle costs and host hibernation are physical effects. |
| S-11 | [The query tests](../test/relay-plans.test.ts) check plans and SQLite steps for representative operations. [NoServiceAttestation](limits/Scale.dfy) proves that identical responses permit a scan. | Query plans are host observations. There is no universal cost bound from protocol traffic. |
| S-12 | [OnlyChanges, NoLostHint, Fallback, Buffer, ClosedSocket and NoSocketAuthority](service/Watch.dfy) check the notification decision, client retry, buffer thresholds and the separation from authentication. | A service can omit or fabricate a notification. The host decoder and delivery of WebSocket events are external. |
