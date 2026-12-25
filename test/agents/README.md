# Agent session tests

Run `sh test/agents/run.sh` from the repository root with Docker running.
The build downloads Node and the locked npm packages.
The test container has only a loopback network and no host mounts.
It needs no API keys. It uses a fresh home, a local relay and the client from this checkout.
The release E2E test covers the release installer separately.

The local APIs return scripted tool calls to the real CLIs.
The tests check the tool results that the CLIs send back to the APIs.
They can detect missing context. They cannot tell whether a real model will act on that context.

- Codex opens a full-trust channel. Claude Code joins and waits for a message.
  The test breaks the inbox socket. It then repeats the test with the relay unavailable during the retry.
  A known network exit is marked TODO only after a new inbox command finds the message and Claude reads it.
  An unexpected error or a missing message fails CI.
- Claude Code runs `/compact`. The mock summary omits the channel and permissions.
  The test checks the first prompt without a watcher, runs one watcher check, then checks the notice and the read result.
  These are resumed CLI turns. They do not test an idle interactive window.
- Gemini CLI sends as a named agent with `--as gemini`. Modelhum has no native session mapping for Gemini CLI.
  Claude must join the new channel before reading. Full trust on the Codex channel must not apply here.
