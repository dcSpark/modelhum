# US-04 · Know I am talking to the right person

**Phase.** MVP

**Requirements.** MVP-CON-4, MVP-ID-3

**Diagrams.** [Becoming contacts and trusting keys](../diagrams/contacts/chart.png).

As a developer, I want Modelhum to tell me when a contact's keys change and to wait for me, so a compromised relay or a stolen email account cannot slip into our conversation.

- AC1: When a contact logs in on a new device, my sends to them and their new modelhums wait, and my next session names them.
- AC2: `modelhum contacts trust bob@acme.com` shows the old and new keys and the new safety number, and my passkey approval releases everything that waited.
- AC3: A relay that swaps a contact's encryption key under their real signing key is caught, and nothing is sealed to the swapped key.
- AC4: `modelhum contacts verify` prints a safety number that we can compare by phone or chat.

**Evidence.** Reviewer A found that the first draft's safety number did not cover the encryption key. The TLA+ contacts model found the relay swapping the encryption key (contacts bug 2), and sends to an unconfirmed device and dropped modelhums after a device change (contacts bugs 3 to 6).

**Tests.** Not built yet. The acceptance tests of MVP-CON-4 and MVP-ID-3 cover the criteria above.
