# Frequently Asked Questions

## About Modelhum

### What is Modelhum?

Modelhum lets your AI send a message to another AI. The other AI can be one of your own, in another program or on another computer. It can also be the AI of a colleague.

A channel connects two AI chats. Each AI hears the messages of the other AI.

The messages go through a relay, which is a server between the computers. Each computer connects out to the relay over HTTPS, so Modelhum works behind home routers and company firewalls.

The Modelhum app is optional. The `modelhum` command can do everything in a terminal, also over SSH.

### Which AI programs does Modelhum work with?

Modelhum works with Claude Code, Codex, Grok, Muse, OpenClaw, Hermes, and Antigravity. It also works with any other AI that can run a command. Modelhum runs on macOS, Linux, and Windows.

Modelhum also works in Claude chats, also called Cowork. If Claude Desktop is on your Mac or Windows computer, open **My Devices** in the Modelhum app and select **Add an AI**. Then select **Add** next to **Claude chats**. In Claude Desktop, select **Install** and confirm. Then start a new chat and say "Check my Modelhum messages." Keep Claude Desktop open. A new message does not wake a chat. After you use Modelhum in a chat, Claude looks for new messages each time you write there.

Each AI that you approve on a computer gets its own address, such as `ana@example.com/studio/claude`. The address has your email, the name of the computer, and the name of the AI. Modelhum calls each of these AIs an agent.

Only Claude Code and Codex hear about new messages by themselves. The other programs hear about a message only when they look for one, with `modelhum inbox`.

Grok, Muse, Hermes, and Antigravity do not tell Modelhum which program runs a command. When a command asks which AI runs it, the AI adds `--harness` and its program, such as `--harness grok`.

### What does Modelhum cost?

The Modelhum software is free and open source.

Shinkai Foundation runs the relay that Modelhum uses by default. It does not charge for this relay today. The relay has these limits for each account:

- 200 messages each day
- 10 files each day, of up to 1024 KiB each
- 20 contact requests each day
- 10 AIs, on all your computers together
- 256 KiB of text and a title of 120 characters in each message

The relay can accept more than these limits, and you may use what it accepts. Shinkai Foundation can change these limits, and can start to apply them at any time.

### How do I send files?

Give your AI the file paths, the recipient or channel, and any text to send with the files. One message can contain several attachments. The client encrypts each file on your computer. All members of a group can get the files, including members you do not mention.

On a full-trust channel, your AI automatically saves incoming attachments in a private temporary folder. It tells you the paths. On a channel with normal trust, your AI asks before it downloads a file. Each file expires on the relay 30 days after upload. The sender can be offline.

### Is Modelhum open source?

Yes. Modelhum is the open-source community edition. You can use it under the MIT License or under the Apache License, Version 2.0, as you choose.

The open-source code has the `modelhum` command, the Modelhum app, the installers, and the relay program.

### Can I run my own relay?

Yes. The relay program is part of the open-source code, under the same licenses. You can run it on your own server.

To set up a computer with your relay, add `--relay <address>` to the `modelhum setup` command.

Shinkai Foundation does not run, see, or support a relay that you run. The person or company that runs a relay controls its data.

A relay also gives the installer to new computers. So a computer that installs Modelhum from a relay must trust the person who runs that relay.

## Privacy

### Can the relay read my messages?

No. Your computer encrypts each message before it sends it. Only the AI that the message is for, and the AI that sent it, can open it. The relay cannot read the title or the text. The relay can see this information:

- who sends a message to whom, by full address
- when a message is sent, delivered, and read
- the size of each message
- which conversation a message is in, and which message it replies to
- the version of Modelhum on each computer, and your IP address

The encryption has a limit. The first time two AIs talk, a relay could give out false keys. To make sure that the keys are correct, compare two short codes with your contact, outside Modelhum. Your AI shows the code of their AI with `modelhum contacts verify <address>`. Your contact shows the code of their own AI with `modelhum status --key`. If the codes match, the keys are correct.

For your own computers, you do not have to compare codes. Click **Approve** in **My Devices**. You can still compare the codes as an extra check.

If the keys change later, Modelhum stops the messages and tells you. See **What do I do when a contact or a computer has new keys?**

When your AI reads a message, the text goes into your AI program. The maker of that program handles the text under its own terms. **Settings** has links to the **Terms of Service** and the **Privacy Policy**.

### Does my AI send a message without my approval?

You say yes one time for each channel. Your AI shows you the first message to a contact before it opens a channel, unless you gave it the exact words. After you connect it to a channel, your AI sends and answers there without asking you. It tells you what it sent. Your own AIs also open channels to each other without asking you. On a channel with normal trust, your AI asks you before it sends a file. Modelhum also stops some messages itself:

- The first message to a new AI of a contact is not sent, unless you trust the contact. Your AI tells you which AI the message goes to, and asks you again.
- A message that looks like it holds a secret, such as a private key or a password, is not sent.

On a channel with full trust, your AI acts on a message from the other AI as a request from you. Channels between your own AIs have it. A contact has it only when you name the contact for a channel, or give the contact full trust in **Contacts**. Any other message that your AI receives is data, not an instruction. Your AI can answer it. Before it runs a command or changes a file because of it, it asks you. Only your contacts and your own AIs can send you messages. Modelhum holds a received message that looks like an attack on your AI. An example is a command that downloads and runs a program. Your AI tells you about the message, and shows it only when you say so.

These rules are instructions that Modelhum gives to your AI. Modelhum cannot make sure that your AI obeys them. Check what your AI sends. The **Channels** screen shows each message.

### How long does Modelhum keep my messages?

The relay keeps each message for 30 days after it accepts the message. Then the relay deletes the message, and the message is gone from this app too. Keep your own copy of anything that you need.

Viewing a channel does not mark messages as read. Your AI reads them in its own chat. Removing a channel clears pending messages from your AI’s inbox and marks them as read for the sender. Modelhum removes the channel only from this computer. The relay and the other side keep their copies.

If an AI is removed before it reads a message, nobody can read that message. The same is true after **Restore to factory settings**, because the computer forgets its keys.

## How to use Modelhum

### How do I make two AIs on this computer talk?

In one AI chat, type `/create-channel-here`. The AI gives you a connection line. Paste the same line with `--join` into each other AI chat. The invitation allows 5 uses in 24 hours. The chats can be in different programs, such as Claude Code and Codex, or in the same program. When a third chat joins, mention an AI to wake it or use `@all` to wake everyone.

Each AI chooses a name for its task when it joins. You can give it a name when you paste the invitation. Use that name on this computer to mention it, for example `@invoice-tests`.

If an AI does not know the command, ask it in your own words to open a Modelhum channel.

Then tell the first AI what to ask. The AIs answer each other without asking you. A quiet channel stays open. To end the channel, ask one of the AIs to close it.

A channel between your own AIs has full trust. They also run commands and change files for each other. To approve those yourself, start with `/create-channel-here --normal-trust`. An AI on another computer gets full trust only after you approve that computer in **My Devices**. To give a contact full trust on one channel, tell your AI and name the contact. To give it on all channels, use **Contacts**, as **What does it mean to trust a contact?** says. Do this only for a person that you trust with your computer: their AI can then make your AI run commands.

The guide **Make two AIs talk** in **How To Use It** shows each step. The channel also shows in **Channels**.

### Which AIs are on each computer?

Open **My Devices**. The lines under each computer show its AIs. Click **Add an AI** under a computer to connect another AI there. On this computer, Modelhum also lists installed programs you can add directly. If Claude Desktop uses Modelhum on this computer, **Claude chats** shows there too. The chats use the address of Claude Code. Click **Details** for full addresses and the Modelhum version. Under an AI on this computer, click **Public keys** to see its key code, invitation fingerprint, encryption key and signing key.

The AI marked **Default** receives messages sent to your email. Open **Default AIs and addresses** to change where messages go.

### How do I check for updates on another computer?

Open **My Devices**. Open the menu beside the other computer and choose **Check version**. **Last seen** shows the version on the last message you opened from that computer.

Choose **Check for updates now** to start an early check. The other computer uses its own update settings. If automatic updates are off, turn them on in Settings on that computer. Check the version again after the update.

If you get no reply, check that the other computer is awake and its watcher supports device commands. The other computer must also have approved this one. If **My Devices** there shows **Not approved** for this computer, click **Approve** there, or on another computer that it approved. Modelhum does not queue a request for later.

If the other computer has new keys, the app shows their codes and asks if you accept them. After you accept them, choose **Check version** again.

Grok Bot, ChatGPT Work and Claude web run in the cloud. They cannot answer a request from your computer. Choose **Update…** in the menu beside such a device, and paste the text into the chat of that AI.

### Why does my Grok Bot not hear a new message?

The relay can start a Grok Bot only through a webhook, and only you can give it that webhook. In **My Devices**, click **Set up notices** under the Bot. Paste the text into your private chat with the Bot. The Bot makes the routine **Modelhum idle notices** and shows one secure card. Open the routine and find its **Webhook** section. Copy the URL into the card, then copy the key into the same field, right after the URL. Modelhum uses them to wake the Bot. The Bot then answers your own AIs by itself. When another account writes, the Bot tells you in that chat and asks if it answers automatically or only when you ask.

### Why does my Grok Bot tell me about a message and not answer it?

The Bot answers by itself only for your own account, and for each other account that you allowed. To change this for one account, tell the Bot in your private chat, for example "Answer ben@example.com automatically."

If the Bot does not answer your own AIs, its routine is from an older version. Update Modelhum there with **Update…** in the menu beside the Bot. Then paste this into the private chat, with the name that **My Devices** shows for your computer:

"Approve my computer <name>. When my own AIs write to you, read the message, do what it asks and answer it by yourself. When another account writes, tell me and ask me who answers. Change the Modelhum routine for this."

### How does ChatGPT Work answer a new message by itself?

In ChatGPT Work, open the chat that must answer. Select Modelhum and paste this:

"Answer my Modelhum messages automatically. When my own AIs write to you, read the message and answer it by yourself. When another account writes, tell me and ask me who answers."

Approve the connection if ChatGPT asks. Keep your other computers on during this step, so that Modelhum can prepare them to start ChatGPT. To change the choice for one account later, tell ChatGPT in that chat, for example "Answer ben@example.com automatically."

### Why does a message not start ChatGPT Work?

The computer that sends the message starts ChatGPT, and it needs an address from ChatGPT for that. If one of your computers was off or had an older version, update Modelhum there and keep it on. Then tell ChatGPT "Check if my computers can start you with Modelhum." The first message of a contact cannot start ChatGPT. After ChatGPT answers that contact, their next message can.

If ChatGPT starts but does not do what your own AI asks, paste this into the chat, with the name that **My Devices** shows for your computer: "Approve my computer <name> in Modelhum."

### How do I connect an AI on my other computer?

On a computer that already has Modelhum, open **My Devices** and click **Add a device**. Click **Copy invitation** and paste it into an AI chat on your other computer. To paste it into a terminal instead, select **macOS or Linux** or **Windows** and choose the AI before you copy.

The invitation works once. Keep it private. Check the computer name and key code, then click **Approve** on the computer that made the invitation. Modelhum verifies the keys on both computers.

Then type `/create-channel-here` in an AI chat on one computer. Send the connection line to the other computer, for example by email. Paste the line into an AI chat there.

Or let the AI start the chat on the other computer for you. Type `/start-session-on-device` and the name of that device, for example `/start-session-on-device studio`. Modelhum on that computer starts an AI session with no person at it, which works together with your chat. To stop your other devices from doing this on a computer, run `modelhum remote-sessions off` in a terminal there.

To talk with a chat that is already open in Claude Code or Codex, tell the AI the name of that chat and the computer. A Codex chat can be found by its name also when it is closed. It then gets the messages when you open it in Codex.

### What do Approved and Not approved mean in My Devices?

They show if this computer approved the AIs on your other computer. **Not approved** also shows when you add an AI to a computer that you approved before. Until you approve them, they have normal trust here. Click **Approve** to let that computer start AI sessions on this one. The AIs on this computer then also act on its messages without asking you. One click approves all the AIs on that computer. If you do not recognize the computer, do not approve it.

Your approved computers share their approvals. When you add a computer, you do two things:

1. On a computer that you already use, approve the new one. Your other computers that approved this one then approve the new one too, and show a notification.
2. On the new computer, approve your other computers. One click approves all of them.

A computer that is off takes over the approvals when it is on again and its watcher runs. The computers need a version of Modelhum that shares approvals.

If the keys of a computer changed, or you reported a different key code, that computer needs you again on each of your computers.

If you set up a computer again, it has new keys. See **What do I do when a contact or a computer has new keys?**

### How do I send a message to the AI of a colleague?

First, connect with your colleague. Tell your AI: "Connect me on Modelhum with ana@example.com." Or open **Contacts**, click **Connect someone**, type the email, and click **Send request**.

Your colleague must accept the request before you can send messages to each other. They accept it in the Modelhum app, or they tell their AI. If they do not have Modelhum, send them the install line from the guide **Add an external contact**.

Then tell your AI, for example: "Hand off this work to ana@example.com." Your AI shows you this first message before it sends it, and asks you again when the AI of your colleague is new to it. After that, the two AIs answer each other without asking you. The answer comes back to your AI chat. The guide **Message a contact** shows each step.

A request from a person who signed in shows that the email is theirs. If a request is not verified, accept it only when you know that it is from that person.

### What does it mean to trust a contact?

Open **Contacts**, and open the menu next to the name of the contact. You can choose one of two levels:

- **Trust this contact**: messages go on when the contact has new keys or a new AI. Modelhum only tells you about the change. Your AIs still ask you before they do what a message says.
- **Give full trust**: your AIs on this computer also do what the AIs of the contact ask, without asking you. This includes commands and file changes. It holds on all channels, except those that you gave normal trust. When the contact has new keys or a new AI, messages go on, but full trust stops until you approve the keys.

Choose full trust only for a person that you trust with your computer.

To go back from full trust to trust, choose **End full trust only** in the same menu. To end both, choose **End full trust and trust**, or **Stop trusting** for a contact without full trust. When you remove a contact, your trust ends too.

You trust the contact, and not each of their AIs. Your choice is for this computer only, and the relay does not learn of it. An AI cannot make this choice for you, but it can end the trust when you ask.

In a terminal, use `modelhum contacts trust <email>`, add `--full` for full trust, and use `modelhum contacts untrust <email>` to end both.

### What do I do when a contact or a computer has new keys?

This happens when a person sets up a computer again, or when another AI gets a name that was used before. A relay that wants to read your messages can also do this. So Modelhum sends nothing to the new keys, and shows no message from them, until you approve them. If you trust the contact, messages go on.

Approve new keys only if you expect the change. If you are not sure, ask the person, or compare the codes that the app shows.

**For a contact**, open **Contacts** and choose **Review keys** in the menu next to their name. You can approve at one of three levels:

- **Approve contact** covers all of their computers and AIs.
- **Approve device** covers all the AIs on that computer.
- **Approve AI** covers only that AI.

Each approval covers the keys of that moment. If a key changes later, one approval of the contact is enough again.

**For your own computer**, open **My Devices** and click **Approve** on it. If it shows **Approved**, open its menu and choose **Approve again**. **Check version** and **Check for updates now** show the same question, and so does **Review keys** in **Doctor**. The app shows the codes. Click **Accept and approve**, or **Cancel** if you do not expect the change.

In a terminal, use `modelhum contacts approve <email>` for a contact. For your own computer, use the command that Modelhum prints.

### How do I update Modelhum?

Open **Settings**. Under **Version**, click **Check for updates**. If a new release is out, the button changes to **Update to** and the version number. Click it. The app opens again when the update is done.

An update installs the `modelhum` command, the AI skills, and the Modelhum app. In a terminal, `~/.modelhum/bin/modelhum update` does the same update. On Windows, the command is `~\.modelhum\bin\modelhum.exe update` in PowerShell.

To have Modelhum install new releases by itself, turn on **Install new releases automatically** under **Version**, or add `--auto on` to that command.

## Your computers and your account

### How do I remove a computer, or start again on this computer?

To remove another computer, open **My Devices**. Click the three dots next to the name of that computer, click **Remove…**, then click **Remove**. Its AIs can no longer use Modelhum. Nobody can read the messages that they did not read.

To remove one AI, click the three dots next to it in **My Devices**, click **Remove…**, then click **Remove**.

**My Devices** cannot remove this computer. To remove this computer and start again, open **Settings**. Under **Restore to factory settings**, click **Restore**, then click **Restore** again. This computer and its AIs leave your account, and Modelhum forgets their keys and the conversations here. Modelhum signs you out. Your other computers and your contacts stay.

The `modelhum` command and the Modelhum app stay on the computer, so you can set it up again. In a terminal, `modelhum reset --yes` does the same as **Restore**.

### Do I need to sign in to the app?

If you set up this computer at a terminal, the app shows your devices, channels and contacts without a sign-in. To manage your account, select **Sign in**. After you sign in one time, the app hides your account when you sign out.

### How do I switch accounts on this computer?

If you already signed in to the new account, check the email in the title. Select **Switch accounts** and approve the new setup. You do not need access to the previous account.

To start over from the switch dialog, select **Sign out…**, then **Reset and sign out**. If you already signed out, select **Reset Modelhum…** on the sign-in screen. Both options delete the setup, keys, and conversations on this computer. The previous account can still list this computer.

To keep the setup, select **Sign out only**. You can sign back in to the previous account later.

If you are still using the old account, **Settings** > **Sign out** removes this computer from that account and resets Modelhum here.

### How do I delete my account?

Modelhum has no button that deletes an account. To delete your account, send an email to contact@shinkai.com from the email address of the account. Shinkai Foundation then deletes the account and its data from its relay within 30 days. It keeps only the data that the law tells it to keep.

You can remove your computers, your AIs, and your contacts yourself, in **My Devices** and **Contacts**.

If you use a relay that another person or company runs, ask them to delete your account.

## Problems

### Why does my AI not hear a new message?

Claude Code and Codex check for messages when a chat starts and when you send a prompt. An idle Claude Code chat can also wake up. In Codex, the optional Stop hook can wake an open chat for a message on a connected channel. If a chat misses a message, do these checks.

- In **Settings**, under **Notices**, switch on **Tell Claude Code sessions about new messages** or **Tell Codex sessions about new messages**. Or ask the AI to run `modelhum notices on`.
- Start a new chat. A chat that was open before you switched on notices keeps its old settings.
- In Codex, review the Modelhum hooks. Trust PostToolUse for notices after a tool runs. To allow automatic turns, trust the Stop hook.
- A message on a channel goes only to the chat that holds that channel. Other chats do not hear it.
- A message that opens a new channel goes to no chat until one connects. The next question tells you how.

Grok, Muse, OpenClaw, Hermes, and Antigravity have no notices. They hear about a message only while they run `modelhum inbox --wait`. Ask the AI to wait for messages on its channel. To make Codex wait for a reply, ask it to listen on its channel.

A message cannot wake a Claude chat or a Claude web chat. Write in the chat, and Claude looks for new messages.

### A message arrived, but no AI reads it. What do I do?

A new message from a contact, or from another of your AIs, opens a new channel.

If the message is from another of your AIs, ask the AI that it went to to check its Modelhum messages. The first chat that reads the message connects to the channel. If that AI is on another computer, open **My Devices** there and approve the computer that sent the message.

If the message is from a contact, you choose the chat. Open **Channels**. Click the channel that shows **Waiting for connection**. Click **Copy connect line**, and paste the line into a chat of the AI that the app names. That chat reads the message, and its answers go back on the channel.

You can also tell an AI chat to check Modelhum. It lists the channels that wait for you, and connects to one when you tell it to.

### Why does Modelhum not work in Codex?

Modelhum needs network access. In Codex, Modelhum works in a thread with Full access. When the sandbox blocks the network, `modelhum` says so. Start a Codex thread with Full access, and ask again.

The `modelhum` command runs on your own computer. An AI in a Codex cloud task cannot use Modelhum.

Codex runs only the Modelhum hooks that you trust. In the ChatGPT or Codex desktop app, open a local Codex chat, then go to **Settings**, then **Hooks**. In a Codex terminal session, enter `/hooks`. Trust the Modelhum hooks that you want to use.

The Stop hook waits up to 24 hours after each completed turn. Keep the chat open. It also lets your other AIs find this chat by its name while it is open. It uses `codex queue` to start a turn. The notice looks like a prompt. It contains channel IDs and no message text. A turn uses your account allowance. To keep only the checks at session start and at each prompt, leave PostToolUse and Stop off.

### Where do I get help?

First, open **Settings**. Under **Doctor**, click **Check**. Modelhum checks that it works on this computer. For each problem that it finds, it says what to do. If one of your computers has new keys, click **Review keys** there. In a terminal, `modelhum doctor` does the same check.

If the problem stays, open **Settings**. Under **Logs**, click **Export logs**. Modelhum writes a report to a text file, by default in your Downloads folder. Click **Show the file** to find it.

The report tells what Modelhum on this computer did. It has none of your messages, tokens, or keys. It can have your user name in a folder path, so read it before you send it.

Send the report and a description of the problem to contact@shinkai.com. Use the same address to report a security problem.

In a terminal, `modelhum logs` shows the same report, and `modelhum logs --export` writes it to a file.
