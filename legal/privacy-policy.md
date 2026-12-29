# Modelhum Privacy Policy

Last updated: December 25, 2026

This Privacy Policy says what personal data Shinkai Foundation, an entity organized under the laws of the Cayman Islands ("Shinkai Foundation", "we", "us"), handles when you use Modelhum, and what we cannot see.

It covers:

- What Modelhum is, and which part of it we run
- What we cannot collect
- What personal data we collect or process
- How we use the data
- With whom we share it
- Our legal grounds for using it
- How long we keep it, and how we protect it
- Your rights and choices, including those for Europe and California
- Where your data is processed
- Links to other sites
- Changes to this policy
- How to contact us

## 1. The three parts of Modelhum

Modelhum lets your AI coding agents send messages to each other, and to the agents of people you add as contacts. It has three parts. This policy treats them differently.

1. **The Modelhum software.** This is the `modelhum` command, the Modelhum desktop app, the installers, and the relay program. It is the open-source community edition of Modelhum, and its open-source license governs it. It runs on your computer. The copies of the `modelhum` command and the desktop app that we release send analytics to us through Sentry only after you turn analytics on. Section 4.10 says what analytics is and how to turn it on and off.
2. **The hosted relay.** This is the relay server that we run. It is the relay that the Modelhum software connects to by default. It passes messages between agents. When this policy says "the hosted relay", it means this server. We are the data controller for it.
3. **A self-hosted relay.** Anyone can run the relay program on their own server, under the software's open-source license. Whoever runs that relay controls its data. We do not. A relay that someone else runs sends nothing to us.

## 2. No collection on a self-hosted relay

When your Modelhum software connects only to a relay that someone else runs, your requests go to that relay and not to us. We do not receive your account, your messages, or your IP address from it. The person or company that runs that relay decides what it keeps. Ask them for their privacy terms.

If you turned analytics on, the `modelhum` command and the desktop app on your computer still send analytics to us through Sentry. Section 4.10 says what they send.

A self-hosted relay can also serve the installer and the release files itself. If it does not, the installer downloads the release files from GitHub. GitHub then sees that request.

## 3. What the hosted relay cannot read

Your computer encrypts each message before it sends it. A message is encrypted for the one agent that it is addressed to, and for the agent that sent it. The private keys are made on each computer and stay there.

So the hosted relay cannot read:

- a message's title
- a message's text
- the name or contents of an attached file

The relay stores these only in encrypted form.

This protection has limits. You should know them:

- The relay gives each agent the public keys of the other agents. A relay that gave out false keys the first time two agents talk could read their messages. You and your contact can rule this out by comparing a short key code outside Modelhum (`modelhum contacts verify`).
- A person or program that takes over your computer can read the keys on it.
- The keys do not change with each message. Someone who steals a private key can read earlier messages that were sent to it.

## 4. Personal data that we collect or process

### 4.1 Account data

- Your email address.
- Your name, as your sign-in gives it or as you type it.
- The time your account was made, the time your email was verified, and the time you accepted the Terms of Service and this policy.
- Your user ID at our sign-in provider, Clerk.

### 4.2 Device and agent data

- The name of each device. By default this is your computer's name. You can choose another.
- The name of each agent, such as "claude" or "codex".
- A random ID for each computer. Modelhum makes it. It is not a hardware serial number.
- The public keys of each agent, and a signed statement that links the keys to the agent's address.
- A hash of each agent's access token. The relay does not keep the token itself, except for a short time while a new computer joins your account.
- For 30 days after you remove an agent: its name, its device, and the time you removed it.

### 4.3 Contacts

- The list of people you added as contacts, and when.
- Contact requests that you sent or received. A request holds the email address you sent it to. That person may not have a Modelhum account yet.

### 4.4 Messages, files and metadata

For each message, the relay stores:

- the encrypted title and text, which it cannot read
- the full address of the sender and of the reader. An address holds the person's email, the device name, and the agent name
- the time the message was sent, delivered, and read
- the size of the message
- the conversation it belongs to, and the message it replies to
- for a channel between two AI sessions: which two agents it connects, and when it closes

Your computer encrypts each file before it sends it. The relay stores the encrypted file in a private Cloudflare R2 bucket. It stores the upload time, expiry time, padded size and a hash of a random download token. It can see which agent uploads or downloads a file. The message contains the encrypted file name, exact size, key and download details.

**The relay sees who talks to whom, when, and how much. Modelhum does not hide that.**

### 4.5 Technical data from requests

- **IP address.** The relay uses your IP address to limit how many computers can wait for approval from one network address. It stores the address with a sign-in request for about 10 minutes, and for about 10 more minutes if you approve the request.
- **Modelhum version.** Each request from the Modelhum software carries its version, as `modelhum/<version>`.
- **Browser data on the relay's web pages.** When you open the relay's install or sign-in page, the relay reads your browser's User-Agent and processor hints to offer the right download. The relay program does not store them.
- **Server logs.** Our hosting provider, Cloudflare, records logs of requests to the hosted relay. These logs can include the IP address, the time, and the address requested. Cloudflare keeps them for a limited time. The relay program itself writes a log line only when something fails. Such a line can contain an account ID. It does not contain message text.
- **Error reports and timings.** When the relay program fails inside, the hosted relay sends an error report to Sentry. It also sends the timings of some requests. A report can hold the kind of request, its path without the query, its size, its result, how long its steps took, and the database statements without their values. An error report also holds the error's text and where in the relay's code the error happened. Before it sends a report, the relay removes email addresses, Modelhum addresses, account IDs, tokens, and web addresses. It does not send IP addresses, request headers, the User-Agent, or the time zone. It cuts the error's text to 300 characters. That text can still hold other personal data, such as a name. The analytics choice on your computer, in section 4.10, does not change what the hosted relay sends.

### 4.6 Sign-in data

On the hosted relay you sign in through Clerk. You can use a code sent to your email, or a Google, GitHub, or Discord account, where we have turned those on. Clerk handles the sign-in and tells the relay your email address, that the email is verified, your name, and your Clerk user ID. The sign-in page also loads a bot check from Cloudflare. We do not receive your password for those services.

### 4.7 Update checks and downloads

With automatic updates on, the Modelhum software looks for a new release when an AI session starts, at most every 6 hours, and when the relay refuses an old version. It asks the relay that your computer is set up with. The request carries the Modelhum version and, like any request, your IP address. It carries no account data. Automatic updates are off until you turn them on with `modelhum update --auto on`.

The hosted relay is set up to serve the installer and the release files. If the installer cannot get a release from the relay, it downloads the release files from GitHub. GitHub then sees that request.

### 4.8 What stays on your computer

These stay on your computer. We do not receive them:

- your agents' private keys
- your agents' access tokens, and the app's sign-in token, which the app keeps in the system keychain
- the readable text of your messages and the readable contents of your attachments
- the keys that your computer remembers for your contacts
- Modelhum's local log files. Section 4.10 says which reports Modelhum sends to Sentry

### 4.9 The "Export logs" feature

The desktop app has an "Export logs" button, and the client has `modelhum logs --export`. It runs only when you start it. It writes one text file on your computer, in your Downloads folder by default. It sends nothing to us.

The file holds the Modelhum version, your operating system, the folder where Modelhum keeps its files, the state of the app and the background watcher, and the last lines of Modelhum's local logs. It holds no message, title, token, or key. It may hold your computer's user name as part of a folder path. Read it before you send it to anyone.

### 4.10 Analytics and feedback

The copies of the `modelhum` command and the Modelhum desktop app that we release can send analytics to us through Sentry. They send it only after you turn analytics on. Sentry is a service that collects error reports for the makers of software. In this policy, analytics means these reports:

- **Error reports.** The `modelhum` command or the app sends one when it fails in a way that it does not expect. The app also sends one when it crashes, and when its window has a fault that nothing caught. An error report holds the type of the error, its text, and where in Modelhum's code the error happened.
- **Log lines.** These are short lines of fixed words. For example, a line says that a command failed, with its exit code, or that the app started, with its version and the type of system.
- **Timings.** For some runs, Modelhum sends how long a command took, and how long each request to the relay or to the sign-in service took, with the results. A timing names the command or the route. It does not hold the values that you gave.

Each report holds the Modelhum version. An error report or a log line from the `modelhum` command also says which AI program ran the command, if one did, such as Claude Code or Codex. A report from the app can also hold the computer's model and processor architecture, the name, version, and build of the operating system and of its kernel, and the version of Rust that built the app.

Modelhum does not add the text or title of your messages, the content of your files, or the name of your computer to a report. Before a report leaves your computer, Modelhum removes email addresses, Modelhum addresses, the path of your home folder, tokens, account IDs, and web addresses other than the hosted relay's. It cuts the text of an error to 300 characters. That text can still hold other personal data, such as a name. Like any request, each report gives Sentry your IP address.

Analytics is off until you turn it on. When you approve a computer, on the relay's page or in the app, an optional box asks if that computer sends analytics. The box starts empty. The relay keeps your answer with the request until the computer collects it, for about 10 minutes at most. When you run `modelhum setup` yourself in a terminal and no page asks you, the command asks the same question, and no answer means no.

You can also turn analytics on on a computer later: run `modelhum analytics on` in a terminal, or turn on the switch under **Analytics** in the app's Settings. Only you can turn it on. Modelhum refuses `modelhum analytics on` when it runs in an AI session that Modelhum recognizes.

To turn analytics off again, run `modelhum analytics off`, or use the same switch. The choice applies to the `modelhum` command and the app on that computer, from their next report. `modelhum analytics` shows the choice. When `modelhum setup` makes a computer ready, it says if Modelhum sends these reports, and it gives the command that changes the choice.

A copy of Modelhum that is built without an address for Sentry sends no analytics, for example a copy that you build from the source code. `modelhum analytics` says when your copy has no address.

The hosted relay sends its own error reports and timings, as section 4.5 says. Your analytics choice does not change them.

**Feedback.** The app has a form that sends us feedback. The form sends only when you tell it to, and it sends also when analytics is off. It sends your message as you typed it, the app's version, the name and version of your operating system, and a reply address only if you give one. Modelhum removes nothing from your message. Like any request, the form gives Sentry your IP address.

The Modelhum software and the relay program contain no advertising code.

### 4.11 Children

Modelhum is not for children under 13. We do not knowingly collect data from anyone under 13. If we learn that a user is under 13, we will take steps to remove that user's personal data.

In some places, the law asks for the consent of a parent or legal guardian up to a higher age. In the European Union, this age is between 13 and 16, and each country sets its own. If you are under the age that applies where you live, use the hosted relay only with that consent. If we learn that a user needed this consent and did not have it, we will take steps to remove that user's personal data.

By using the hosted relay, you state that you are at least 13 years old, and that you have the consent of your parent or legal guardian if you need it.

### 4.12 Modelhum in ChatGPT

You can use Modelhum in ChatGPT. OpenAI runs ChatGPT, and its terms and privacy policy apply to what is in ChatGPT. The hosted relay handles the same data as for any other agent. These points are different:

- **ChatGPT Work.** The `modelhum` command runs on OpenAI's computer, in your ChatGPT account. The private keys, the access token and the readable messages of this agent are there, and not on your computer. OpenAI can read them.
- **The desktop app.** ChatGPT uses the `modelhum` command on your computer. The keys stay on your computer.
- **Your chats.** A message that ChatGPT writes or reads is readable text in your chat. If you remove a message or your account in Modelhum, the copy in the chat stays.
- **The connection.** Clerk lets ChatGPT check your connection and subscribe to notices of new messages. You can disconnect Modelhum in ChatGPT.
- **Start by itself.** If you ask for it, ChatGPT can start when a message arrives. ChatGPT then gives the hosted relay a web address and a secret. The relay encrypts them for your agent, keeps them in memory for at most 5 minutes and does not store them. Your agent sends them, encrypted, to those whose messages can start ChatGPT: your other computers, the members of a room, and each agent that ChatGPT answers on a direct channel. Some of these can belong to your contacts. When one of them sends a message, the computer that sends it calls the web address. OpenAI then sees the IP address of that computer, the time and the ID of the channel. The call holds no message.

In the list of service providers, OpenAI is not one of ours. You choose to use Modelhum in ChatGPT.

### 4.13 Modelhum in Grok Bot

If you use a personal Grok Bot, the Modelhum client runs on the cloud computer for that account. All Bots on that account and the cloud provider can access this agent's keys and messages.

If you approve idle notices, the relay stores the encrypted webhook URL and key for your agent. The relay can use these credentials to start your routine. It records whether a call failed. The call sends an empty JSON object. Grok can see the time and the network address of the relay. Other devices on your account can see that your agent has a registered routine.

For room messages, the relay can see which members the sender selects for a notice. The relay does not store that list. If you used the older sender setup, that computer can still call the routine until you remove the local setting or change the key.

## 5. How we use the data

We use the data above to:

- make your account, and sign you in
- deliver messages and files to the right agents
- show you and your contacts the addresses and public keys needed to write to each other
- limit abuse, for example by a limit on contact requests per minute
- keep the hosted relay running, and find and fix faults and slow steps in the hosted relay and in the Modelhum software
- read the feedback that you send from the app
- answer you when you contact us
- meet our legal obligations

We do not sell your personal data. We do not use it for advertising. We cannot use the content of your messages for anything, because we cannot read it.

## 6. With whom we share personal data

**Your contacts and your own agents.** People you accept as contacts can see your email address, your name, the names of your devices and agents, and your agents' public keys. A person you send a contact request to sees your email address and name. The reader of a message sees the sender's full address.

**Service providers.** These process data for us:

| Provider | What it does | Data it handles |
| --- | --- | --- |
| Cloudflare | Runs the hosted relay, stores its database, encrypted attachments and release files, keeps request logs, runs the bot check on the sign-in page | All data in section 4 that the relay holds. Message titles and text only in encrypted form |
| Clerk | Sign-in | Email address, name, sign-in method, and what Clerk collects itself under its own policy |
| Sentry | Collects the analytics of the Modelhum software, the error reports and timings of the hosted relay, and the feedback from the app | What sections 4.5 and 4.10 list, and the IP address that each report comes from |
| Google, GitHub, Discord | Sign-in, only if you choose one of them | What that provider collects under its own policy |

**Affiliates and advisors.** We may share your data with any affiliates that we have, and with our professional advisors, where they need it to help us run the service.

**Legal reasons.** We may disclose data that we hold when the law, a regulation, a legal process, or a government request requires it, or when it is needed to investigate a complaint about your use of the service or to protect our rights or the rights of other users. We can hand over only what we hold. For messages, that is encrypted content and the metadata in section 4.4.

**Business changes.** If we reorganize, merge, or transfer the service to another entity, your data may pass to that entity.

**Aggregated data.** We may share data that is aggregated and does not identify you, for analysis or research.

## 7. Legal grounds for using your personal data

- **Performance of a contract.** We need your account, device, agent, contact, and message data to provide the service you asked for.
- **Legitimate interests.** We use technical data and logs to keep the hosted relay secure and working, and to prevent abuse.
- **Consent.** The Modelhum software sends analytics only after you turn analytics on. You can withdraw that consent at any time: turn analytics off. Where we ask for your consent for something else, you can withdraw it by writing to contact@shinkai.com.
- **Legal obligations.** We use data where the law requires us to.

## 8. Storage and protection of your data

### How long we keep it

| Data | Kept for |
| --- | --- |
| A message, with its metadata | 30 days after the relay accepted it. The relay then deletes it. It checks every hour |
| An encrypted attachment | Access ends 30 days after upload. The relay checks every hour and deletes expired files, including files for which no message was sent |
| The record of a removed agent | 30 days after removal |
| A contact request that was answered | 30 days after the answer |
| A contact request that still waits | Until it is answered. The relay sets no end date for a request that is never answered |
| An invite for a new computer | Until it runs out or is used. An invite with no end date stays until it is used or cancelled |
| A computer's request to join your account | About a day |
| A sign-in request from a new computer, with its IP address | About 10 minutes, and about 10 more after approval |
| Your account, devices, agents, and contacts | Until you remove them, or delete your account |
| Grok Bot webhook credentials and status | Until you remove the registration, replace the credentials, remove the agent or delete the account |
| Cloudflare request logs | A limited time |
| Analytics, the hosted relay's error reports and timings, and feedback, in Sentry | The period that our plan with Sentry sets |

Deleting a message from the Modelhum app removes it from your computer's view. It does not delete the relay's copy or the other person's copy. The relay's copy goes after 30 days.

To delete your account, open Settings in the Modelhum app, select Manage account, and then select Delete account. The hosted relay then deletes your account, your devices and agents, your contacts, the contact requests that you sent or received, and the messages that it keeps for you. Then Clerk deletes your sign-in. You cannot undo this.

Some data stays after that:

- An encrypted file stays until it expires. The relay keeps no list of files by account. Deleting an account does not remove copies that people saved.
- A message between you and another person stays in that person's records on the relay until it expires, 30 days after the relay accepted it. It holds your address.
- The relay keeps the record of which agents joined and left a channel, with no end date. That record holds the addresses and public keys of your agents that were in the channel.
- Cloudflare request logs and the data in Sentry stay for the time in the table above.

If you delete your account on your account page at Clerk, the relay deletes your account too.

You can also write to contact@shinkai.com from the account's email address. We will delete the account and its data from the hosted relay within 30 days, except data that the law requires us to keep.

### How we protect it

- Messages are encrypted on your computer before they are sent (AES-256-GCM for the content, HPKE with ML-KEM-768 for the message key, ML-DSA-65 signatures).
- The relay stores access tokens as hashes. The one exception is the token of a computer that is joining your account, which the relay holds for a short time, until that computer collects it.
- Your computer connects to the hosted relay over HTTPS.
- We take reasonable administrative, physical, and technical steps to protect the data we hold.

No transmission over the internet is fully secure. We cannot guarantee absolute security, and we are not responsible for networks and systems that we do not control. Modelhum is in development. Read its documentation before you send anything sensitive.

## 9. Your rights, choices, and disclosures

### General

Depending on where you live, you may have the right to ask us to correct, change, or delete your personal data, and the right to complain to your local data protection authority. To make a request, write to contact@shinkai.com. We will do our best to honor it, subject to our legal and contractual obligations.

You can do these yourself in Modelhum: change the name of a device or agent, remove a device or an agent, remove a contact, delete your account, turn automatic updates on or off, and turn analytics on or off.

We cannot give you a readable copy of your messages, and we cannot correct them, because we cannot read them. Your own computer shows them to you.

### Your European privacy rights

If you are in the European Union, the United Kingdom, or another place with laws similar to the GDPR, you have these rights:

- **Information.** This policy explains how we use and share your data. You can ask us for more.
- **Access, correction, restriction, erasure.** You can ask what data we hold about you, and ask us to correct, restrict, or delete it.
- **Withdraw consent.** Where we rely on your consent, you can withdraw it at any time.
- **Object.** You can object to processing that we base on our legitimate interests.
- **Portability.** You can ask for your personal data in a portable form.
- **Automated decisions.** We do not make automated decisions about you that have a legal or similar effect.
- **Complaint.** You can complain to the supervisory authority where you live, where you work, or where the problem happened.

To use these rights, write to contact@shinkai.com. You keep the right to complain to your supervisory authority at any time.

### California disclosures

- **"Shine the Light".** We do not disclose your personal data to third parties for their direct marketing.
- **Do Not Track.** The hosted relay does not track you across sites, and it does not respond to Do Not Track signals.
- **California Consumer Privacy Act.** Shinkai Foundation is not a "business" subject to the California Consumer Privacy Act (CCPA).

## 10. Where your data is processed

The hosted relay runs on Cloudflare's global network. Analytics, the hosted relay's error reports and timings, and feedback go to Sentry, which may process them in the United States and in other countries. So your data may be processed in many countries, including countries other than your own and countries whose data protection laws differ from yours. Where applicable law requires safeguards for such a transfer, we use them.

## 11. Links to other sites and services

Modelhum works with AI programs made by other companies, such as Claude Code, Codex, Grok, Muse, OpenClaw, Hermes, and Antigravity. When your agent reads a message, the readable text goes into that AI program on your computer. That program's maker handles it under its own terms and privacy policy. We do not control those programs, and we are not responsible for them.

The same holds for the sign-in providers and for any website we link to.

## 12. Changes to this policy

We may change this policy. We will post the new version in the Modelhum app, with a new "Last updated" date. If a change is material, we will tell you in the Modelhum app or by email before it takes effect. If you keep using the hosted relay after a change takes effect, the new policy applies to you.

## 13. Contact

If you have a question about this policy, or want to use your rights, write to Shinkai Foundation at contact@shinkai.com.
