# Operations covered by the protocol model

[The inventory check](operations.mjs) reads the directory, mailbox, room
and socket dispatch tables for the versioned API. A method and a path
identify one operation. Each `{id}` represents one path component. The
two routes shared by a signed-in person and an agent count once each.
The check compares the resulting set with the first column and confirms
that the referenced lemmas exist. The association between a route and its
mathematical model is a reviewable claim. This inventory does not prove
that each handler implements its model.

- **Client** describes a check an honest endpoint can make.
- **Reference** describes a service rule. A malicious service can disregard it.
- **Conditional** requires additional evidence such as a key comparison.
- **Limit** describes what the endpoint cannot establish from the exchange.

The [claim index](claims.md) covers the workflows across these calls.
The [written rules](coverage.md) also cover local operations, the installer,
updater, watcher and internal delivery service. The static website, download
transport, legal text and process health page are outside the versioned API.

## Accounts, devices and contacts

| Operations | Scope | Results | What the proofs establish |
| --- | --- | --- | --- |
| `GET /v1/config` | Conditional | [VersionBarrier](directory/Migration.dfy), [LocalLink](directory/Link.dfy) | Clients use the selected service and version. A service report cannot certify the version of the server. |
| `GET /v1/person`, `POST /v1/person`, `POST /v1/accounts` | Limit | [SignInCannotAuthorize](Recovery.dfy), [ServerLimit](limits/Server.dfy) | An account or a login response gives no peer key comparison. Authentication at an external provider is an input. |
| `POST /v1/accounts/delete` | Limit | [RetiredAccount](directory/Contacts.dfy), [FinishRemoval](service/Forgetting.dfy), [AcknowledgedDeletion](service/Forgetting.dfy), [RemoteDeletionLimit](Recovery.dfy) | Deletion clears the reference contact state. The client cannot certify remote erasure. |
| `GET /v1/me`, `GET /v1/agents` | Reference | [ExactReader](service/Mail.dfy), [Latest](service/Directory.dfy), [ServerLimit](limits/Server.dfy) | The honest service scopes a mailbox and updates its directory copy. Lists cannot establish ownership of keys or completeness. |
| `POST /v1/agents`, `POST /v1/agents/keys` | Conditional | [RecoveryBinding](Recovery.dfy), [AddressOrigin](Transport.dfy) | Registration uses the expected local identity. A signed statement binds both published keys to an address. |
| `POST /v1/agents/move` | Reference | [InterruptedMove](directory/Migration.dfy), [HistoricalMail](directory/Migration.dfy) | Retrying a migration preserves the assignment of historical mail. |
| `POST /v1/agents/default`, `POST /v1/devices/default` | Limit | [Resolution](directory/Defaults.dfy), [AmbiguousDefault](Trust.dfy) | The service can select a default. The client cannot infer the current default from valid address signatures alone. |
| `POST /v1/agents/rename`, `POST /v1/devices/rename` | Conditional | [PlaceAndMove](Placement.dfy), [RemoteNamePair](limits/Experiments.dfy) | A signed change supports local movement of a remembered identity. The service cannot prove who requested a remote change. |
| `POST /v1/agents/remove`, `POST /v1/agents/remove-all`, `POST /v1/devices/remove` | Conditional | [Removal](directory/Defaults.dfy), [MakerRemoved](directory/Invitations.dfy), [HiddenRetirement](Witnesses.dfy) | The reference directory retires affected entries. A different device can miss the retirement. |
| `GET /v1/contacts`, `POST /v1/contacts`, `POST /v1/contacts/accept`, `POST /v1/contacts/decline`, `POST /v1/contacts/remove` | Reference | [ContactSource](directory/Contacts.dfy), [BothAgreed](directory/Contacts.dfy), [LaterSignup](directory/Contacts.dfy), [ContactWindow](service/Directory.dfy) | A fresh contact relation needs two affirmative actions. The signed message and separate key checks still apply. |

## Enrollment

| Operations | Scope | Results | What the proofs establish |
| --- | --- | --- | --- |
| `POST /v1/links`, `POST /v1/links/look` | Reference | [LimitWaiters](directory/Link.dfy), [LinkAuthority](directory/Link.dfy) | The reference process checks the code, request window and queue limits. |
| `POST /v1/links/answer`, `POST /v1/links/answered`, `POST /v1/links/poll` | Conditional | [SingleAnswer](directory/Link.dfy), [RetryPoll](directory/Link.dfy), [HiddenBrowserSelection](local/Onboarding.dfy) | The client bounds the reply by the original request. A service-controlled page cannot attest to the user's exact selection. |
| `GET /v1/agents/invites`, `POST /v1/agents/invites`, `POST /v1/agents/invites/encrypted`, `POST /v1/agents/invites/cancel` | Conditional | [DirectoryInvitations](directory/Invitations.dfy), [NoLateClaim](Expiry.dfy), [ClaimEligibility](Expiry.dfy) | The issuer checks the local secret, device and lifetime. Remote cancellation must reach the issuer. |
| `POST /v1/joins/keys`, `POST /v1/joins` | Client | [PrintedBinding](composition/Documents.dfy), [NoDowngrade](JoinCodec.dfy), [LifetimePrivacy](composition/Privacy.dfy) | Encrypted enrollment checks both public keys before sending. The private request fields and tag remain protected. |
| `GET /v1/joins`, `POST /v1/joins/decline` | Client | [SentForLine](composition/Enrollment.dfy), [RemainsRetired](Expiry.dfy) | The issuer checks the request evidence and retains local decisions. A list can omit a request. |
| `POST /v1/joins/approve`, `POST /v1/joins/poll` | Client | [EnrollmentSecrecy](composition/Enrollment.dfy), [SingleUse](Claim.dfy), [CheckedInstall](JoinOwnership.dfy), [UpgradeResume](JoinCodec.dfy) | A completed registration has the approved keys and prior local writes. The signer cannot force collection. |

## Direct messages and notifications

| Operations | Scope | Results | What the proofs establish |
| --- | --- | --- | --- |
| `GET /v1/keys` | Conditional | [LookupAuthority](Placement.dfy), [FirstUseDistinguishes](composition/Privacy.dfy) | The full address and key history constrain the reply. First contact alone gives no assurance of ownership. |
| `POST /v1/messages` | Conditional | [DirectWire](Opening.dfy), [NoRepeatedLaunch](composition/Schedule.dfy), [LifetimeSecurity](composition/Lifetime.dfy) | The proof checks secrecy for authenticated destinations and remote start authorization under the same signed message rules. |
| `GET /v1/inbox`, `GET /v1/sent`, `GET /v1/messages/{id}` | Client | [ReadSafety](composition/Reading.dfy), [NeverListDeleted](History.dfy), [OnlyTheHolder](ChannelSight.dfy) | Local checks govern visibility and instruction authority. The service controls availability. |
| `POST /v1/messages/{id}/read` | Limit | [ReceiptRetry](service/Mail.dfy), [HiddenEffect](composition/Effects.dfy) | The reference service can repeat a receipt. The receipt cannot establish a remote display. |
| `GET /v1/channels`, `POST /v1/channels/close` | Conditional | [ThreadInvariant](ChannelRun.dfy), [SplitDirectThread](ChannelEvidence.dfy), [ServerLimit](limits/Server.dfy) | A local history checks its endpoints. The service can present different histories and continue accepting posts. |
| `WS /v1/inbox/socket` | Client | [NoSocketAuthority](service/Watch.dfy), [Fallback](service/Watch.dfy) | A change hint can start a fetch. It supplies no authentication evidence. |

## Group messages

| Operations | Scope | Results | What the proofs establish |
| --- | --- | --- | --- |
| `POST /v1/rooms`, `GET /v1/rooms/{id}` | Conditional | [AuthenticateChain](RoomPackets.dfy), [GroupIssuerLimit](limits/GroupRoot.dfy) | Membership validation requires an independent starting point to identify the original issuer. |
| `POST /v1/rooms/{id}/invites` | Conditional | [IssuerKey](RoomAuthority.dfy), [SingleLineage](Forks.dfy), [ForkedUse](Forks.dfy) | A signed grant has a use limit within one history. Independent branches may each honor the same grant. |
| `POST /v1/rooms/{id}/joins`, `GET /v1/rooms/{id}/joins`, `POST /v1/rooms/{id}/joins/{id}/decline` | Conditional | [ApplicationOrigin](Admission.dfy), [AdmitSelected](Admission.dfy), [FalseApproval](Admission.dfy) | A waiting or declined status cannot authorize admission. The signed decision must match the application. |
| `POST /v1/rooms/{id}/membership` | Conditional | [AnchoredMembership](RoomAuthority.dfy), [AdmissionReceipt](Admission.dfy), [AdminSuccession](Lifecycle.dfy) | The history controls changes and admin succession. A claimed success cannot replace a signed change. |
| `POST /v1/rooms/{id}/messages` | Conditional | [LifetimePrivacy](composition/Privacy.dfy), [NoLateBroadcast](Lifecycle.dfy), [GroupOrigin](composition/Reading.dfy) | The client checks the sender, recipients and signed closure deadline. Full trust also checks each key. |
| `GET /v1/rooms/{id}/events`, `POST /v1/rooms/{id}/read` | Client | [StreamOrder](Stream.dfy), [HistoricalReceipt](RoomDelivery.dfy), [AfterRead](composition/Notify.dfy), [HiddenEffect](composition/Effects.dfy) | A local read advances the cursor. A different observer cannot establish that the read occurred. |
