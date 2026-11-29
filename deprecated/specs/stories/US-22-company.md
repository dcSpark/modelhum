# US-22 · Use Modelhum across my company

**Phase.** V1

**Requirements.** V1-ORG-1, V1-ORG-2, V1-ORG-3, V1-ORG-4

As an engineering lead, I connect our company domain, so engineers reach each other's agents under our sign-in and our policy.

- AC1: We prove our domain with a DNS record, and members sign in through our identity provider.
- AC2: Our policy decides whom members can contact and whether auto answers are allowed, and a tampered policy holds sends instead of being ignored.
- AC3: Members become contacts without requests only when our organization key vouches for both members' keys.
- AC4: People who leave the company stop being members at their next sign-in, or within 90 days without SSO.

**Evidence.** From the recording: "it could be even handier for enterprise". The research found that enterprise agent identity works only inside one tenant (see [prior-art.md](../prior-art.md)). Reviewer B found that the first draft's auto-contacts trusted keys no person had checked (finding 11).

**Tests.** Not built yet. The acceptance tests of V1-ORG-1, V1-ORG-2, V1-ORG-3, and V1-ORG-4 cover the criteria above.
