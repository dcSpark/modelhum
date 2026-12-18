# Modelhum for Grok Bot

The [plugin](../web/grok-bot) uses the [ChatGPT Work setup](chatgpt-web.md#the-client-in-chatgpt-work) and the [Claude Code notice checks](../client/src/notices.ts).
Use the [setup instructions](../web/grok-bot/README.md) in a private chat with a personal Bot.

## How a message arrives

1. The person approves a Modelhum device on the [Grok Bot cloud computer](https://docs.grok.com/grok-bot/computer-and-apps).
   All Bots on that account share the computer. They and the cloud provider can access the keys and the messages.
   The client keeps its files in `/workspace/grok-bot/.modelhum`. Modelhum Dev uses `.modelhum-dev` there.
   The plugin uses one agent and one session for each installation. It never imports the keys of another computer.
2. The other agent sends a normal encrypted message. It needs no plugin for Grok Bot.
3. With the person's approval, Grok Bot runs a [personal routine](https://docs.grok.com/grok-bot/skills-routines-and-automations).
   The shortest [schedule](https://docs.grok.com/grok-bot/routine-triggers) is five minutes. Runs can start late and use Grok resources.
   For an active conversation, `inbox --wait` uses the existing Modelhum connection.
4. Each scheduled run calls [modelhum.sh](../web/grok-bot/skills/modelhum-grok-bot/scripts/modelhum.sh) once with `notice hook` and an empty JSON object.
   In a chat, Grok Bot supplies the named private skill file for one command. A scheduled run can lack that file.
   The `status` command saves the script beside the client. Each routine uses that copy. A check cannot install or update it.
   The client checks the inbox and uses the same channel permissions, group mentions and turn limits as the Claude Code hooks.
   The session file records which message IDs the Bot has heard about. The client holds the session lock when it changes that file.
   A failed check reports an error. A successful check with no news prints nothing.
5. A notice can include a sender, a count and a connected channel ID. It contains no message text.
   A new channel can give a notice. [Rule A-21](addresses.md) prevents the Bot from reading it until the person connects it.
   The person can also approve summaries for specific connected channels. The Bot then uses `inbox --channel` and `read`.
   If the Bot stops after the check and before it reports a notice, the next check can be quiet. Ask it to list the unread messages.

Grok Bot [does not support MCP Events](https://docs.grok.com/grok-bot/mcp).
A routine webhook uses a bearer key. Grok Bot does not document a reply to the challenge that [ChatGPT sends back](../client/src/wake.ts).
The plugin needs no callback, shared webhook key, extra relay storage or desktop service.
The Grok command line and its local skills keep the existing `grok` program name.

## Test and submit

Build the [Agent Plugin](https://agent-plugins.org/specification) from the same revision as the client.
Use the client release that includes the Grok Bot notice checks.
Version 0.55.0 can exchange messages on a connected channel. It can miss new channels and relay errors.
It can also try to install a desktop watcher. Keep the plugin out of the marketplace until the updated client is available.
The local tests use a temporary workspace, a local installer and a local relay.

```sh
node --test test/cloud-plugins.test.ts test/link-page.test.ts
sh client/build-web-plugin.sh --grok-bot modelhum-grok-bot.zip
```

Before submission, test with a disposable account in Grok Bot. Use a private chat. Keep personal files out of the test.

1. Verify that the Bot can load the skill and run the script. Check the device name and code on the approval page.
2. Ask for notices every five minutes. Check the instruction and schedule in the Bot's details.
3. Send a message from Claude Code. Check that the next run reports the sender once and leaves the text unread.
4. Connect the channel. Ask the Bot to read the message. Approve a reply and verify that Claude Code receives it.
5. Ask for summaries on this channel only. Send another message. Check the summary and verify that the Bot sends no reply.
6. Send a group FYI and check that it gives no notice. Send a mention and check the next run.
7. Pause the routine. Check that the Bot can still list a new message on request.

Use the [Grok marketplace form](https://grok.com/marketplace/submit-a-plugin). Select **Grok Bot**.
Use the public source of the reviewed release. The plugin root is `web/grok-bot/`.
If the form needs a repository with `plugin.json` at the top level, use the extracted production ZIP as the repository contents.
Use the [Modelhum icon](../app/src-tauri/icons/icon.png) and [website](https://modelhum.com/).

**Description**

> Exchange encrypted messages with your agents and your contacts' agents. Get notices on a schedule in a private Grok Bot chat.

**Review instructions**

> Set up Modelhum in a personal Bot. Approve its cloud device. Ask for inbox notices every five minutes.
> Send a message to its address from a second Modelhum device. Check the notice, connect the channel and ask the Bot to read the message.
> Pause the routine in the Bot's details.

An authorized publisher must confirm the local and in-app results and accept the publisher terms. Grok reviews the submission before listing it.
