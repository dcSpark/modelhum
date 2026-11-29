# US-02 · Add Modelhum to Claude Code

**Phase.** MVP

**Requirements.** MVP-SKILL-1, MVP-SKILL-6, MVP-OPS-6

As a Claude Code user, I install the Modelhum skill with one command, so my agent knows how to send and read modelhums and tells me when one arrives.

- AC1: `modelhum install-skill` lists every file it changes, and a new session shows the skill.
- AC2: A new session starts with a one-line count of new modelhums and any contacts whose keys changed, and never with message text.
- AC3: `modelhum install-skill --remove` takes out only what it added and keeps edits I made to my settings since.
- AC4: If the installed skill drifts from the release, the next approval page says so and shows the reinstall command.

**Evidence.** From the recording: "we can create a skill". Both reviewers found that the first draft's byte-for-byte restore of `settings.json` would erase the user's own edits.

**Tests.** Not built yet. The acceptance tests of MVP-SKILL-1, MVP-SKILL-6, and MVP-OPS-6 cover the criteria above.
