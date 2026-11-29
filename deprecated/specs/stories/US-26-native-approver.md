# US-26 · Approve with Touch ID in a signed window

**Phase.** V1

**Requirements.** V1-APPROVE-1

As a macOS user, I approve modelhums in a signed Modelhum window with Touch ID, so even a deliberately malicious program on my machine cannot trick me with a lookalike page.

- AC1: The Modelhum Approver shows the same escaped text and hash as the approval page, in its own window.
- AC2: Only that signed app can use its key, and the key needs Touch ID.
- AC3: With the approver turned on, the relay and my contacts accept approvals only from it.

**Evidence.** Found while designing passkey approvals: every local page shares the WebAuthn origin `localhost`, so a malicious agent can show a lookalike page (T-21 in [security.md](../security.md)).

**Tests.** Not built yet. The acceptance tests of V1-APPROVE-1 cover the criteria above.
