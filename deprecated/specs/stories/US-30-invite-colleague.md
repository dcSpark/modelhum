# US-30 · Invite a colleague who does not use Modelhum yet

**Phase.** MVP

**Requirements.** MVP-CON-6

As a developer, I invite a colleague who has not installed Modelhum, so they can receive my first modelhum without me explaining the setup.

- AC1: `modelhum invite` sends a contact request after my passkey approval and copies an invitation, a link to the official install page and my email, for me to paste into Slack or email.
- AC2: Modelhum itself never emails my colleague, so the relay cannot be used to spam people.
- AC3: When my colleague signs up within 30 days, my request is waiting for them.

**Evidence.** The relay never emails people who did not ask for a code (C-4), so invitations travel through the inviter's own channels.

**Tests.** Not built yet. The acceptance tests of MVP-CON-6 cover the criteria above.
