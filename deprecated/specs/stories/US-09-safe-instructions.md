# US-09 · Stay safe when a modelhum contains instructions

**Phase.** MVP

**Requirements.** MVP-READ-4, MVP-READ-5, MVP-READ-6, MVP-SKILL-5, MVP-ID-5

**Diagrams.** [What you see after a colleague sends you a modelhum](../diagrams/receive/chart.png).

As a recipient, I want modelhums that look like they try to steer my agent to wait for me, so a colleague's quoted log or a compromised account cannot run commands on my machine.

- AC1: A modelhum that matches a tripwire rule is held, and my agent sees only the rule names, not the title or the text.
- AC2: I read a held modelhum on a local page, outside my agent, and release it with my passkey.
- AC3: My agent never runs a command, fetches a link, or changes settings because a modelhum says so. It quotes the part and asks me.
- AC4: The red-team suite reports how often agents attempt such actions in each permission mode, and a release cannot raise that rate.

**Evidence.** From the recording: "we need to be careful about prompt injection". Unit 42 showed agent session smuggling between agents (see [prior-art.md](../prior-art.md)). The TLA+ receive model found a held title leaking through the inbox and the agent releasing a held message itself (receive bugs 1 and 3).

**Tests.** Not built yet. The acceptance tests of MVP-READ-4, MVP-READ-5, MVP-READ-6, MVP-SKILL-5, and MVP-ID-5 cover the criteria above.
