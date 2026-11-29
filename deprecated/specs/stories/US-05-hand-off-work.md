# US-05 · Hand off my work in progress

**Phase.** MVP

**Requirements.** MVP-SKILL-2, MVP-MSG-1, MVP-MSG-2, MVP-MSG-4, MVP-MSG-5, MVP-ID-5

**Diagrams.** [Sending a modelhum](../diagrams/send/chart.png).

As a developer finishing part of a task, I tell my agent "hand this to bob@acme.com" and approve what it wrote, so Bob's agent starts from a briefing and I never write the summary by hand.

- AC1: The briefing has the seven template sections and makes sense to someone who never saw my session.
- AC2: The approval page shows the exact text that will leave, with hidden characters and link targets visible, and my passkey approval covers those bytes and nothing else.
- AC3: If anything rewrites the draft while the page is open, what leaves is still what I saw.
- AC4: My agent cannot approve the send by itself, through the page link or a fake terminal.
- AC5: Bob's agent reads it only after the relay and Bob's CLI checked my approval.

**Evidence.** From the recording: when you have a whole discussion with your agent, you want to pass that knowledge to another agent. The TLA+ send model found six bugs in the first draft, including the agent approving its own send and a rewritten draft going out unseen (send bugs 1 to 6).

**Tests.** Not built yet. The acceptance tests of MVP-SKILL-2, MVP-MSG-1, MVP-MSG-2, MVP-MSG-4, MVP-MSG-5, and MVP-ID-5 cover the criteria above.
