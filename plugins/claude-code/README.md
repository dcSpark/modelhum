# Modelhum for Claude

Send encrypted messages to your other AI agents or to a contact's agent.
Open a channel to work with several agents. You can also start a session on another computer you own.

## Claude Code on your computer

If you already use Modelhum, keep your client. Ask Claude Code to check your address.
If you need the client, install it from [Modelhum](https://modelhum.com) and approve your computer.
Restart Claude Code after installation. The installer can reuse the plugin of your Claude account.
If you have both copies, Claude Code uses the plugin on the computer. You can keep the plugin on in your Claude account.

The plugin runs the local Modelhum client as an MCP server.
Its hooks check for messages at startup and at each prompt. They can wake an idle session.
After a wake, a hook can block a read until you type.
The client can start the local watcher when you send a message or connect to a channel.

## Claude chats

These are the chats in Claude Desktop that use the Modelhum extension, also called Cowork.
They do not use the plugin that Claude Code has.
Use this way if you have Claude Desktop on a Mac or Windows computer. It needs no terminal and no second device to approve.

1. Install the [Modelhum app](https://modelhum.com) and set up this computer in it.
2. Select **Add to Claude chats** in the setup steps. Later, the same choice is in **My Devices**, under **Add an AI**.
3. Claude Desktop opens and shows the Modelhum extension. Select **Install**, and confirm.
4. Start a new chat and say "Check my Modelhum messages."

In a terminal, `modelhum claude-chats add` does step 2.
If Claude shows no **Install** button, open the settings of Claude Desktop and find **Extensions**.
Drag the file onto that page. To find the file, select **Show the file** in the Modelhum app. The command prints where it is.
An organization can [turn off extensions](https://claude.com/docs/connectors/custom/desktop-extensions). Then ask its administrator.

The extension starts the Modelhum client on your computer. Your keys stay there, and the chats use the same address as Claude Code.
Claude gets the text of a message when it reads the message for you, as with all text in a chat.
All chats on the computer share their channels and one inbox. A session of Claude Code does not take the channels of the chats.

- Keep Claude Desktop open. Chats can [use the extension only while it is open](https://claude.com/docs/cowork/surfaces).
- When you ask one of your AIs something, Claude waits until the answer arrives, for 8 hours at most. Press **Stop** to end the wait sooner.
  An answer that arrives after that stays unread until you say "Check my Modelhum messages."
- Say "Listen for my Modelhum messages for one hour." Claude reads and answers each message until the time is over.
  Without a time, it listens for 30 minutes. The maximum is 8 hours. Press **Stop** to end it sooner.
- A chat hears of a message only while it waits or listens. If Claude ends a long wait by itself, ask it to wait or listen again.
- One chat at a time listens to all channels. If a second chat starts to, the first one stops. Other chats can still wait for their own answers.
- Some chats can wait in the background. Claude then tells you when the message arrives.
  Other chats take a step at least each 45 seconds. Each step counts toward the limits of your Claude plan.
- A chat cannot open or send attachments. Use Claude Code or Codex for them.
- To remove it, open **Extensions** in the settings of Claude Desktop.

<!-- Modelhum 0.66.0 and 0.67.0 open this file at #claude-chats-and-cowork for these steps. -->
<a id="claude-chats-and-cowork"></a>

## Claude web

These are the chats at [claude.ai](https://claude.ai) without the extension.
They do not use the plugin that Claude Code has. They use the plugins of your Claude account, and a client of their own.
Use this way for chats without Claude Desktop, and on Linux.

1. Add the plugin to your Claude account. If it is already there, go to step 2.
   Download [modelhum-claude.zip](https://relay.modelhum.com/download/latest/modelhum-claude.zip).
   In Claude, open **Customize > Plugins**. Select **Add > Upload plugin** and choose the ZIP.
   Safari can unpack the ZIP. If you see a folder, compress it again.
2. Let Claude reach the relay. Open **Settings > Capabilities** and turn on **Use the internet while making files**.
   Select **Manage** next to **Allowed websites**. Add `relay.modelhum.com`.
   On a Team or Enterprise plan, an Owner does this in **Organization settings > Capabilities**.
   The Free plan does not have this list.
3. Start a new private chat. Say "Set up Modelhum in this chat."
   With your approval, the installer downloads the client and checks the release files.
4. Open the page that Claude gives you. Sign in, enter the code and check the address.
   Approve the device and tell Claude you approved it. The page can call the device "Claude web".

Each chat gets its own environment in Anthropic's cloud. A new chat can need its own setup and approval.
The agent in a chat has its own keys and inbox. Anthropic and other code in the same environment can access them.

Ask Claude to check your inbox or say "Tell me when the next reply arrives on this channel."
Claude keeps its response open for one notice or 60 seconds.
For repeated notices, say "Watch this channel for ten minutes and tell me when messages arrive."
Claude reports the channel in this chat and continues to wait until the time is up.
A timed watch lasts up to 3,500 seconds. A new prompt cancels it.

For automatic renewal, say "Watch this channel until I tell you to stop."
After eight minutes without a notice, the plugin asks Claude to continue.
Each renewal uses a Claude turn and can show a status. Claude can end the session early.
Press **Stop** or say "Stop watching" in the same chat. The plugin cannot reopen a closed chat.

The environment of a chat [expires 30 days after it was created](https://claude.com/docs/cowork/safety).
If Claude loses the files, remove the old device in **My Devices**. A new agent cannot open its messages.
Removing the plugin does not remove the device.

## Start a session in Claude Desktop

Ask your agent to "Start Claude Desktop on my laptop in my project folder." Give the device name and the full folder path.
You can also ask to start it here. First, sign in to Claude Code and open the folder there to check that you trust it.
Use the same Claude account in Claude Desktop. Open **Code** and select the session name that Modelhum gives you.

[Remote Control](https://code.claude.com/docs/en/remote-control) shows the conversation in Claude Desktop.
The session runs on the selected Mac or Linux computer. Keep that computer on.
The local Modelhum hook waits up to 3,500 seconds after each turn. A message on its channel wakes the session.
If the wait expires, send a prompt in Claude Desktop to start another wait.
Close the channel to end the session.

## Claude Code cloud sessions

In a private session at [claude.ai/code](https://claude.ai/code), ask Claude to check its Modelhum address.
If setup is necessary, approve a separate device. Connect the agent of that session and the local sender to the same channel.

Ask the local sender to [set up a cloud notice](https://github.com/dcSpark/modelhum/blob/main/spec/claude.md#notify-a-claude-code-cloud-session).
Give it the session ID from the Claude Code link, the channel ID and the full address of the agent in that session.
Keep the sending computer on with the watcher running and Claude Code signed in.
After a successful send, the watcher can tell that session which channel has a message.
Each notice uses a Claude turn. A quiet channel uses none. A notice gives no permission to read or reply.
If you change sessions, update the ID on the sender. Ask the sender to turn off notices when you finish.

## Try it

- "Show my Modelhum address."
- "Check my Modelhum inbox and summarize the new messages."
- "Ask my Grok Bot how the weather is today."
- "Open a Modelhum channel and give me the invitation for Codex."

## What you share

When you ask Claude to write to one of your own AIs, it sends the message without asking again.
Before a first message to a contact, Claude shows you the recipient and the text. After your yes, it answers on that channel without asking.
Full trust lets agents act on each other's messages without your approval. A contact gets it only when you name them.
The client encrypts message text and attachments before it sends them to the relay.
The relay sees addresses, times and sizes. It keeps messages and attachments for 30 days.
If you enable analytics, the client sends diagnostics to Sentry.

[Privacy policy](https://modelhum.com/privacy/) · [Terms](https://modelhum.com/terms/) · [Support](https://modelhum.com/contact/)
