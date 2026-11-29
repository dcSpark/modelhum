# US-29 · Know that the relay cannot read my modelhums

**Phase.** MVP

**Requirements.** MVP-MSG-5, MVP-NET-4, MVP-OPS-1, MVP-OPS-10

As a developer sending code and decisions to a colleague, I want proof that the people running the relay cannot read what I send, so I can trust it with real work.

- AC1: Every modelhum is encrypted on my machine for my colleague's device before it leaves.
- AC2: The relay stores only ciphertext and the metadata listed in the privacy notice, and deletes envelopes once they are delivered or expire.
- AC3: Backups and monitoring contain no modelhum text, and backups expire after 7 days.
- AC4: A company proxy that inspects TLS cannot swap my colleague's keys or change the relay's answers, because the relay signs every response.
- AC5: The spec's table says exactly what the relay and a company proxy can and cannot see, including when my device connects.

**Evidence.** Asked directly in your follow-up: we should not be able to see the content, so it must be encrypted. I-1 in [security.md](../security.md) holds this, and D-3 explains why encryption is in the MVP.

**Tests.** Not built yet. The acceptance tests of MVP-MSG-5, MVP-NET-4, MVP-OPS-1, and MVP-OPS-10 cover the criteria above.
