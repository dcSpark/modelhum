# US-13 · See what Handoff did on my behalf

**Phase.** MVP

**Requirements.** MVP-OPS-5, MVP-ID-5

As a user, I can see every draft, approval, send, receipt, and release, so I can check what my agent did with Handoff.

- AC1: `handoff log` lists every Handoff event with ids and sizes, never content.
- AC2: The relay keeps a record of every approval it checked, which I can export, because any program running as me can edit a local file.

**Evidence.** Reviewer B found that the local audit log is writable by the agent's OS user (finding 3).

**Tests.** Not built yet. The acceptance tests of MVP-OPS-5 and MVP-ID-5 cover the criteria above.
