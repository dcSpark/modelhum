# US-32 · Remove Modelhum or recover from a lost laptop

**Phase.** MVP

**Requirements.** MVP-OPS-11, MVP-ID-3, MVP-ID-6

As a user, I can remove Modelhum completely or move to a new laptop, so nothing is left behind and a lost machine stops working.

- AC1: `modelhum uninstall` revokes the device, then removes the skill, the hooks, the allow rules, the watcher, the local store, and the keys.
- AC2: From any machine, `modelhum revoke-device` with an emailed code stops the lost laptop, which deletes its keys and store at its next contact with the relay.
- AC3: Modelhums queued for the lost laptop show their senders undeliverable, and ones it fetched in the week before show that the device was later revoked.
- AC4: Modelhums are deleted from my machine 90 days after I read them, or 90 days after they arrived if I never did.

**Evidence.** The MVP keeps no backup of local data, so a lost laptop's history is gone. [mvp.md](../mvp.md) says so in MVP-OPS-11.

**Tests.** Not built yet. The acceptance tests of MVP-OPS-11, MVP-ID-3, and MVP-ID-6 cover the criteria above.
