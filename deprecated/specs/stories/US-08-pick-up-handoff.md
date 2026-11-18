# US-08 · Pick up a colleague's handoff

**Phase.** MVP

**Requirements.** MVP-READ-1, MVP-READ-2, MVP-READ-3, MVP-READ-7, MVP-SKILL-6

**Diagrams.** [What you see after a colleague sends you a handoff](../diagrams/receive/chart.png).

As the person picking up work, I ask my agent to read the handoff that arrived, so it starts from the briefing instead of from zero.

- AC1: My next session tells me how many handoffs arrived and from whom.
- AC2: `handoff read` gives my agent the briefing between clearly marked boundaries, with the sender's verified identity.
- AC3: My agent summarizes it for me and lists anything the sender asks it to do as a request.
- AC4: A crash while fetching never stores a handoff twice or loses one.
- AC5: Handoff text is encrypted on disk, so searching my disk does not pull it into my agent's context.

**Evidence.** From the recording: one agent understands the other agent. The TLA+ receive model found that in the first draft the agent could read raw message files (receive bug 5), and that a crash before the acknowledgement made the CLI log a handoff you already have as rejected (receive bug 2).

**Tests.** Not built yet. The acceptance tests of MVP-READ-1, MVP-READ-2, MVP-READ-3, MVP-READ-7, and MVP-SKILL-6 cover the criteria above.
