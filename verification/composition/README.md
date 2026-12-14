# Combined execution

[FiniteSecurity and LifetimeSecurity](Lifetime.dfy) apply to every step
of a finite or infinite execution and to every finite symbolic computation
of the relay. The relay can use traffic from later in the execution.

An execution has an event at each position, a relay computation for that
event, and the relevant evidence from the client. Examples of local
evidence are an approval journal, the current channel ends, the device's
start policy and a room cursor. The relay gets no access to this evidence.
The client does not require the service to be honest.

## From an observed decision to a trace

1. [Documents](Documents.dfy) checks the two key lengths and the comparison
   of displayed fingerprints. It uses equality of authenticated byte strings
   to recover the same normalized fields for each join request, approval,
   direct envelope and group post. A digest assumption is restricted to
   the actual candidate and the intended pair.
2. [Enrollment](Enrollment.dfy) follows a successful installation back to
   its publication, the inviter's checks and the original request. It links
   both of the newcomer's public keys, the device, the agent and the invitation
   across the request and approval. The signed list contains the inviter's
   keys. Every listed address and pair comes from the approving machine.
   For an encrypted request, the lookup and the approval use the same
   inviter keys. [EnrolledDevice](Witness.dfy) instantiates both formats.
3. [Launch](Launch.dfy) takes a release decision from the watcher generated
   from TypeScript. It derives the trace condition for a launch, including
   the exact destination and worker, compared keys, the mode grant, clock,
   prior requests and capacity. It also rules out a second release of the
   request after arbitrary subsequent operations.
4. [Notify](Notify.dfy) reads the client's wake decision. It maps seats,
   roles, turn counts, controls and recipient selection to a trace event.
   An accepted notification belongs to the current epoch. After the local
   read, a replay cannot make this seat eligible again in that lifetime.
5. [Reading](Reading.dfy) uses the client's direct and group trust checks
   on the authenticated message. For an instruction, the check establishes
   an earlier send, the local grant and a comparison for the exact sender.
   In a room it also establishes the keys in both membership lists. The
   [direct](ReadExample.dfy) and [group](RoomExample.dfy) examples exercise
   a read with and without the grant, and with and without a comparison.
6. [Packet](Packet.dfy) proves that every accepted step satisfies the packet
   semantics. The result gives trace safety, protection of private keys
   and invitation secrets, and confidentiality of protected payloads. It
   also derives the two durable pairing writes and the channel, routing
   and launch conditions in `Qualified`.
7. [Schedule](Schedule.dfy) connects each launch to the earlier launches at
   the same destination keys. It derives the sender's authorization from
   local comparisons and completed enrollment steps. Between snapshots,
   the watcher can take any sequence of actions. From these transitions
   `NoRepeatedLaunch` proves that two releases must have distinct request
   IDs. `ScheduledRun` then establishes the inputs to
   [ProtocolSecurity](Packet.dfy).
8. [Reachable](Witness.dfy) builds a ten-event example for each invitation
   version, from installation through pairing and sending to a remote
   launch. [TwoStarts](TwoStarts.dfy) extends the example with another
   accepted request while the first program is still running. The records
   use symbolic identifiers and normalized bytes.
   These are satisfiability witnesses. Real key generation, signing and
   client behavior are exercised separately in the process tests.

## Executions of arbitrary length

[ScheduledSecurity](Schedule.dfy) proves the packet guarantees and client
decisions for each finite history. `FiniteSecurity` also obtains the original
enrollment records at each completed installation. For encrypted requests
it excludes recovery of the authentication tag as well as the request.
A stream is a sequence of consistent histories. Each successive history
adds one event with its packet and local evidence.

`EnoughEvents` proves that each relay computation has a finite observation
limit. After that point, additional traffic cannot change the value of
that particular computation. `LifetimeSecurity` takes a prefix long enough
for both the event and the computation. `DifferentLaterStart` checks the
request IDs of any two releases to the same destination keys.

[HiddenEffect](Effects.dfy) constructs two such streams for each of four
questions. Did the other machine finish enrollment, release a remote
start, display a direct message or read a room message? In both histories
the originating device sent the same signed request, message or approval.
In one history the other device acts. In the other it waits forever.
The relay withholds later replies. [NoRemoteConfirmation](Unseen.dfy)
allows a decision procedure to see every other event, packet and local
record in the prefix, the same relay reports and the same random tape.
Its answer must be wrong in one history, for any waiting time. An
independently authenticated reply would change the observation. The relay
can always withhold that reply.

## Guessing the content

[PrivateChoice](Privacy.dfy) considers an encrypted join, a send to a
matched direct peer or a room broadcast where the sender has matched
all other keys. Two alternatives replace the private field of one
transmission with different public guesses. The observer can try both
guesses. The field denotes the private request data, including a matching
authentication tag, or the message content.

1. `Evaluate` runs a relay computation on the chosen content. Only the
   original transmission has the sender's fresh encryption randomness.
   The relay can copy it, wrap it, compute with it or encrypt its own guess.
2. `EvaluateSymbolically` shows that each result has a common symbolic
   form. The chosen field stays inside the original sealed transmission
   wherever it occurs. `RecoverShape` supplies a mathematical inverse on
   those results. The relay has no operation to apply that inverse.
3. `Equality` uses the inverse to show that every equality test has the
   same outcome in both alternatives. `Independent` handles any finite
   tree of tests, including branches based on the earlier results.
   `LifetimePrivacy` allows observations at arbitrarily late times.
4. `ReaderSeesChoice` checks that a recipient with the private key really
   does get the selected content. `FirstUseDistinguishes` gives different
   answers when an unverified recipient key belongs to the relay.

This is symbolic equality of observations. The primitive contract models
an honest encryption as using fresh private randomness that a relay cannot
select again. Signatures authenticate opaque identifiers for sealed data.
Public metadata, including length, routing, timing and the other steps of
the application, must be the same. A reply that quotes the message, for
example, changes this input. This argument gives no computational advantage
bound for real encryption or protection against traffic analysis.

## Trust boundary

The execution supplies consistent local snapshots at decision boundaries.
For the watcher, `Connected` requires each later state to be reachable from
each earlier release on the same destination keys. The client assigns fresh
IDs to signed requests. Reuse of an ID denotes the same request. This still
allows delivery of a request any number of times. `CompareRecord` ties
each applicable local comparison or enrollment to the packet history.
Neither input requires a unique launch. The proof derives uniqueness from
the worker's final check, a durable journal and the monotone local clock.
For a read, the client supplies its own account's key decisions and the
contact records used for conflict checks. A comparison must have a source
such as a local key, an independent comparison or an authenticated approval.
A notification alone conveys no authority to act. The other submodels
prove preservation under their own state transitions.
The proof does not reconstruct an operating system schedule or read a
filesystem from a network transcript.

The cryptographic contract supplies equality of authenticated bytes for a
genuine tag or signature. The byte proofs justify interpreting that equality
as agreement on the fields, using a fixed decoder for a given record and
context. They do not prove the host language's parser on all invalid inputs.
For `EnrollmentSecrecy`, `SourceDocuments` assigns each symbolic name and key
a consistent spelling in documents the honest endpoints create. This is
a contract on the inputs to authentication. It places no equality condition
on what the relay returns. An approval contains the device and agent.
The program and machine identifier occur only in the authenticated request.
The relay assigns the join ID. The proof does not require this ID to be
unique or to appear in the authenticated request. The example uses short
symbolic labels for encoded keys.

First contact, private handoff, human comparisons, local time, durable state,
software distribution and compromised endpoints retain the
[stated assumptions and limits](../README.md).

Directory, installation, service and observation models run in the same
Dafny build. Their reference behaviors are separate results. Using a
server invariant as a premise of client security would exclude precisely
the malicious service the client must tolerate.
