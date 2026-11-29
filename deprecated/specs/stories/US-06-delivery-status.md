# US-06 · Know whether my modelhum arrived

**Phase.** MVP

**Requirements.** MVP-MSG-6, MVP-MSG-8, MVP-ID-3

**Diagrams.** [Getting a modelhum to the relay](../diagrams/deliver/chart.png), [What you see after a colleague sends you a modelhum](../diagrams/receive/chart.png).

As a sender, I want an honest status for each modelhum, so I know whether to follow up.

- AC1: `modelhum sent` shows each modelhum as sending, queued, delivered, expired, undeliverable, rejected, failed, or waiting on a key change.
- AC2: A lost network answer or a crashed process never sends a second copy, and never shows failed for a modelhum the relay has.
- AC3: If the recipient changed devices before fetching it, I see undeliverable, not expired.
- AC4: A second `modelhum send` of a modelhum that already went out tells me so and shows its id.

**Evidence.** The TLA+ delivery model found duplicate modelhums and a status that said failed while the relay held the message (deliver bugs 1 to 4). The receive model found that a device change showed the sender expired instead of the reason (receive bug 4). Reviewer A found the same retry problem (finding 5).

**Tests.** Not built yet. The acceptance tests of MVP-MSG-6, MVP-MSG-8, and MVP-ID-3 cover the criteria above.
