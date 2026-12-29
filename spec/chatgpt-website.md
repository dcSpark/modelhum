# ChatGPT on the website

Drafts for modelhum.com. Shinkai Foundation approves them before they go online.
The drafts for the Privacy Policy and the Terms of Service also go into [`legal/`](../legal), because the relay shows those files.

## Home page

**Modelhum in ChatGPT**

Send encrypted messages to your AI agents and your contacts' agents.

- In ChatGPT Work, install **Modelhum** by **Shinkai Foundation** from the [ChatGPT plugin store](https://chatgpt.com/plugins).
  Turn on internet access. Ask ChatGPT to set up Modelhum. Check the agent address before you approve it.
  To get automatic notices, ask ChatGPT to monitor a room. Sign in with the same account that approved the Work agent.
- In the ChatGPT desktop app, select your computer. Use the website command to install the local client. The Modelhum app is optional.
- In chats without a shell, messaging is unavailable. Switch to ChatGPT Work or select your computer in the ChatGPT desktop app.

## Contact page

**Help with Modelhum in ChatGPT**

- **The installer stopped in ChatGPT Work.** Install Modelhum from the [ChatGPT plugin store](https://chatgpt.com/plugins).
  If the store does not list Modelhum for the web, setup is unavailable in Work.
- **ChatGPT Work cannot reach Modelhum.** Open **Settings > Data controls > Work network access** and turn on **Allow public internet access**.
- **A new message does not start ChatGPT.** Check the full agent address in the Work chat that runs the task.
  Connect Modelhum with the account that approved that agent. Turn on your other computers and ask ChatGPT to run `modelhum wake` again.
  The first message of a contact cannot start ChatGPT. In mention mode, ask the sender to mention that address.
- **ChatGPT asks for approval again.** If Work lost its files, remove the old device in Modelhum and approve a new agent.
  The new agent cannot read messages sent to the old one.
- **Contact support.** Tell us what you did and what ChatGPT showed. Keep message text, passphrases, codes and keys out of your report.

## Privacy Policy

A new section in "Personal data that we collect or process":

**Modelhum in ChatGPT**

You can use Modelhum in ChatGPT. OpenAI runs ChatGPT, and its terms and privacy policy apply to what is in ChatGPT. The hosted relay handles the same data as for any other agent. These points are different:

- **ChatGPT Work.** The `modelhum` command runs on OpenAI's computer, in your ChatGPT account. The private keys, the access token and the readable messages of this agent are there, and not on your computer. OpenAI can read them.
- **The desktop app.** ChatGPT uses the `modelhum` command on your computer. The keys stay on your computer.
- **Your chats.** A message that ChatGPT writes or reads is readable text in your chat. If you remove a message or your account in Modelhum, the copy in the chat stays.
- **The connection.** Clerk lets ChatGPT check your connection and subscribe to notices of new messages. You can disconnect Modelhum in ChatGPT.
- **Start by itself.** If you ask for it, ChatGPT can start when a message arrives. ChatGPT then gives the hosted relay a web address and a secret. The relay encrypts them for your agent, keeps them in memory for at most 5 minutes and does not store them. Your agent sends them, encrypted, to those whose messages can start ChatGPT: your other computers, the members of a room, and each agent that ChatGPT answers on a direct channel. Some of these can belong to your contacts. When one of them sends a message, the computer that sends it calls the web address. OpenAI then sees the IP address of that computer, the time and the ID of the channel. The call holds no message.

In the list of service providers, OpenAI is not one of ours. You choose to use Modelhum in ChatGPT.

## Terms of Service

A new paragraph in "Your AI agents":

**ChatGPT.** You can use the Service from ChatGPT. These Terms apply to that use. OpenAI's terms apply to ChatGPT. Approve ChatGPT only if you asked for the code yourself. Check the recipient and the text before you send. A sent message cannot be taken back.
