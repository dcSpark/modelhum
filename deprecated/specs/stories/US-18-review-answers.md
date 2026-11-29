# US-18 · Review answers before they go

**Phase.** V1

**Requirements.** V1-ANS-2

**Diagrams.** [Answering from a pack while you are away](../diagrams/answer/chart.png).

As a developer, I review answers that need a person before they leave, so nothing goes out that a grant or a pack change should stop.

- AC1: Answers in review mode, for new contacts, without citations, or that fail a scan wait in `modelhum review`.
- AC2: An answer whose grant I revoked, or whose cited section I removed, while it was being written waits for me instead of leaving.
- AC3: Approving a queued answer needs my passkey.

**Evidence.** The TLA+ answer model found answers sent after a revocation and answers that carried a removed section (answer bugs 2 to 6).

**Tests.** Not built yet. The acceptance tests of V1-ANS-2 cover the criteria above.
