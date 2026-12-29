# Test live sessions

These tests start the real Claude Code and Codex CLIs. A server on this computer plays the model behind them (`test/fake-model.ts`). The tests use no tokens and no credentials.

Install the project dependencies. Put Node.js 26, Claude Code and the Codex CLI on PATH. Then run all the tests, or one file:

    sh test/local-sessions/run.sh
    sh test/local-sessions/run.sh test/local-sessions/wake.mjs

All the tests take about one minute. The normal test suite does not start them.
The tests run the source client. To test a built client, set `MODELHUM_BIN` to the absolute path of the executable.
We tested Claude Code 2.1.353 and Codex CLI 0.179.0 on Linux.

`run.sh` clears the environment and gives the tests a temporary home.
On macOS, it uses sandbox-exec. This blocks external IP connections and the usual user profiles.
On Linux, start it in a network that has only loopback. It stops if there is another network.

## What each file checks

`run.mjs` starts two Claude Code sessions and two Codex threads, two times. The first time, an asyncRewake hook wakes Claude Code. The second time, a notice in the inbox socket of Claude Code wakes it. The Codex queue wakes an idle Codex thread both times.

- One pair of sessions has a full-trust channel from the start. These two sessions must stay idle.
- Codex lists the idle Claude Code sessions and connects to one of them with full trust. Claude Code gets no connection prompt.
- Codex asks a question. The idle Claude Code session wakes, reads the question and replies. Then Claude Code asks and Codex replies.
- Claude Code asks a question during a Codex turn. The model of Codex waits until the watcher sees the question, and then runs a command. The PostToolUse hook must give Codex the notice in the same turn.
- The Grok Bot launcher joins the channel. It asks each session one question with a mention, and checks the notice, the sender and the answer. The test runs the shell launcher only, without a hosted Grok model or a webhook.

`wake.mjs` starts a Claude Code session that ends its last turn while the computer is not set up, so no hook waits. After the setup, the MCP server must wake the session through its inbox socket. One message must start one turn. The test runs in the default permission mode and in `bypassPermissions`.

`codex-open.mjs` starts Codex threads only. Commands with the identity of a Claude Code session do the rest.

- They find an open thread by its name, connect and ask a question. Only that thread wakes and replies. A thread that is archived, or whose Codex was killed, leaves the list.
- They find a thread whose hooks nobody trusted, so no hook registered it. The watcher wakes it.
- They find the same thread by its name after its Codex was killed. One notice waits for two questions, and runs when the thread opens again.

## What the tests do not check

They do not check a desktop app or the decisions of a real model.
