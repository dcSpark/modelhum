# Test live sessions on macOS

Run these commands from the repository root after you install the project dependencies.

    sh test/local-sessions/run.sh
    MODELHUM_CLAUDE_INBOX=1 sh test/local-sessions/run.sh

The test needs Node.js 26, sandbox-exec, Claude Code and the Codex CLI on PATH.
We tested Claude Code 2.1.353 and Codex CLI 0.171.0.
The normal test suite does not start these programs.
The test runs the source client by default.
To test a local build, set `MODELHUM_BIN` to the absolute path of the client executable.

Each run starts two Claude Code sessions and two Codex threads.
Each pair has its own full-trust channel.
All four sessions finish a turn before the first question.

- Codex asks a question. The idle Claude session wakes, reads the question and replies.
- Claude asks a question. The idle Codex thread wakes, reads the question and replies.
- Claude asks another question during a Codex turn. The test holds the local model response until the watcher sees this question. Codex runs a shell command. Its PostToolUse hook must deliver a notice before the turn ends.

The sender checks each answer with modelhum follow and modelhum read.
The test checks the message IDs, the reply text and the session IDs.
The sessions on the second channel must stay idle.

The first run checks the Claude asyncRewake hook.
The second run checks that Claude identifies the notice as a peer message from its inbox socket.
Both runs use the Codex queue for idle threads.
A local Modelhum watcher and background hooks run during the test.
No session runs a foreground inbox listener.

## Scope

The CLIs run headless with temporary profiles and the standalone Modelhum hooks.
The launcher clears the environment, blocks external IP connections and denies access to the usual user profiles.
It permits shell commands in the test profiles.
The local model server supplies fixed commands and checks the results.
All messages use a local relay. No provider credentials are needed.

The test checks the CLI behavior and message delivery.
It does not test a desktop app, real model decisions, or a session that has closed.
