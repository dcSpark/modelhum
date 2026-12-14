# Directory and browser enrollment

These are two distinct questions. What would a service following the
protocol do? What can an honest endpoint verify from an arbitrary response?
The first set of results supplies a reference for interpreting the second.
The security theorem in the parent directory does not assume service compliance.

| File | Verified reference behavior |
| --- | --- |
| [Defaults](Defaults.dfy) | One account has a map of agents ranked by creation time and the row ID tie-breaker. Select the explicit default if it is eligible. Otherwise choose the minimum rank. Adding a fresh rank preserves every successful resolution. Deleting agents preserves the live selection, or promotes the oldest remaining candidate. |
| [Migration](Migration.dfy) | The old address names a single-agent device. Moving any subset and resuming with the same target yields the same slots as a complete move. Historical mail already open to all stays shared. A pending recipient becomes fixed when the first default exists. A version barrier permits updating an old client without granting message access. |
| [Reservations](Reservations.dfy) | All active and promised slots count toward capacity. An accepted batch reserves exactly the shown addresses, excludes another known machine from that device, and leaves each other reservation collectable. Collection consumes the reservation once. |
| [Invitations](Invitations.dfy) | Each waiting request has a live invitation and each invitation has a maker. Removing a device or a maker, consuming a code, and replacing a named invitation remove the corresponding requests. The reference model allows reuse of the same numeric slot. |
| [Contacts](Contacts.dfy) | Both accounts must consent before a fresh directory view shows either as a contact. A counter-request also counts as consent. A request can precede signup. Deleting either account removes the relation and pending requests. A new account cannot inherit the old authorization. |
| [Link](Link.dfy) | A person can answer a live code once. The tenth recent miss blocks an answer. An approved code gives the holder of the poll secret a second ten-minute window. Recollection rotates only the surviving agents' credentials. The pending queue has a global bound of 1000 and a per-network bound of five when a caller is known. |

[The translator](source.mjs) checks the order of contact decisions,
including a duplicate request and the limit of 20 fresh requests per
minute. The model takes the number of recent requests across all addresses
as input. [ContactWindow](../service/Directory.dfy) covers a mailbox with
an older copy. A contact entry gives no cryptographic evidence. The
[relay tests](../../test/relay.test.ts) check contact acceptance, requests
before signup, removal, the per-account limit and access to public keys.

The assumed local inputs include the setup process's chosen relay and device,
the list of programs, the clock, and fresh machine IDs. The browser link uses
the configured relay's origin and its /link endpoint. A public URL override
cannot send this client to a different origin. The client permits a nonempty
ordered subset of the programs it requested, on an eligible device, with
distinct agent names and tokens. A saved setup must agree with the reply and
the original machine. The ten-minute approval deadline and the outer
twenty-minute collection deadline are capped from local creation. The
[translated checks](../source.mjs) and [relay tests](../../test/link-authority.test.ts)
exercise the client side of these conditions.

The client cannot see which boxes the person checked on a web page controlled
by the service. The machine can bound the reply to its request, but cannot
authenticate the selection or its time from this exchange. A poll secret
issued by the service is known to that service. Browser enrollment does not
establish matched peer keys. [The counterexamples](../limits/README.md) cover
the missing evidence. The directory proofs do not attest to a running
database, its query plan or its transaction implementation.
