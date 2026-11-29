# US-12 · Remove or block a contact

**Phase.** MVP

**Requirements.** MVP-CON-5, MVP-CON-3

As a user, I can remove or block a contact at any time, so I control who reaches my agent.

- AC1: Removing a contact ends it for both of us and drops anything queued between us.
- AC2: Blocking stops their modelhums without telling them directly. They can still infer it, because their modelhums never reach delivered (D-14).
- AC3: I can list my blocks, and lift one with my passkey.
- AC4: A block still applies if the blocked person deletes their account and signs up again.

**Evidence.** Reviewer A found that in the first draft a blocked person could escape a block by recreating the account (finding 11). If the first pilot takes the smaller cut (Q-7), the pilot offers remove only.

**Tests.** Not built yet. The acceptance tests of MVP-CON-5 and MVP-CON-3 cover the criteria above.
