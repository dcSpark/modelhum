# US-27 · Know when a modelhum arrives while I work

**Phase.** MVP

**Requirements.** MVP-NET-2, MVP-NET-3, MVP-NOTICE-1, MVP-NOTICE-2, MVP-NOTICE-3, MVP-NOTICE-4, MVP-SKILL-7

**Diagrams.** [Hearing about a modelhum](../diagrams/notice/chart.png), [What you see after a colleague sends you a modelhum](../diagrams/receive/chart.png).

As a developer with a Claude Code session open, I want to hear when a colleague's modelhum arrives, so I can pick it up without restarting my session or checking by hand.

- AC1: With Claude Code closed, a desktop notification names the sender within 10 seconds.
- AC2: The idle session I used last wakes and the agent tells me who sent what kind of modelhum, even right after I open it or press Esc.
- AC3: Every other session hears once, at my next prompt there, and never about a modelhum I already read.
- AC4: The notice never shows the modelhum's title or text, and after a wake the agent cannot read it until I type.
- AC5: A modelhum that arrives while my laptop sleeps, while the watcher crashes, or while my agent fetches the inbox itself is still announced.

**Evidence.** Asked directly in your follow-up: how does an agent know that it received a message? Two reviewers then found that the first notice design could lose an announcement, announce twice, announce a modelhum already read, or leave an idle session with no waiter. The TLA+ notice model shows each of those bugs and the fix (notice bugs 1 to 8). D-18 and D-19 explain the hooks and the read gate.

**Tests.** Not built yet. The acceptance tests of MVP-NET-2, MVP-NET-3, MVP-NOTICE-1, MVP-NOTICE-2, MVP-NOTICE-3, MVP-NOTICE-4, and MVP-SKILL-7 cover the criteria above.
