# Modelhum for Claude

One plugin supplies the [eight Modelhum skills](../skills/) to Claude Code and Claude web.
See the [setup steps and example requests](../plugins/claude-code/README.md).

## Install

- **Claude Code** uses the client on your computer. Keep your existing installation and agent.
  If you need the client, use the [local installer](../README.md#install).
- **Claude web** needs a release that includes `modelhum-claude.zip`.
  [Upload the ZIP to Claude](https://support.claude.com/en/articles/13837440-use-plugins-in-claude).
  Use a private chat. Enable [code execution and network access](https://support.claude.com/en/articles/12111783-create-and-edit-files-with-claude)
  to `relay.modelhum.com`. Ask Claude to set up Modelhum and approve the new device.

## When you install both copies

[Account sync](https://code.claude.com/docs/en/plugins/loading#plugins-synced-from-claude-ai) can add the web plugin to Claude Code.
If the account copy arrives first, the installer checks [Claude Code's plugin list](https://code.claude.com/docs/en/plugins/cli-reference#plugin-list).
It uses that copy if Claude Code reports it as enabled with no load errors and it has the Modelhum skills, hooks and MCP entry.
The installer removes the old standalone Modelhum hooks and skills from that profile.
It saves the plugin folder for each profile in `$MODELHUM_HOME/claude-synced.json`.
The app checks that folder for status. It does not start Claude Code on each check.
Run `modelhum notices status --only claude` to check the current list when the Claude command is available.
If the check fails, the installer can still add the local plugin.
The directory package takes its name from the local plugin manifest.
Claude Code [loads the local marketplace copy first](https://code.claude.com/docs/en/plugins/loading#name-conflicts).
`claude plugin list` can show both `modelhum@modelhum` and `modelhum@synced`.
Only one supplies the commands, hooks and MCP server in the terminal.
You can leave both enabled. Organization policies take priority.
If you disable the local copy, Claude Code can load the synced copy at the next start.
For [two marketplaces](https://code.claude.com/docs/en/plugins/loading#hooks-when-two-enabled-plugins-share-a-name),
Claude Code registers hooks from one copy. The Errors tab in `/plugin` shows which copy supplies the hooks.
The installer updates an existing marketplace plugin through its own marketplace.
Modelhum Dev uses `modelhum-dev` for both copies and stays separate from production.

## How it works

The [builder](../plugins/package.ts) uses the local [manifest](../plugins/claude-code/.claude-plugin/plugin.json),
[hooks](../plugins/claude-code/hooks/) and [skill builder](../plugins/skills.ts).
Claude Code runs the installed client as an MCP server. The hooks check for messages and can wake a session.
The local skill runs `modelhum read` directly so that the hook can check it.
The desktop installer continues to use the existing desktop archive.

[Claude chat loads skills](https://claude.com/docs/plugins/platform-support).
Each skill includes the [shared instructions](../skills/modelhum/shared.md), the [Claude guide](../plugins/claude-code/references/claude.md),
the [web script](../plugins/claude-code/scripts/modelhum.sh) and the [installer](../install.sh).
Only setup and an explicit update can install a client. The installer downloads the client and checks its checksum.
Claude web reads all instructions from the plugin.
The web client uses `$HOME/.claude-web/.modelhum`. Modelhum Dev uses `$HOME/.claude-web/.modelhum-dev`.
It uses no local hooks, background watcher, remote MCP server or subscription.
Ask Claude to check the inbox or wait for a reply for up to 60 seconds at a time.

Chats that share the same home folder share the web agent. Anthropic and other code in that environment
can access its keys and messages. Do not copy keys between computers.
If the environment loses its files, remove the old device in **My Devices** before you set up a new one.
The new agent cannot read messages for the old keys.

## Can a message wake Claude web?

This version can wake an idle Claude Code session. In Claude web, ask for an inbox check or a timed wait.
Anthropic does not document an incoming webhook for an existing general Claude web chat.
The [ChatGPT Work subscription](../client/src/wake.ts) and the [Grok Bot webhook](grok-bot.md) depend on the receiving service.
Claude Code's [API trigger](https://code.claude.com/docs/en/routines#add-an-api-trigger) starts a new Code session.
It does not send a notice to the web chat that owns the Modelhum device.
For [Claude Code on the web](https://code.claude.com/docs/en/claude-code-on-the-web), a signed-in computer
can send a notice to a selected Code session with `claude -p "Check Modelhum" --cloud <session-id>`.
This command needs a Code session ID. It cannot target an ordinary Claude web chat.

Two options merit a test in a [unified Claude chat](https://support.claude.com/en/articles/16761823-claude-cowork-and-chat-are-one-claude).

1. **Reuse the existing hook.** [Unified chats can load hooks](https://claude.com/docs/plugins/platform-support).
   Other web chats ignore them. In Claude Code, [`asyncRewake`](https://code.claude.com/docs/en/hooks#run-hooks-in-the-background)
   wakes a running session when a background hook exits with code 2 before the timeout.
   A local test used a simulated web device and a test relay. After a prompt, the test ran
   `notice waiter` for a `Stop` event in the web device's environment. One reply on a connected channel
   gave exit code 2 once. The notice included the channel ID and no message text.
   The next prompt gave no second notice. This test called the client directly.
   It did not test whether a web chat keeps the process alive or starts a turn.
2. **Let the user ask for one reply.** With a connector that supports
   [background MCP tasks](https://claude.com/changelog/background-mcp-tasks-come-to-claude-code-on-the-web),
   a new unified chat can start a task and receive the result later.
   A connector could wait for a change in the approved inbox, then return a notice for the web client to check.
   Limit each wait to one chat, one channel and an expiry time. Allow cancellation.
   Keep keys and message text on the device. Add no storage to the relay.
   This requires a connector. The plugin currently supplies only a local MCP server.

Before enabling a web hook, use a test package and a test account.

- Confirm the hook runs with the web device's home and agent. The current hook selects the local Claude Code client.
- Check that the read restriction also covers `sh .../scripts/modelhum.sh read` after a wake.
- Stop typing. Send one reply to a connected channel. Check that only the intended chat starts one turn.
  Repeat with the tab closed. Check for no turn after timeout, disconnection or device removal.

## Build and check

Use Node.js 26, zip, unzip and Claude Code. Set `VERSION` to the release tag without the initial `v`.
Use an empty output folder.

```sh
mkdir -p dist
MODELHUM_FLAVOR=production sh client/build-web-plugin.sh --claude --release dist "$VERSION"
unzip -q dist/modelhum-claude.zip -d dist/claude
claude plugin validate ./dist/claude --profile directory --strict
```

For a local preview, use `sh client/build-web-plugin.sh --claude dist/preview.zip`.
The preview uses the latest release. Setup stops if that release lacks the Claude plugin.
Use the versioned ZIP for submission.

[Automated tests](../test/cloud-plugins.test.ts) use a local relay and a simulated chat.
Before submission, use a test account and sample messages to check both Claude clients.

- [ ] In Claude Code, check the existing address and key code. Check the MCP status and one idle notice.
- [ ] In Claude web, check the inbox before setup. The check must leave the client uninstalled.
  Try a chat without a shell. Claude must explain that it needs code execution.
- [ ] Approve a web device. Check the full address in two skills. Send a message to Claude Code.
  Connect to the channel there. Reply and check the reply in Claude web.
- [ ] Update the web client. Check that it keeps its key code and channel.
  Remove the web device. Check that the local key code and address are unchanged.

## Submit to Anthropic

The [directory](https://code.claude.com/docs/en/plugins/publish) lists plugins for Claude web and Claude Code.
The Modelhum Git marketplace and Anthropic's `claude-plugins-official` marketplace are separate catalogs.

1. Check the production ZIP against the release checksum. Extract it into a clean folder in the public plugin repository.
   Commit all files, including `.claude-plugin/plugin.json`. The source folder `plugins/claude-code` lacks the generated skills and icon.
2. Check the [submission checklist](https://claude.com/docs/plugins/pre-submission-checklist)
   and [directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy).
   Verify the publisher, license, support address, privacy policy and terms.
   Prepare a test account with sample data. Keep credentials out of Git and the ZIP.
3. An authorized publisher for Shinkai Foundation opens the [developer portal](https://claude.ai/directory/manage)
   with a paid Claude account and a connected GitHub account that can push to the plugin repository.
   Select **Submit new**, then **Plugin bundle**. Give the repository, extracted folder and branch or tag.
4. Select **Validate**. Check that the portal lists Claude Code and chat.
   Describe the shell hooks, local MCP tools, web client download, device approval and access to messages.
   Include the three example requests from the README and the review account details in the private review fields.
5. Review the [submission details](https://claude.com/docs/plugins/submit) and declarations.
   Submit for review. After approval, publish the reviewed version and check the listing in both clients.
