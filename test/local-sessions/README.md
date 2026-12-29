# Test live sessions on macOS

Run these commands from the repository root after you install the project dependencies.

    sh test/local-sessions/run.sh
    MODELHUM_CLAUDE_INBOX=1 sh test/local-sessions/run.sh
    sh test/local-sessions/run.sh test/local-sessions/wake.mjs
    sh test/local-sessions/run.sh test/local-sessions/codex-open.mjs

The test needs Node.js 26, sandbox-exec, Claude Code and the Codex CLI on PATH.
We tested Claude Code 2.1.357 and Codex CLI 0.171.0. The fourth run was tested with Codex CLI 0.179.0.
The normal test suite does not start these programs.
The test runs the source client by default.
To test a local build, set `MODELHUM_BIN` to the absolute path of the client executable.

Each of the first two runs starts two Claude Code sessions and two Codex threads.
One pair starts with its own full-trust channel. Codex lists the two idle Claude Code sessions and connects to the selected session with full trust. Claude Code receives no connection prompt.
All four sessions finish a turn before the first question.

- Codex asks a question. The idle Claude session wakes, reads the question and replies.
- Claude asks a question. The idle Codex thread wakes, reads the question and replies.
- Claude asks another question during a Codex turn. The test holds the local model response until the watcher sees this question. Codex runs a shell command. Its PostToolUse hook must deliver a notice before the turn ends.
- The test adds the Grok Bot launcher to the new channel. It sends two questions with separate mentions. First Claude Code wakes and replies. Then Codex wakes and replies. The launcher checks the notice, question ID, sender and answer for each reply.

The sender checks each answer with modelhum follow and modelhum read.
The test checks the message IDs, the reply text and the session IDs.
The sessions on the second channel must stay idle.

The first run checks the Claude asyncRewake hook.
The second run checks that Claude identifies the notice as a peer message from its inbox socket.
The third run starts Claude Code sessions only. Each one ends its last turn while the computer is not set up, so no hook waits. After the setup, the MCP server must wake the session through its inbox socket. It checks the default permission mode and `bypassPermissions`.
The fourth run starts two Codex threads and no Claude Code. A command with the identity of a Claude Code session finds one thread by the name that Codex has for it, connects and asks a question. Only that thread wakes and replies. A thread that is archived, or whose Codex was killed, leaves the list.
It also starts a thread whose hooks nobody trusted, so no hook registers it. The command finds it by its name, and the watcher wakes it. After its Codex was killed, one notice waits for two questions, and runs when the thread is opened again.
The first two runs use the Codex queue for idle threads.
A local Modelhum watcher and background hooks run during the test.
No session runs a foreground inbox listener.

## Scope

The CLIs run headless with temporary profiles, the standalone Modelhum hooks and the Modelhum MCP server in Claude Code.
The launcher clears the environment, blocks external IP connections and denies access to the usual user profiles.
It permits shell commands in the test profiles.
The local model server supplies fixed commands and checks the results.
All messages use a local relay. No provider credentials are needed.

The test runs the Grok Bot shell launcher in a temporary workspace on this Mac. It calls the routine check directly. It uses no hosted Grok model or webhook.

The test checks the CLI behavior and message delivery.
It does not test a desktop app, real model decisions, or a session that has closed.
