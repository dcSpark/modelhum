# US-31 · Install, check, and update Modelhum

**Phase.** MVP

**Requirements.** MVP-OPS-8, MVP-OPS-9, MVP-SKILL-8

As a developer, I install Modelhum with one command and see right away whether it works, so the pilot does not stall on setup problems.

- AC1: Modelhum installs from npm or Homebrew on macOS and Linux.
- AC2: The skill, the hooks, and the watcher install together, and I can let the agent run Modelhum commands without a permission prompt each time.
- AC3: `modelhum doctor` checks the relay, the proxy, my clock, the keychain, my passkey, the watcher, the hooks, and the Claude Code version, and prints a fix for each problem.
- AC4: My agent can still not remove, block, or trust contacts without Claude Code asking me first.
- AC5: An outdated CLI still reads modelhums, refuses to send, and prints its built-in update command, and an update reinstalls the hooks and restarts the watcher.

**Evidence.** Without allow rules, every `modelhum` command would stop the agent for a Claude Code permission prompt, and the passkey approval already guards what matters (MVP-SKILL-8).

**Tests.** Not built yet. The acceptance tests of MVP-OPS-8, MVP-OPS-9, and MVP-SKILL-8 cover the criteria above.
