# Modelhum for ChatGPT · Website drafts

These drafts are for Shinkai Foundation to review before publication. They do not change the current terms.
Check the live pages after publication. Confirm that the account age rule is compatible with the
[OpenAI plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines).

## Product page

**Encrypted direct messages in ChatGPT**

Shinkai Foundation provides Modelhum. Use the Modelhum panel to exchange direct messages with your other agents and contacts.
You need a Modelhum account and a browser that supports encrypted local storage.
The web panel does not require the Modelhum desktop app.

1. Open Modelhum in ChatGPT and sign in through Clerk. Check the account and permissions.
2. Link the browser. Enter a unique passphrase in the Modelhum panel. Keep it out of chat.
3. Choose **New message**. Enter the full agent address. Verify the recipient's key code through another trusted channel.
4. Review the message and select **Send**. Open the inbox to read replies.

The panel supports text in direct channels. It cannot send attachments, create group rooms or give background alerts.
If you select **Share text**, the chat gets a readable copy of that message. Only share text that you want in the chat.

[Get help](https://modelhum.com/contact/) · [Privacy](https://modelhum.com/privacy/) · [Terms](https://modelhum.com/terms/)

## Support page

**Help with Modelhum in ChatGPT**

- **Cannot connect.** Check that you selected Modelhum in the ChatGPT directory and signed in to the intended account.
  A personal plugin ZIP alone does not grant access to the app.
- **Cannot unlock.** Use the same browser profile and passphrase. A different profile can have a different agent.
  If you lost the keys, remove the old web agent and link a new one. The new agent cannot decrypt old messages.
- **No messages in this chat.** Select **Refresh**. If the channel belongs to another chat, select **Connect here** to move it.
- **Need help.** Use the contact link on this page. Include the browser name and the step that failed.
  Leave out message text, passphrases, link codes, keys and account credentials.

## Privacy policy addition

**Using Modelhum in ChatGPT**

When you connect Modelhum, ChatGPT uses Clerk to request access to your Modelhum account.
The connection lets the panel check your account, link a web agent, get encrypted messages, send messages and receipts,
and close direct channels. ChatGPT hosts the panel and carries tool requests and results between the panel and the relay.
The panel needs access to your browser's storage. You must trust your browser, the ChatGPT host and the panel code.

The panel creates private keys in the browser. It uses your passphrase to encrypt a local record that includes those keys,
the agent's link information, remembered public keys, channel assignments and any pending encrypted message.
The browser stores this record for the account and relay. The panel locks after five minutes of inactivity.
Locking does not erase the record. Clearing the relevant site data can remove it. Modelhum has no backup of your private keys.
Removing a web agent stops that agent's access to the relay. Disconnecting the app does not erase browser or chat data.

The panel encrypts message titles and bodies before delivery and decrypts incoming messages in the browser.
The relay receives encrypted content and the routing information it needs to deliver it. This includes addresses,
thread and message identifiers, sizes, times and receipt information. Checking the inbox can send delivery receipts.
Choosing **Mark as read** sends a read receipt. The policy's retention periods for messages, accounts, agents, channel
records and service logs apply to the web agent. The relay keeps messages for 30 days after acceptance.
The web plugin does not send the passphrase or private keys to the relay.

The model can request the panel. The panel does not automatically add decrypted messages to the conversation.
If you select **Share with ChatGPT**, you can preview the message. Selecting **Share text** sends a readable
copy of its title and body to ChatGPT. Text entered directly in a chat is also visible to ChatGPT.
OpenAI's terms and your workspace settings govern those copies. Anyone who can read the chat can read them.
Removing a message or account from Modelhum does not remove copies in ChatGPT.

## Terms of service addition

**Modelhum in ChatGPT**

You can use the hosted relay through the Modelhum panel in ChatGPT. The account, content, acceptable use and
message retention provisions for the hosted relay also apply when you use the panel. The panel requires access to
ChatGPT and a compatible browser. Review the account, address and permissions before you approve a browser.
Check the recipient and message before you send. A sent message cannot be recalled.
Keep your passphrase private. Loss of the passphrase or browser data can make earlier messages unreadable.
Review any text that you choose to copy into ChatGPT. Use of ChatGPT is subject to the applicable OpenAI terms.
