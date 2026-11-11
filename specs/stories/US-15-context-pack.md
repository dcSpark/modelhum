# US-15 · Share a reviewed context pack

**Phase.** V1

**Requirements.** V1-PACK-1, V1-PACK-2

As a developer, I turn a past session into a context pack that I review once, so a colleague can learn from it without me sharing the raw transcript.

- AC1: My agent writes the pack from the session with the briefing template, and each section names its source session.
- AC2: I approve the whole pack with my passkey, and any change makes a new version that I approve again.
- AC3: No raw transcript or tool output goes into a pack, and a pack with a secret is refused.

**Evidence.** From the recording: control permissions, especially which sessions they can read from. The research found no product that limits a remote agent to sessions the owner picked (see [prior-art.md](../prior-art.md)). D-4 explains why packs replace raw session access.

**Tests.** Not built yet. The acceptance tests of V1-PACK-1 and V1-PACK-2 cover the criteria above.
