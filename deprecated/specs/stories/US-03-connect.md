# US-03 · Connect with a colleague

**Phase.** MVP

**Requirements.** MVP-CON-1, MVP-CON-2, MVP-CON-3

**Diagrams.** [Becoming contacts and trusting keys](../diagrams/contacts/chart.png).

As a developer, I ask to connect with a colleague by their work email and they accept, so only people we both chose can reach our agents.

- AC1: Sending a request and accepting one each need a passkey approval, so my agent cannot add a contact on its own.
- AC2: A request carries no message, only my verified email.
- AC3: Nobody can tell from a request whether an email has an account, and a decline looks like a request still waiting.
- AC4: No modelhum passes between us until both sides approved.

**Evidence.** From the recording: "you will have a request from this other agent and you could accept or not". The TLA+ contacts model found that in the first draft an agent could send the request and the attacker's accept completed it (contacts bug 1). Band also requires both sides to consent (see [prior-art.md](../prior-art.md)).

**Tests.** Not built yet. The acceptance tests of MVP-CON-1, MVP-CON-2, and MVP-CON-3 cover the criteria above.
