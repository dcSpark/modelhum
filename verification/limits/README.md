# Limits of observation through one untrusted relay

A client gets local inputs, clock observations, arbitrary server reports,
verified signed documents and any independent key comparisons. It cannot
inspect the relay's private storage or watch another client. [Possible](Observation.dfy)
requires an issuer for every observed signed document, one owner per public
key inside a run, correct independent comparisons, and delivery to a matching
key before a hidden opening. Public key identifiers do not reveal their owner.
There is no trusted log, clock or receipt service operated by another party.

[Indistinguishable](Observation.dfy) applies to **every** Boolean observer of
the client's view with any fixed random tape. The same decision is wrong in
exactly one of two runs when the truth differs. For any nonempty finite
distribution of tapes, represented with repetition, [RandomizedLowerBound](Observation.dfy)
proves an error rate of at least one half on at least one run. This rules out
both a guarantee of always accepting a valid answer and always rejecting a false
one together. A client can still refuse to decide. Additional unsigned
responses can be identical in both runs.

## Endpoint evidence

[EndpointLimit](Bounds.dfy) constructs the following pairs using the
[endpoint experiments](Experiments.dfy).

| Fact in question | Same client evidence | What differs |
| --- | --- | --- |
| Ownership on first use | Self-signed address and public keys | The intended person or the service controls those keys. The service signs with its own keys. No signature is forged. |
| Remote rename | The saved account, machine, keys and same new name | Only one remote change was requested by the person. The existing directory supplies no signed rename instruction. |
| Latest signed address | Compared keys and a valid old address | A newer statement exists in only one run. |
| Latest roster | The same checked first epoch | The administrator removed a reader in an undisclosed next epoch. |
| Delivery | The original signed message and the same receipt | The relay delivered a copy in one run and withheld it in the other. |
| Read | Delivery in both runs and the same read receipt | Only one recipient actually opened it. |
| Revocation at a remote computer | A removal acknowledgement | Only one relay later releases the ciphertext to a device that kept its private keys. |

[ComparisonSeparates](Bounds.dfy) checks the boundary of the first result.
An honest private key comparison excludes the false-owner run.
[NoEventualDelivery](Bounds.dfy) supplies one infinite, step-valid schedule
under which every retry occurs and no packet arrives. It covers requests,
signatures, approvals and messages. No delivery fairness is required.

[GroupIssuerLimit](GroupRoot.dfy) gives the new participant the address,
room, public invitation key, signed grant and first signed membership. Only
the owner of the issuer key differs. The secret in the line determines the
public invitation key, but the relay also knows that public key. Neither
an address nor that public key binds the grant to an independent issuer.
An independent comparison rules out the second owner.

[HiddenEffect](../composition/Effects.dfy) gives four additional pairs of
infinite runs under the actual packet and local decision rules. In each pair
the same machine publishes the same approval or message. There is no
guaranteed observation of enrollment, starting a program at the pre-execution
gate, direct display or a room read. A display or read event denotes a
local action of the client. It cannot establish that a person saw the text.

## Service effects

[ServerLimit](Server.dfy) instantiates the same argument for each member of
`Duty`. Each test compares two concrete hidden logs. The public exchange uses
the same normalized response in both. The adversary can issue that response
regardless of what it did internally. The logs describe the relevant slice of
state. They need not describe the actions of an honest service, since the
question is whether a client can force or certify that behavior.

| Rules | Hidden effects changed by the experiments |
| --- | --- |
| A-1 through A-7, A-15 | One name mapped twice, the account or device default changed, a removed default retained, an addition displacing a default, missing authorization, machine and physical device identity conflicts. |
| A-8, A-13, A-18 | The eleventh agent, the sixth waiter on one network, the 1001st waiter, unapproved registration, disclosure and reuse of a code, accepting after expiry or repeated failures, token validity, duplicate reservations and concealed pending requests. |
| A-9, A-10, A-16, A-17 | Mapping of historical mail, server-side device migration, acceptance of old clients, the version a service actually uses. |
| P-2, P-11, P-13, P-16, A-14, A-21, A-22 | Disclosure to an unauthorized party, changing contacts, forwarding a ciphertext to extra readers, admitting a third endpoint, accepting posts after close, indexing a reply on the wrong thread, retention after a delete or retirement acknowledgement, and copying room data outside its roster. |

These proofs concern knowledge of hidden facts. Accepting ciphertext at an
HTTP endpoint does not imply a recipient will decrypt it. A false directory
entry does not transfer a private key. The service can create an account row
without permission, but that cannot replace a checked, signed approval on
the new computer. Whether a particular client rejects a visible contradiction
is a separate safety obligation.

The endpoint and hidden-log experiments abstract inactive fields. They use
the same trusted signing and key-comparison boundaries as the main model.
The proofs do not claim a wire-level forgery or an exploit of the deployed service.
