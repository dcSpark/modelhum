# Protocol proof index

[Written rules](coverage.md) cover privacy, addressing and scale. The tables
below map the selected Quint properties and TLA+ invariants to Dafny results.
The examples that contradict stronger claims are part of the check.

- **Client** means a safety property of an honest endpoint in the [threat model](README.md).
- **Reference** requires the stated service or workflow to follow its rules.
- **Conditional** needs the stated extra input or a restriction on the flow.
- **Limit** identifies an observation the client cannot establish.
- **Counterexample** is a checked witness against a stronger claim.

[The index check](claims.py) reads the rule lists and confirms that each
linked lemma is in the proof build. This check detects missing rows and
broken links. The correspondence between the specification languages is
a human review, separate from Dafny verification.

## [addresses.qnt](../spec/addresses.qnt)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `oneAgentPerAddress` | Reference | [Resolution](directory/Defaults.dfy), [FullAddress](directory/Defaults.dfy), [ServerLimit](limits/Server.dfy) | A unique directory returns at most one agent. A client cannot count hidden owners. |
| `everyAgentHasItsAddress` | Reference | [FullAddress](directory/Defaults.dfy) | Each complete address resolves to the corresponding slot. |
| `bareAddressReachesAnAgent` | Reference | [Resolution](directory/Defaults.dfy), [Removal](directory/Defaults.dfy), [AmbiguousDefault](Trust.dfy) | Selection uses a live default or the oldest agent. A reply cannot establish which default is current. |
| `deviceAddressReachesItsDevice` | Reference | [Resolution](directory/Defaults.dfy), [ChooseWithinScope](directory/Defaults.dfy), [AddressPolicy](Lifecycle.dfy) | Device selection stays within the requested device. The client checks that scope. |
| `addingChangesNoAddress` | Reference | [Addition](directory/Defaults.dfy), [ServerLimit](limits/Server.dfy) | A fresh rank preserves existing answers. The service can still report another default. |
| `withinTheLimit` | Reference | [AtomicReservation](directory/Reservations.dfy), [ServerLimit](limits/Server.dfy) | The ten slots count both agents and promises. The actual server count is hidden. |
| `oldAddressesWorkAtFirst` | Reference | [LegacyName](directory/Migration.dfy) | The original two-part address resolves on its single-agent device. |
| `oldAgentsAreAlone` | Reference | [LegacyName](directory/Migration.dfy), [Fits](directory/Reservations.dfy), [Migration](directory/Migration.dfy) | Legacy slots cannot share a device until they move. |
| `aDeviceIsOneMachine` | Reference | [Fits](directory/Reservations.dfy), [CannotStealSlot](directory/Reservations.dfy), [ServerLimit](limits/Server.dfy) | Known machine identifiers agree within a device. They do not establish physical identity. |
| `approvedWhatWasShown` | Reference | [AtomicReservation](directory/Reservations.dfy), [LinkAuthority](directory/Link.dfy), [HiddenBrowserSelection](local/Onboarding.dfy) | The reservation uses the displayed address. A service-operated page cannot attest to the person’s selection. |
| `approvedCanBeCollected` | Reference | [ReservedSpace](directory/Reservations.dfy), [CollectExactlyShown](directory/Reservations.dfy), [NoEventualDelivery](limits/Bounds.dfy) | A live reservation still fits. Delivery can stop indefinitely. |
| `invitesHaveTheirMakers` | Reference | [DirectoryInvitations](directory/Invitations.dfy), [MakerRemoved](directory/Invitations.dfy) | Removing the agent removes its outstanding invitations. |
| `joinsHaveTheirCodes` | Reference | [DirectoryInvitations](directory/Invitations.dfy), [ReplaceCancelsWaiting](directory/Invitations.dfy) | Removing or replacing an invitation cancels requests on the original code. |

## [channels.qnt](../spec/channels.qnt)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `onlyTheEndsSee` | Client | [OnlyTheHolder](ChannelSight.dfy), [SessionIsolation](Channels.dfy) | A session needs a local end. An unmarked end is shared as specified. |
| `neverItsOwn` | Client | [OnlyTheHolder](ChannelSight.dfy), [PostedStillMine](ChannelJournal.dfy) | A send from one end remains attributed to that end after a missing receipt. |
| `everyMessageHasAReader` | Conditional | [ReaderOrOffer](ChannelSight.dfy), [NoEventualDelivery](limits/Bounds.dfy) | There is a possible holder or offer in a consistent thread. This gives no delivery or online guarantee. |
| `aSessionsMessageIsOnAnEndOfItsAgent` | Client | [ThreadEndpoints](ChannelRun.dfy), [AttributionStep](ChannelJournal.dfy) | A session send records the port of its agent. |
| `everyEndHasAMessage` | Reference | [ThreadInvariant](ChannelRun.dfy) | A joined end has at least one message in the thread log. An opener can wait. |
| `twoEndsTwoSessions` | Client | [ThreadInvariant](ChannelRun.dfy), [ConcurrentMoves](ChannelSight.dfy), [PreserveDistinctSessions](ChannelSight.dfy) | Two ports for the same signing key require distinct session IDs. Each local reassignment preserves separation. |
| `threadKeptToTwoAgents` | Limit | [ThreadEndpoints](ChannelRun.dfy), [SplitDirectThread](ChannelEvidence.dfy), [ServerLimit](limits/Server.dfy) | Two agents per consistent thread. Separate success replies can give different first peers for the same public thread. |

## [joining.qnt](../spec/joining.qnt)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `checksBeforeSending` | Client | [NoDowngrade](JoinCodec.dfy), [RouteBinding](JoinCodec.dfy), [FingerprintEquality](flows/DisplayCodes.dfy) | A current invitation requires both keys before an encrypted request. The displayed fingerprint binds the full 20-byte prefix. |
| `authenticatedPairs` | Conditional | [EnrollmentAgreement](composition/Enrollment.dfy), [MutualAuthentication](Protocol.dfy), [PairedTransport](EndToEnd.dfy), [WireAgreement](wire/Pairing.dfy), [ProtocolSecurity](composition/Packet.dfy) | The private handoff, trusted signers, fresh keys and binding fingerprints authenticate both key pairs. |
| `joinedOnlyByTheLinesMachine` | Client | [DeliveredApprovalOrigin](Knowledge.dfy), [CheckedInstall](JoinOwnership.dfy), [MutualAuthentication](Protocol.dfy) | Completion requires an approval for the saved request signed by the invitation’s key. |
| `approvedOnlyTheLineHolder` | Conditional | [ProofOrigin](Knowledge.dfy), [DeliveredJoinOrigin](Knowledge.dfy), [PinOrigin](Protocol.dfy) | An authentic request originates with a line holder. This does not identify a person if the line was disclosed. |
| `secretNeverReachesTheRelay` | Client | [NoDerivation](Knowledge.dfy), [PacketSecurity](Transport.dfy) | No relay computation derives the line secret in the private-handoff model. |
| `pinsAreTheLinesWord` | Client | [MutualAuthentication](Protocol.dfy), [WireAgreement](wire/Pairing.dfy), [PairedMessage](Security.dfy) | The signed approval binds the own-agent list and both public keys of each listed agent. |
| `joinedOnlyOnThePersonsApprove` | Conditional | [MutualAuthentication](Protocol.dfy), [PinOrigin](Protocol.dfy), [ApprovalReach](authority/Acquisition.dfy) | The matching local consent precedes publication. Human intent and independent code collection are trusted inputs. |
| `declinedOrRanOutNeverJoins` | Conditional | [NoLateClaim](Expiry.dfy), [ApprovalOnce](Lifecycle.dfy), [HiddenSendTime](Expiry.dfy) | A declined ID or expired local line blocks a new claim. The service can conceal request age, or deliver an earlier approval late. |
| `relayNeverJoins` | Counterexample | [DisclosedLine](authority/Provenance.dfy), [UnauthorizedSource](authority/Provenance.dfy) | A second holder of a disclosed line can be approved by a person. That holder is outside the secure handoff. |

## [keys.qnt](../spec/keys.qnt)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `pinsAreOfOneKind` | Client | [PinHistorySafe](Pins.dfy), [PlaceAndMove](Placement.dfy) | The pin map is unique by key pair within an account. Only one placed pair occupies an address. |
| `relayCannotCutInLater` | Client | [FirstUseRisk](HonestRouting.dfy), [OccupiedAddress](Placement.dfy) | A previously occupied full address cannot accept a new key without evidence of departure or an independent replacement decision. |
| `sentOnlyToTheAddressAsked` | Client | [LookupAuthority](Placement.dfy), [AddressOrigin](Transport.dfy), [AddressAgreement](wire/Message.dfy) | The signed full address matches the requested prefix. A short name does not identify the current default. |
| `forgeryNeedsTheRelaysKeys` | Client | [OnlyForeignKeyCanImpersonate](HonestRouting.dfy), [RememberedDelivery](Opening.dfy), [PacketSecurity](Transport.dfy) | An unknown origin cannot produce a signature under an honest key. Legacy unsigned display is limited by the identity and upgrade window. |
| `comparedCodesShutTheRelayOut` | Conditional | [SendWithBook](Pins.dfy), [OldSignature](HonestRouting.dfy), [MismatchSurvives](Pins.dfy) | Matched keys protect payloads and signer identity when the comparison is independent and binding. |
| `comparingFindsARelayInTheMiddle` | Conditional | [OneComparison](HonestRouting.dfy), [MismatchIdentifiesDifferentKeys](HonestRouting.dfy), [ProjectionLimit](flows/DisplayCodes.dfy) | Different codes imply different pairs. Checking one device cannot eliminate every other possible owner. |
| `refusedOnlyForAReason` | Conditional | [RefusalReason](HonestRouting.dfy), [FollowHonestRename](HonestRouting.dfy) | A correct current answer with no reuse, mismatch, replacement or removal leaves only first-use permission to obtain. |
| `rememberedKeysStillOpen` | Conditional | [RememberedOpens](HonestRouting.dfy), [OldSignature](HonestRouting.dfy) | A correctly labelled, decryptable message from a remembered signer still opens unless that key is blocked. |
| `relayNeverReadsOrForges` | Counterexample | [FirstContact](Witnesses.dfy), [FirstUseDistinguishes](composition/Privacy.dfy), [FirstUsePair](limits/Experiments.dfy) | An unchecked first send may go to a service-owned key. |

## [rooms.qnt](../spec/rooms.qnt)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `chainAlwaysValid` | Client | [AuthenticateChain](RoomPackets.dfy), [Membership](Security.dfy) | Each delivered change checks its predecessor, authorization and signature in the normalized chain. |
| `relayNeverAdmitsMember` | Conditional | [AnchoredGroup](RoomLimits.dfy), [UnanchoredRoot](RoomLimits.dfy), [GroupIssuerLimit](limits/GroupRoot.dfy) | A checked initial roster and reviewed admissions preserve key origin. A first group invitation alone cannot establish the issuer’s identity. |
| `fullTrustOnlyOwnEmail` | Client | [AuthenticatedRoster](Instructions.dfy), [GroupOrigin](composition/Reading.dfy), [RoomInstruction](Instructions.dfy) | All members at send and read must match the local account and have compared keys to carry instructions. |
| `adminAlwaysExistsWhileNonEmpty` | Client | [AdminSuccession](Lifecycle.dfy), [RemoveOne](groups/Order.dfy) | A nonempty membership retains an administrator. The ordered seat calculation supplies the successor. |
| `noDirectModeAtThreeOrMore` | Client | [Membership](Security.dfy), [MentionPath](RoomLimits.dfy) | Direct mode has at most two seats. A third seat changes that mode to mention. |
| `turnLimitStopsAutoWake` | Client | [Notification](groups/Wake.dfy), [BoundedTurns](groups/Wake.dfy) | Automatic wake consumes the available turns. A human post can reset them. |
| `senderNeverWakes` | Client | [Notification](groups/Wake.dfy), [PacketSecurity](Transport.dfy) | The author’s own seat cannot wake for the post. |
| `promotionMatchesVerifiedPeers` | Conditional | [Promotion](Channels.dfy), [ChannelPeer](Channels.dfy) | Promotion preserves the two previously bound peers. The initial binding must be authentic. |
| `watermarkNeverRegresses` | Client | [PositionStep](groups/Positions.dfy), [Retention](groups/Positions.dfy), [NoRollbackAtWake](Lifecycle.dfy) | The stored local position is monotone across processed epochs within one setup. |
| `supersededEpochNeverWakes` | Client | [SupersededSilent](groups/Wake.dfy), [NoRepeatWake](groups/Positions.dfy), [AfterRead](composition/Notify.dfy) | Old posts can remain in history while the watcher suppresses stale notifications. |
| `activeInviteIssuerIsMember` | Conditional | [EligibleIssuer](RoomAuthority.dfy), [IssuerKey](RoomAuthority.dfy), [NonAdminInvitation](RoomLimits.dfy) | A valid issuer must be a member. Admin-only issuance requires the admin policy. Open policy permits a member to invite a regular member. |
| `inviteAutoEmailMatchesIssuer` | Client | [IssuerKey](RoomAuthority.dfy), [SelfJoinAuthority](RoomAuthority.dfy) | A nonempty automatic admission account must agree with the signed issuer account. |

## [start-session.qnt](../spec/start-session.qnt)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `onlyComparedKeysStart` | Client | [OnRelease](authority/Execution.dfy), [ExecutionOrigin](composition/Launch.dfy), [NoRelayAuthority](Lifecycle.dfy) | Launch requires a matched sending pair and an authentic request. |
| `nothingStartsWhileOff` | Client | [OnRelease](authority/Execution.dfy), [OldGate](authority/Execution.dfy) | An explicit local opt-out blocks release of the waiting worker. |
| `onlyThePersonsOtherDevicesStart` | Conditional | [OnlyAuthorizedDevice](authority/Acquisition.dfy), [OnRelease](authority/Execution.dfy) | A remote start checks the account and a different device. Physical ownership needs the trusted transfer or comparison. |
| `onlyAFreshRequestStarts` | Client | [OnRelease](authority/Execution.dfy) | The signed time and release time differ by at most five minutes. |
| `aRequestStartsOnce` | Client | [NoRepeatedLaunch](composition/Schedule.dfy), [NoReplay](authority/Execution.dfy), [CannotReplay](Reservations.dfy) | Replaying the same signed request cannot release another worker under durable state and the clock assumptions. |
| `aModeOnlyWhereThePersonAllowedIt` | Conditional | [OnlyAuthorizedDevice](authority/Acquisition.dfy), [AcquireStep](authority/Acquisition.dfy) | Wider modes require an explicit local human grant and a trustworthy caller marker. |
| `withinTheLimits` | Client | [Schedules](authority/Execution.dfy), [OnRelease](authority/Execution.dfy) | One setup counts outstanding reservations toward the limits of three concurrent sessions and ten starts per hour. |
| `signInAloneGivesNoTrust` | Client | [LoginCannotCompare](Trust.dfy), [AcquireStep](authority/Acquisition.dfy) | A login or directory report introduces no comparison. |
| `anAiApprovesOnlyAComputerItReached` | Conditional | [ApprovalReach](authority/Acquisition.dfy), [SourceOfDigits](authority/Provenance.dfy) | The code must come from the computer the agent reached. Identical digits carry no proof of the channel that supplied them. |
| `onlyYouStartWhileTheLineIsSecret` | Conditional | [OnlyAuthorizedDevice](authority/Acquisition.dfy), [ForeignStartNeedsConsent](authority/Provenance.dfy) | Under an independent comparison and private handoff, the requester holds a key of the person. |
| `onlyYouEverStart` | Counterexample | [DisclosedLine](authority/Provenance.dfy) | A person can mistakenly approve another holder after the line has been disclosed. |

## [Channel.tla](../spec/flows/channel/Channel.tla)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `NothingSentWithoutYes` | Conditional | [ThreadEndpoints](ChannelRun.dfy), [PermissionOrigin](ChannelRun.dfy), [MissingHumanDecision](ChannelEvidence.dfy) | The confirmation flow records a local grant. A message command alone cannot establish what the person said. |
| `NeverToldOfItsOwn` | Client | [OnlyTheHolder](ChannelSight.dfy), [PostedStillMine](ChannelJournal.dfy) | The sending port does not receive its own message. |
| `OnlyTheTwoEnds` | Client | [DirectOrigin](composition/Reading.dfy), [OnlyTheHolder](ChannelSight.dfy), [ThreadInvariant](ChannelRun.dfy) | The two ends determine who can see the local message. |
| `ANewSessionCanTakeOver` | Client | [Takeover](ChannelSight.dfy), [ResumedSession](ChannelEvidence.dfy), [ConcurrentMoves](ChannelSight.dfy) | Selecting an end preserves its mail and moves the holder. A concurrent conflict is refused. |

## [GroupChannel.tla](../spec/flows/group-channel/GroupChannel.tla)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `NoColleagueWithoutApprove` | Conditional | [AnchoredMembership](RoomAuthority.dfy), [ReviewedJoin](RoomAuthority.dfy), [ReviewedExample](RoomLimits.dfy) | Admitting another account under the checked roster requires the reviewed administrator path. |
| `FullTrustNeverWithColleague` | Client | [GroupOrigin](composition/Reading.dfy), [RoomInstruction](Instructions.dfy), [NoFirstUseAuthority](Instructions.dfy) | A roster containing another account cannot carry full-trust instructions. |
| `UnmentionedNeverWakesAtThree` | Conditional | [MentionPath](RoomLimits.dfy), [DifferentModes](RoomLimits.dfy) | The third seat changes direct mode to mention. Explicit coordinator and pipeline settings can route unmentioned posts. |
| `TurnCapPausesAutoWakes` | Client | [BoundedTurns](groups/Wake.dfy), [Notification](groups/Wake.dfy) | Zero remaining turns block further automatic wakes until human input. |
| `LeaveNeverClosesChannel` | Conditional | [LeaveMaintainsDeadline](RoomLimits.dfy), [TrustedRosterStep](RoomAuthority.dfy), [TwoPartyClose](RoomLimits.dfy) | Leaving preserves the close deadline. Only admins can close at three or more seats. The client allows either member at two. |

## [Joining.tla](../spec/flows/joining/Joining.tla)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `JoinedOnlyAfterYourApprove` | Conditional | [MutualAuthentication](Protocol.dfy), [PublicationOrder](EndToEnd.dfy) | Consent for this request precedes publication. The person’s intent is a local input. |
| `AMismatchIsNeverApproved` | Client | [DeliveredJoinOrigin](Knowledge.dfy), [RequestOrigin](Protocol.dfy), [ApprovalReach](authority/Acquisition.dfy) | A request must prove possession of the line and match any supplied code. |
| `JoinedOnlyByTheLinesComputer` | Client | [DeliveredApprovalOrigin](Knowledge.dfy), [CheckedInstall](JoinOwnership.dfy) | The signer and both saved keys match the request and line. |
| `NoOrRunOutNeverJoins` | Conditional | [ClaimEligibility](Expiry.dfy), [NoLateClaim](Expiry.dfy), [HiddenSendTime](Expiry.dfy) | Locally recorded refusal or expiry blocks a new authorization. A hidden queue timestamp is not trustworthy. |

## [Message.tla](../spec/flows/message/Message.tla)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `NothingSentWithoutYes` | Conditional | [PermissionOrigin](ChannelRun.dfy), [MissingHumanDecision](ChannelEvidence.dfy) | Each send in this confirmation flow requires a local yes. The protocol cannot authenticate speech outside the command. |
| `NoSessionReadsItBeforeThePaste` | Client | [NoSessionBeforePaste](ChannelSight.dfy) | Without a recipient end the viewer only gets an offer. |
| `OnlyTheSessionThatTookTheLineSeesIt` | Conditional | [MarkedRecipient](ChannelSight.dfy), [OnlyTheHolder](ChannelSight.dfy) | A nonzero session ID selects the holder. Programs without session IDs share one end. |
| `OnlyTheSendingSessionHearsTheAnswer` | Conditional | [MarkedRecipient](ChannelSight.dfy), [Takeover](ChannelSight.dfy) | Replies go to the current marked holder of the opposite end. A takeover changes that holder. |

## [Onboarding.tla](../spec/flows/onboarding/Onboarding.tla)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `NothingFromAFailedCheck` | Client | [OnboardingSafety](local/Onboarding.dfy), [SetupProgress](local/Onboarding.dfy), [Installation](local/Install.dfy) | Failed file checks install no skills in a fresh setup. |
| `AgentOnlyWithYourYes` | Reference | [ApprovalSource](local/Onboarding.dfy), [HiddenBrowserSelection](local/Onboarding.dfy) | An honest approval page records the selected agents. A malicious page can report another choice. |
| `EveryAgentKnowsModelhum` | Conditional | [OnboardingSafety](local/Onboarding.dfy), [Installation](local/Install.dfy), [MissingSkill](local/Onboarding.dfy) | Every selected program needs an available skill provider. A missing copy or an external plugin requires a separate check. |
| `NothingOnAnOlderRelay` | Reference | [OnboardingSafety](local/Onboarding.dfy), [VersionBarrier](directory/Migration.dfy), [ServerLimit](limits/Server.dfy) | A compliant old-protocol service blocks enrollment. A client cannot certify the service version. |

## [Updating.tla](../spec/flows/updating/Updating.tla)

| Rule | Scope | Proofs | Result and boundary |
| --- | --- | --- | --- |
| `OffMeansOff` | Client | [OffAtCommit](local/Release.dfy), [InstallerFlow](local/Release.dfy) | Disabled automatic updates prevent a new background start. They do not cancel a running installer. |
| `AskedOnlyWhenOff` | Reference | [InstallerFlow](local/Release.dfy) | In the specified cutoff path the manual-update notice requires automatic updates to be off. |
| `TheNewAppIsThereFirst` | Conditional | [UpdateStep](local/Install.dfy), [InstallerFlow](local/Release.dfy), [UpgradeAfterFailure](local/Release.dfy) | For updates with a bundle, the app installation stage precedes client replacement under the installer contract. |
| `ToldOnlyOfARealUpdate` | Conditional | [InstallerFlow](local/Release.dfy), [UntrustedInstaller](local/Release.dfy), [MissingReleaseAuthority](local/Install.dfy) | The model announces a completed replacement. The installer and the release source must be trustworthy. |
