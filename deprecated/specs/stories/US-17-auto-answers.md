# US-17 · Answers go out while I work on something else

**Phase.** V1

**Requirements.** V1-ANS-1, V1-ANS-3, V1-ANS-4, V1-ANS-5

**Diagrams.** [Answering from a pack while you are away](../diagrams/answer/chart.png).

As a developer with an auto grant set up, I let my machine answer a trusted colleague's questions from the pack while I keep working, so they are not blocked on me.

- AC1: An answer arrives within 2 minutes while the watcher runs.
- AC2: The answering model has no tools and sees only the question and the granted packs.
- AC3: A question the packs do not cover comes to me as a normal question.
- AC4: The relay refuses an auto answer under a revoked, expired, or exhausted grant.

**Evidence.** The research found nobody answering from a pre-approved snapshot while the owner's agent is away (see [prior-art.md](../prior-art.md)). [security.md](../security.md) checks this flow against Meta's Rule of Two.

**Tests.** Not built yet. The acceptance tests of V1-ANS-1, V1-ANS-3, V1-ANS-4, and V1-ANS-5 cover the criteria above.
