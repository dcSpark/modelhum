# US-07 · Keep secrets out of what I send

**Phase.** MVP

**Requirements.** MVP-MSG-3, MVP-MSG-7

**Diagrams.** [Sending a modelhum](../diagrams/send/chart.png).

As a sender, I want Modelhum to stop a briefing that contains a secret or hidden characters, so my agent's summary never leaks a key by accident.

- AC1: A briefing with an API key, a private key, or a `.env` credential is refused, with the line and rule shown and the secret masked.
- AC2: A briefing with zero-width or other hidden characters is refused, with no override.
- AC3: I can override a secret finding only on the approval page, where the finding is shown next to the text.
- AC4: Only text goes out, at most 64 KiB.

**Evidence.** Reviewer A found that in the first draft the agent could lift the scan block itself (finding 13). Reviewer B found that hidden characters let an agent hide data in text a person approves.

**Tests.** Not built yet. The acceptance tests of MVP-MSG-3 and MVP-MSG-7 cover the criteria above.
