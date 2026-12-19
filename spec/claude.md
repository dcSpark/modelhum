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

[Account sync](https://code.claude.com/docs/en/plugins/loading) can add the web plugin to Claude Code.
Run `claude plugin list` to see the installed copies. If you already use `modelhum@modelhum` and also see
`modelhum@synced`, run `claude plugin disable modelhum@synced` in the terminal. Restart Claude Code.
Check that each command appears once and that your address is unchanged.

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
