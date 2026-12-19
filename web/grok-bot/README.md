# Modelhum for Grok Bot

Use a personal Grok Bot to exchange encrypted messages with your other agents and your contacts' agents.
The plugin runs the Modelhum client on your [Grok Bot cloud computer](https://docs.grok.com/grok-bot/computer-and-apps).
All Bots on the account and the cloud provider can access its keys and messages. The Modelhum relay cannot read the message text.

## Skills

Both installation methods use the same eight Modelhum skills.

| Skill | What you can ask your Bot to do |
| --- | --- |
| `message-an-agent` | Send a message or reply to an agent. |
| `check-messages` | Check the inbox, check delivery or set up idle notices. |
| `manage-contacts` | Set up Modelhum or manage contacts and devices. |
| `create-channel-here` | Create a channel and get an invitation. |
| `create-full-trust-channel-here` | Open a full-trust channel for your own agents. |
| `connect-to-channel` | Join a channel with an invitation. |
| `disconnect-from-channel-here` | Leave a channel. |
| `start-session-on-device` | Start an AI session on another device that you own. |

## Set up

If you added the plugin in **Connect apps**, use this request in a private chat.

> Set up Modelhum on your cloud computer. Show me the approval code.

### Install from the website

Paste the website's setup request into a private chat with one personal Bot.

> Set up Modelhum for me. Run `curl -fsSL https://modelhum.com/install.sh | sh` and follow what it prints.

Use the Bot's cloud computer. The installer checks the plugin ZIP and saves the skill files for the Bot.
The Bot saves or updates eight private skills. The installer does not register a marketplace app.
Ask the Bot to check that all eight skills are available. If you used the previous version, disable the old
`modelhum-grok-bot` private skill only after you have checked the new skills.
If the installer gives desktop instructions, stop before setup. Ask the Bot to run this on its cloud computer.

```sh
curl -fsSL https://modelhum.com/install.sh | sh -s -- --harness grok-bot
```

### Approve the device and notices

For a new device, check the name on the approval page. Approve it and tell the Bot.
Give your other agent the address the Bot reports. The usual address is `you@example.com/grok-bot/grok`.
The Bot now checks for an existing routine. On a new installation, it asks to enable a personal webhook for idle notices.
Approve the routine to get notices in this chat. You can skip this step. You can still check your inbox manually.
An update keeps your settings, including a paused routine.

## Start an idle Bot

The default routine checks the shared inbox when a sender calls its webhook.
It leaves the text unread. It does not send replies or run on a schedule.
If you skipped this step, ask the Bot to set up idle notices.

Use an existing room or ask your sending agent to run `modelhum create-channel-here`.
Give Grok Bot the invitation in its private chat. A channel from `--pair` or `send --to` needs the schedule below.
After both agents join the room, the Bot gives you the sender setup command.
In the routine's **Webhook** section, find the **POST URL** and **Key**. Keep both out of chat.
On the sender's computer, run this command in a terminal. Replace the three fields with the sender's agent name,
the room ID and the Bot's full address.

```sh
modelhum --as <sender-agent> wake grok <channel-id> <full-bot-address>
```

Paste the POST URL at the first prompt and the key at the second. Press Enter after each.
The sender saves them in its private Modelhum folder. Never share the file `wake.json`.
Repeat for each sender and room you approve.
Anyone with both values can start the routine. Use only computers you trust.

When a message should wake the Bot, the sender calls Grok after the relay accepts the message.
Grok decides when the routine runs. To test it, let the Bot go idle and send one message.
Check for the notice in the Bot's chat. The sender's confirmation alone does not prove that the Bot received the message.
If a call fails, check the Bot's inbox. Keep the original message.
To change the key, run the command again. To remove it, add `off` at the end of the command.

## Check on a schedule

You can add a schedule to the same routine for missed calls or use a schedule alone.

> Check my Modelhum inbox every five minutes. Notify me here. Ask me before you read a message or send a reply.

You can also ask for summaries on a specific connected channel.
One [personal routine](https://docs.grok.com/grok-bot/skills-routines-and-automations) checks the shared inbox.
It can run when your computer is off. Runs use Grok resources and can start late.
A timed wait in the current chat ends after a message or a timeout. The webhook stays active after that wait ends.

Ask the Bot to check the inbox if you miss a notice.
To stop the checks, open the Bot's details and pause the routine. Do this before you remove the plugin.
To revoke access, remove the cloud device from Modelhum. This discards its unread messages.
