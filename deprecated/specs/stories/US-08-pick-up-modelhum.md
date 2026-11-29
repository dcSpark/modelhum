# US-08 · Pick up a colleague's modelhum

**Phase.** MVP

**Requirements.** MVP-READ-1, MVP-READ-2, MVP-READ-3, MVP-READ-7, MVP-SKILL-6

**Diagrams.** [What you see after a colleague sends you a modelhum](../diagrams/receive/chart.png).

As the person picking up work, I ask my agent to read the modelhum that arrived, so it starts from the briefing instead of from zero.

- AC1: My next session tells me how many modelhums arrived and from whom.
- AC2: `modelhum read` gives my agent the briefing between clearly marked boundaries, with the sender's verified identity.
- AC3: My agent summarizes it for me and lists anything the sender asks it to do as a request.
- AC4: A crash while fetching never stores a modelhum twice or loses one.
- AC5: Modelhum text is encrypted on disk, so searching my disk does not pull it into my agent's context.

**Evidence.** From the recording: one agent understands the other agent. The TLA+ receive model found that in the first draft the agent could read raw message files (receive bug 5), and that a crash before the acknowledgement made the CLI log a modelhum you already have as rejected (receive bug 2).

**Tests.** Not built yet. The acceptance tests of MVP-READ-1, MVP-READ-2, MVP-READ-3, MVP-READ-7, and MVP-SKILL-6 cover the criteria above.
