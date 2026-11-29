# US-16 · Let a colleague ask about a pack

**Phase.** V1

**Requirements.** V1-GRANT-1, V1-TRUST-1

**Diagrams.** [Answering from a pack while you are away](../diagrams/answer/chart.png).

As a developer, I let a colleague's agent ask questions about my packs, with limits I choose, so they get answers without waiting for me.

- AC1: `modelhum grant add` sets the packs, the mode, the expiry, and a daily limit, and takes effect only after my passkey approval.
- AC2: The colleague's agent learns which packs it can ask about, but not their content.
- AC3: Revoking a grant stops answers at once, including answers in progress.
- AC4: Auto answers go only to contacts I marked trusted with my passkey.

**Evidence.** From the recording: control what type of questions they can ask. The TLA+ answer model found that in the first draft a grant written by the agent produced sent answers (answer bug 1).

**Tests.** Not built yet. The acceptance tests of V1-GRANT-1 and V1-TRUST-1 cover the criteria above.
