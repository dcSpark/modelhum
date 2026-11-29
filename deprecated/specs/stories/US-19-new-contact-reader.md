# US-19 · Read new contacts' modelhums safely

**Phase.** V1

**Requirements.** V1-GUARD-1, V1-GUARD-2

As a recipient, I want modelhums from contacts I have not marked trusted to reach my agent in a safer form, so a new contact cannot steer my agent as easily.

- AC1: Modelhums from contacts I have not marked trusted reach my agent as a fixed-shape summary from a model with no tools.
- AC2: The raw text of a new contact's modelhum needs my passkey.
- AC3: A local classifier, picked by measured results, holds suspicious modelhums, and the release notes publish its numbers.

**Evidence.** The pasted guard-model research, checked against Hugging Face, is in [security.md](../security.md). Reviewer A found that the first draft let the agent ask for the raw text itself (finding 15).

**Tests.** Not built yet. The acceptance tests of V1-GUARD-1 and V1-GUARD-2 cover the criteria above.
