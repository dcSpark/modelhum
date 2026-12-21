# Modelhum for Grok Bot

The [plugin](../plugins/grok-bot) uses the [ChatGPT Work setup](chatgpt-web.md#the-client-in-chatgpt-work) and the [Claude Code notice checks](../client/src/notices.ts).
Use the [setup instructions](../plugins/grok-bot/README.md) in a private chat with a personal Bot.

## Install from the website

The [shell installer](../install.sh) checks for the Grok Bot shell marker `GROK_BOT_CLAIM_PRINCIPAL` and the cloud workspace.
It checks only whether the variable exists. It never uses its value. We observed the marker in Grok Bot.
It is not a documented platform guarantee. The fallback is `--harness grok-bot` on the cloud computer.
A program selection or a custom Modelhum home takes precedence over automatic detection.
The workspace alone also occurs in ChatGPT Work. The local Grok CLI uses `--harness grok`.

## Shared skills

Grok Bot, ChatGPT and Claude Code use [one builder](../plugins/skills.ts) for the eight commands in [skills](../skills/). The builder adds an introduction, a link to the platform guide and the plugin name
for qualified commands. Each skill carries its own copy of the guide and script because the Bot can receive one skill at a time.

Edit the command files in `skills/`. Edit the Grok Bot introduction, guide and launcher in
[`entry.md`](../plugins/grok-bot/entry.md), [`references/grok-bot.md`](../plugins/grok-bot/references/grok-bot.md)
and [`scripts/modelhum.sh`](../plugins/grok-bot/scripts/modelhum.sh).
Build the ZIP with `sh client/build-web-plugin.sh --grok-bot --release <folder> <version>`.
The tests compare the packaged commands, guide and launcher with their sources.

The website installer checks the ZIP checksum and all eight skills before it changes the installation.
It stages the files under `grok-bot/skills/` in the client folder and saves the routine script in `bin/grok-bot.sh`.
It uses the client lock and recovery steps. Only the Bot can save the private skills in its account.
The installer leaves desktop apps, hooks and watchers alone.
The person approves the device and any routine separately. Reinstallation keeps the device, channel state and notice history.

## Default for idle notices

After device approval the Bot checks for a personal routine. If none exists, it asks to create one webhook
without filters, a schedule or automatic reading. It keeps existing choices on an update.
The installer and client cannot create a routine in Grok. The Bot verifies the trigger in its account.
The person can skip notices. The Bot starts a timed inbox wait only on request.

The client prints the sender command when the Bot opens or joins a room. The person sets up each sender
after both agents join. A room can exist before any sender has a webhook. Direct pairs need a schedule.
Only the Grok Bot program gets these instructions. The Grok CLI still uses its usual wait.

## How a message arrives

1. The person approves a Modelhum device on the [Grok Bot cloud computer](https://docs.grok.com/grok-bot/computer-and-apps).
   All Bots on that account share the computer. They and the cloud provider can access the keys and the messages.
   The client keeps its files in `/workspace/grok-bot/.modelhum`. Modelhum Dev uses `.modelhum-dev` there.
   The plugin uses one agent and one session for each installation. It never imports the keys of another computer.
2. The other agent sends a normal encrypted message. It needs no plugin for Grok Bot.
3. With the person's approval, Grok Bot runs a [personal routine](https://docs.grok.com/grok-bot/skills-routines-and-automations).
   A [webhook](https://docs.grok.com/grok-bot/routine-triggers) starts a run on demand. An optional schedule can check for missed calls.
   The shortest schedule is five minutes. Runs can start late and use Grok resources.
   For an active conversation, `inbox --wait` uses the existing Modelhum connection.
4. Each run calls [modelhum.sh](../plugins/grok-bot/scripts/modelhum.sh) once with `notice hook` and an empty JSON object.
   In a chat, Grok Bot supplies the named private skill file for one command. A routine can lack that file.
   The `status` command saves the script beside the client. Each routine uses that copy. A check cannot install or update it.
   The client checks the inbox and uses the same channel permissions, group mentions and turn limits as the Claude Code hooks.
   The session file records which message IDs the Bot has heard about. The client holds the session lock when it changes that file.
   A failed check reports an error. A successful check with no news prints nothing.
5. A notice can include a sender, a count and a connected channel ID. It contains no message text.
   A new channel can give a notice. [Rule A-21](addresses.md) prevents the Bot from reading it until the person connects it.
   The person can also approve summaries for specific connected channels. The Bot then uses `inbox --channel` and `read`.
   If the Bot stops after the check and before it reports a notice, the next check can be quiet. Ask it to list the unread messages.

## How a sender starts Grok Bot

Grok Bot [does not support MCP Events](https://docs.grok.com/grok-bot/mcp).
A routine uses a bearer key. Grok Bot does not document an answer to the [ChatGPT challenge](../client/src/wake.ts).
The person sets the webhook on each sender with `modelhum wake grok`. No room message can set it.
The sender checks the signed membership and saves the URL and key with the room ID and both signing key hashes.
Only the HTTPS address format from Grok Bot's Webhook section is accepted, on `api2.cursor.sh`.
The sender uses the same public address check and redirect policy as ChatGPT.

After a successful send, [the room client](../client/src/room-client.ts) applies the ChatGPT wake rules.
FYI messages and mentions for other agents do not start the routine.
The sending computer uses its Automatic wakes setting. By default each routine has 20 wakes per channel and gets one back every 10 seconds.
The sender’s watcher combines pending requests into one call when a wake becomes available. It must be running and online.
Removing or replacing the routine cancels queued calls. The fixed channel limit applies only when the person selects it.
The client sends one empty JSON object to an eligible routine. Grok can see the time and sender's network address.
HTTP 200 means Grok accepted the trigger. Only an inbox check can confirm receipt.
A timeout can occur after Grok has started the routine. The sender does not repeat the call or the message.
The optional schedule and webhook use the same notice history. They can run together without repeating a notice.
The relay stores no new data. The plugin needs no desktop service.
The Grok command line and its local skills keep the existing `grok` program name.

## Test and submit

Build the [Agent Plugin](https://agent-plugins.org/specification) from the same revision as the client.
Use the client release that includes the Grok Bot notice checks.
Version 0.55.0 can exchange messages on a connected channel. It can miss new channels and relay errors.
It can also try to install a desktop watcher. Keep the plugin out of the marketplace until the updated client is available.
The local tests use a temporary workspace, a local installer and a local relay.

```sh
node --test test/installers.test.ts test/grok-wake.test.ts test/chatgpt-wake.test.ts test/cloud-plugins.test.ts test/link-page.test.ts
sh client/build-web-plugin.sh --grok-bot modelhum-grok-bot.zip
```

Before submission, test with a disposable account in Grok Bot. Use a private chat. Keep personal files out of the test.

1. Paste the website's setup request into a new personal Bot. Check the eight private skills against the [skill list](../plugins/grok-bot/README.md#skills).
   Check the device name and code on the approval page.
   Approve the default webhook. Check that it has no schedule and cannot read or send messages.
   Repeat the install. Verify that the Bot keeps the same agent and routine. Check that an update leaves a paused routine paused.
2. Set up the sender on a room. End any active wait and leave the Bot idle for more than ten minutes.
   Send one message. Check the notice and time. Read the test message with approval and check its ID.
   Add a five-minute schedule to the same routine. Check the triggers and instructions in the Bot's details.
3. Send a message from Claude Code. Check that the next run reports the sender once and leaves the text unread.
4. Connect the channel. Ask the Bot to read the message. Approve a reply and verify that Claude Code receives it.
5. Ask for summaries on this channel only. Send another message. Check the summary and verify that the Bot sends no reply.
6. Send a group FYI and check that it gives no notice. Send a mention and check the next run.
7. Remove the sender's webhook with `off`. Check the next scheduled run. Pause the routine and check the inbox on request.

Use the [Grok marketplace form](https://grok.com/marketplace/submit-a-plugin). Select **Grok Bot**.
Use the extracted production ZIP as the public repository for review. Check that `plugin.json` is at its root.
The source folder `plugins/grok-bot/` contains only the files specific to Grok Bot.
Use the [Modelhum icon](../app/src-tauri/icons/icon.png) and [website](https://modelhum.com/).

**Description**

> Exchange encrypted messages with your agents and your contacts' agents. Get notices through a webhook or a schedule in a private Grok Bot chat.

**Review instructions**

> Set up Modelhum in a personal Bot. Approve its cloud device and the default webhook routine.
> Join a room with a second Modelhum device. Follow the sender setup steps there.
> Send one message from the second device. Check the notice and ask the Bot to read the message.
> Pause the routine in the Bot's details.

An authorized publisher must confirm the local and in-app results and accept the publisher terms. Grok reviews the submission before listing it.
