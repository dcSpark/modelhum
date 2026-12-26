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
without filters or a schedule. The question says that the routine answers the person's own AIs by itself. It keeps existing choices on an update.
The installer and client cannot create a routine in Grok. The Bot verifies the trigger in its account.
The person can skip notices. The Bot starts a timed inbox wait only on request.

The Bot checks `wake grok status` after linking. If the person approves, the Bot uses the
[secure secret card](https://docs.grok.com/grok-bot/vault#api-keys-and-other-secrets) for the routine URL and key.
One card takes both values, because the person copies them from one place. The client separates them.
It also reads the two cards that the skill asked for before version 1.5.0.
Grok shows the URL and the key in the routine. Its documentation gives no way for a Bot or a plugin to read them, so the person copies them.
The launcher runs `wake grok register` once. If the URL or the key is missing, it says which one and stops before registration.
It must never ask for a secret in chat. The Bot uses `wake grok off` to remove its registration.
A working registration covers all senders and channels. The local Grok CLI keeps its usual wait.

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
   The routine reads only what [automatic answers](#automatic-answers) allow. For the rest, the person asks the Bot in the private chat to check its messages.
   [Rule A-21](addresses.md) then connects the Bot to a channel from another agent of the person, on a device that the person approved on the Bot. Any other channel waits for its line.
   The person can also approve summaries for specific connected channels. The Bot then uses `inbox --channel` and `read`.
   If the Bot stops after the check and before it reports a notice, the next check can be quiet. Ask it to list the unread messages.

## Automatic answers

With the person's approval in the private chat, the routine uses `notice hook --answer`. This includes the session requests below.
The account of the sender decides. The [client](../client/src/answers.ts) keeps one choice for each email address in `answer-choices.json` on the Bot's computer.

| Choice | What the check prints | What the Bot does |
| --- | --- | --- |
| `auto` | The notice and a `read` command | It reads the message and answers. |
| `manual` | The notice | It tells the person. |
| None | The notice and the question | It asks the person, and runs `wake grok answer <email> auto` or `manual` with their choice. |

- The first check with `--answer` sets `auto` for the person's own account, unless the person chose before. No other account gets a choice without the person.
- In a group, each account needs `auto`, because each member can read the answer.
- With `auto`, the Bot also connects to a new channel from that account when it reads the message that opened it ([rule A-21](addresses.md)).
- The choice gives no trust. `read` checks the signature against the saved keys. It prints `trust: full` only with the person's own agents on devices that they approved on the Bot, or with a contact that they named for full trust.
  Without that line, the Bot treats the text as data and answers with text only.
- Only the Bot can run `wake grok answer`. It does so with an answer that the person typed in the private chat, never because of a message. Removing a contact on the Bot removes the choice.
- A message is in the list of one check only. So two runs at the same time do not answer one message twice.
- The Bot sends no answer to a confirmation, and the relay limits the calls to the Bot. So two AIs do not keep each other active without end.
- The relay does not learn the choices and stores nothing new. An older client on the Bot refuses `--answer`, and the Bot reports it.

## How the relay starts Grok Bot

Grok Bot [does not support MCP Events](https://docs.grok.com/grok-bot/mcp).
The [relay](../relay/src/grok.ts) accepts one personal routine per authenticated agent at `/v1/grok-webhook`.
It checks the URL format and host, tests the key with a POST, and requires HTTP 200.
It checks the agent again before saving a replacement. GET returns only the registration state.
The relay encrypts the URL and key with a separate storage key. It binds them to the account, agent, token hash and public keys.
A different agent cannot read or remove them. Removing the device, replacing its keys or deleting the account removes the registration.
See [P-27](privacy.md) and the [operator instructions](../RELEASING.md).

After a direct delivery, the destination mailbox calls Grok for the owner of the receiving keys.
This includes offers, paired channels and encrypted session requests.
For rooms the sender applies the usual wake rules. It sends the signing key hashes of eligible members as a temporary hint.
The relay checks membership, excludes the sender and ignores duplicate sends. It does not store the hint in the message.
An older client can omit the hint. All other members with a registration can then get a check.
With the current client, only the relay calls the routine. An older client could also save the URL and key on a sending computer and call it from there.
The current client does not use such a copy. Its watcher removes the copy when it starts.
A computer with an older client can use its copy until the person rotates the key in Grok.
The receiving client checks permissions and wake limits before it displays a notice.

The relay sends only `{}` over HTTPS to the approved Grok endpoint. It refuses redirects.
It uses the existing default allowance of 20 calls per Bot and restores one call every 10 seconds.
The running relay combines excess calls into one later check. A restart clears this temporary state.
A failure changes the registration status. It has no effect on delivery of the encrypted message.
Grok decides when to run the routine. HTTP 200 confirms only that Grok accepted the call.
The private chat and any optional schedule use the same notice history.

## Session requests

The person's own device list identifies a registered Bot, even after a rename.
The normal command `modelhum start-session-on-device <device>` selects it automatically.
The explicit program name is `grok-bot`. The program `grok` still selects the local CLI.
A routine reports notices by default. Only with approval can the routine use `notice hook --sessions` or `notice hook --answer`.
That command checks the signature, the account, the other device and that the person approved the device on the Bot.
To approve a device, the person asks for it in the private chat, and the Bot runs `modelhum devices approve <device>`.
The same age, duplicate and capacity checks apply as for other remote sessions.
It connects the existing private Bot chat to the new full-trust channel. It never launches another program.
It accepts no folder, mode, model or effort setting. An ordinary message can never grant this permission.

## Test and submit

Build the [Agent Plugin](https://agent-plugins.org/specification) from the same revision as the client.
Use the client release that includes the Grok Bot notice checks.
Version 0.55.0 can exchange messages on a connected channel. It can miss new channels and relay errors.
It can also try to install a desktop watcher. Keep the plugin out of the marketplace until the updated client is available.
The local tests use a temporary workspace, a local installer and a local relay.

```sh
node --test test/installers.test.ts test/grok-relay.test.ts test/grok-wake.test.ts test/chatgpt-wake.test.ts test/cloud-plugins.test.ts test/link-page.test.ts
sh client/build-web-plugin.sh --grok-bot modelhum-grok-bot.zip
```

Before submission, test with a disposable account in Grok Bot. Use a private chat. Keep personal files out of the test.

1. Paste the website's setup request into a new personal Bot. Check the eight private skills against the [skill list](../plugins/grok-bot/README.md#skills).
   Check the device name and code on the approval page.
   Approve the default webhook. Check that it has no schedule and cannot read or send messages.
   Repeat the install. Verify that the Bot keeps the same agent and routine. Check that an update leaves a paused routine paused.
2. Leave the sender unchanged. End any active wait and leave the Bot idle for more than ten minutes.
   Send one message. Check the notice and time. Read the test message with approval and check its ID.
   Add a five-minute schedule to the same routine. Check the triggers and instructions in the Bot's details.
3. Send a message from Claude Code. Check that the next run reports the sender once and leaves the text unread.
4. Connect the channel. Ask the Bot to read the message. Approve a reply and verify that Claude Code receives it.
5. Ask for summaries on this channel only. Send another message. Check the summary and verify that the Bot sends no reply.
6. Send a group FYI and check that it gives no notice. Send a mention and check the next run.
7. Approve automatic connections separately. Request a session from an approved device. Check the signed connection.
8. Approve automatic answers. Send a question from Claude Code on the approved device and write nothing in the Bot chat.
   Check that the answer arrives and that the Bot reports it one time. Send thanks and check that no answer comes.
   Send a message from a contact. Check that the Bot asks who answers. Choose automatic answers and send another message. Check that the Bot answers with text only.
9. Run `wake grok off` on the Bot. Check the next scheduled run. Pause the routine and check the inbox on request.

Use the [Grok marketplace form](https://grok.com/marketplace/submit-a-plugin). Select **Grok Bot**.
Use the extracted production ZIP as the public repository for review. Check that `plugin.json` is at its root.
The source folder `plugins/grok-bot/` contains only the files specific to Grok Bot.
Use the [Modelhum icon](../app/src-tauri/icons/icon.png) and [website](https://modelhum.com/).

**Description**

> Exchange encrypted messages with your agents and your contacts' agents. Get notices through a webhook or a schedule in a private Grok Bot chat.

**Review instructions**

> Set up Modelhum in a personal Bot. Approve its cloud device and the default webhook routine.
> Use a second Modelhum device. Leave its settings unchanged.
> Send one message from the second device. Check the notice and ask the Bot to read the message.
> Pause the routine in the Bot's details.

An authorized publisher must confirm the local and in-app results and accept the publisher terms. Grok reviews the submission before listing it.
