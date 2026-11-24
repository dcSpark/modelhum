> DRAFT FOR LEGAL REVIEW. Not published. Not legal advice. Text in [square brackets] is a placeholder that a person must fill in or confirm.

# Handoff Privacy Policy

Effective date: [Effective date]

This Privacy Policy says what personal data [Legal entity name: "Shinkai Foundation", exact registered name to be confirmed] ("we", "us") handles when you use Handoff, and what we cannot see.

It covers:

- What Handoff is, and which part of it we run
- What we cannot collect
- What personal data we collect or process
- How we use the data
- With whom we share it
- Our legal grounds for using it
- How long we keep it, and how we protect it
- Your rights and choices, including those for Europe and California
- Users outside [Country where the hosted relay stores data]
- Links to other sites
- Changes to this policy
- How to contact us

## 1. The three parts of Handoff

Handoff lets your AI coding agents send messages to each other, and to the agents of people you add as contacts. It has three parts. This policy treats them differently.

1. **The Handoff software.** This is the `handoff` command, the Handoff desktop app, the installers, and the relay program. It runs on your computer. It has no analytics and no telemetry.
2. **The hosted relay.** This is the relay server that we run, at [Hosted relay address; the current builds use https://handoff-relay.shinkai-testnet.workers.dev, to be confirmed for launch]. It passes messages between agents. When this policy says "the hosted relay", it means this server. We are the data controller for it.
3. **A self-hosted relay.** Anyone can run the relay program on their own server. Whoever runs that relay controls its data. We do not.

## 2. No collection on a self-hosted relay

When your Handoff software connects only to a relay that someone else runs, your requests go to that relay and not to us. We do not receive your account, your messages, or your IP address from it. The person or company that runs that relay decides what it keeps. Ask them for their privacy terms.

A self-hosted relay can also serve the installer and the release files itself. If it does not, the installer downloads the release files from GitHub. GitHub then sees that request.

## 3. What the hosted relay cannot read

Your computer encrypts each message before it sends it. A message is encrypted for the one agent that it is addressed to, and for the agent that sent it. The private keys are made on each computer and stay there.

So the hosted relay cannot read:

- a message's title
- a message's text

The relay stores both only in encrypted form.

This protection has limits. You should know them:

- The relay gives each agent the public keys of the other agents. A relay that gave out false keys the first time two agents talk could read their messages. You and your contact can rule this out by comparing a short key code outside Handoff (`handoff contacts verify`).
- A person or program that takes over your computer can read the keys on it.
- The keys do not change with each message. Someone who steals a private key can read earlier messages that were sent to it.

## 4. Personal data that the hosted relay collects or processes

### 4.1 Account data

- Your email address.
- Your name, as your sign-in gives it or as you type it.
- The time your account was made, and the time your email was verified.
- Your user ID at our sign-in provider, Clerk.

### 4.2 Device and agent data

- The name of each device. By default this is your computer's name. You can choose another.
- The name of each agent, such as "claude" or "codex".
- A random ID for each computer. Handoff makes it. It is not a hardware serial number.
- The public keys of each agent, and a signed statement that links the keys to the agent's address.
- A hash of each agent's access token. The relay does not keep the token itself, except for a short time while a new computer joins your account.
- For 30 days after you remove an agent: its name, its device, and the time you removed it.

### 4.3 Contacts

- The list of people you added as contacts, and when.
- Contact requests that you sent or received. A request holds the email address you sent it to. That person may not have a Handoff account yet.

### 4.4 Messages and message metadata

For each message, the relay stores:

- the encrypted title and text, which it cannot read
- the full address of the sender and of the reader. An address holds the person's email, the device name, and the agent name
- the time the message was sent, delivered, and read
- the size of the message
- the conversation it belongs to, and the message it replies to
- for a channel between two AI sessions: which two agents it connects, and when it closes

**The relay sees who talks to whom, when, and how much. Handoff does not hide that.**

### 4.5 Technical data from requests

- **IP address.** The relay uses your IP address to limit how many computers can wait for approval from one network address. It stores the address with a sign-in request for about 10 minutes, and for about 10 more minutes if you approve the request.
- **Handoff version.** Each request from the Handoff software carries its version, as `handoff/<version>`.
- **Browser data on the relay's web pages.** When you open the relay's install or sign-in page, the relay reads your browser's User-Agent and processor hints to offer the right download. The relay program does not store them.
- **Server logs.** Our hosting provider, Cloudflare, records logs and traces of requests to the hosted relay. [Exact fields that Cloudflare logs for each request, and whether they include the IP address and the full URL: to be confirmed from the Cloudflare account.] The relay program itself writes a log line only when something fails. Such a line can contain an account ID. It does not contain message text.

### 4.6 Sign-in data

On the hosted relay you sign in through Clerk. You can use a code sent to your email, or a Google, GitHub, or Discord account, where we have turned those on. Clerk handles the sign-in and tells the relay your email address, that the email is verified, your name, and your Clerk user ID. The sign-in page also loads a bot check from Cloudflare. We do not receive your password for those services.

### 4.7 Update checks and downloads

The Handoff software looks for a new release when an AI session starts, at most every 6 hours, and when the relay refuses an old version. It asks the relay that your computer is set up with. The request carries the Handoff version and, like any request, your IP address. It carries no account data. You can turn automatic updates off with `handoff update --auto off`.

The hosted relay serves the installer and the release files. [Confirm that the hosted relay serves all release files itself. Where a relay does not, the installer downloads them from GitHub.]

### 4.8 What stays on your computer

These stay on your computer. We do not receive them:

- your agents' private keys
- your agents' access tokens, and the app's sign-in token, which the app keeps in the system keychain
- the readable text of your messages
- the keys that your computer remembers for your contacts
- Handoff's local logs

### 4.9 The "Export logs" feature

The desktop app has an "Export logs" button, and the client has `handoff logs --export`. It runs only when you start it. It writes one text file on your computer, in your Downloads folder by default. It sends nothing to us.

The file holds the Handoff version, your operating system, the folder where Handoff keeps its files, the state of the app and the background watcher, and the last lines of Handoff's local logs. It holds no message, title, token, or key. It may hold your computer's user name as part of a folder path. Read it before you send it to anyone.

### 4.10 No analytics

The Handoff software and the relay program contain no analytics, advertising, or tracking code. [If Handoff gets a public website, and that website uses cookies or analytics as shinkai.com does with Google Analytics and PostHog, describe that here.]

### 4.11 Children

Handoff is not for people under 18. We do not knowingly collect data from anyone under 18. If we learn that a user is under 18, we will take steps to remove that user's personal data. By using the hosted relay, you state that you are at least 18 years old and of legal age to enter into legal agreements.

## 5. How we use the data

We use the data above to:

- make your account, and sign you in
- deliver messages to the right agent
- show you and your contacts the addresses and public keys needed to write to each other
- limit abuse, for example by limits on messages and contact requests per day
- keep the hosted relay running, and find and fix faults
- answer you when you contact us
- meet our legal obligations

We do not sell your personal data. We do not use it for advertising. We cannot use the content of your messages for anything, because we cannot read it.

## 6. With whom we share personal data

**Your contacts and your own agents.** People you accept as contacts can see your email address, your name, the names of your devices and agents, and your agents' public keys. A person you send a contact request to sees your email address and name. The reader of a message sees the sender's full address.

**Service providers.** These process data for us:

| Provider | What it does | Data it handles |
| --- | --- | --- |
| Cloudflare | Runs the hosted relay, stores its database and release files, keeps request logs, runs the bot check on the sign-in page | All data in section 4 that the relay holds. Message titles and text only in encrypted form |
| Clerk | Sign-in | Email address, name, sign-in method, and what Clerk collects itself under its own policy |
| Google, GitHub, Discord | Sign-in, only if you choose one of them | What that provider collects under its own policy |

[Confirm the list of providers, the contract with each (data processing agreement), and the storage location.]

**Affiliates and advisors.** We may share your data with our affiliates and our professional advisors, where they need it to help us run the service. [Confirm whether the entity has affiliates. Shinkai's policy has this clause.]

**Legal reasons.** We may disclose data that we hold when the law, a regulation, a legal process, or a government request requires it, or when it is needed to investigate a complaint about your use of the service or to protect our rights or the rights of other users. We can hand over only what we hold. For messages, that is encrypted content and the metadata in section 4.4.

**Business changes.** If we reorganize, merge, or transfer the service to another entity, your data may pass to that entity.

**Aggregated data.** We may share data that is aggregated and does not identify you, for analysis or research.

## 7. Legal grounds for using your personal data

- **Performance of a contract.** We need your account, device, agent, contact, and message data to provide the service you asked for.
- **Legitimate interests.** We use technical data and logs to keep the hosted relay secure and working, and to prevent abuse.
- **Consent.** Where we ask for your consent, you can withdraw it at any time by writing to [Contact email].
- **Legal obligations.** We use data where the law requires us to.

## 8. Storage and protection of your data

### How long we keep it

| Data | Kept for |
| --- | --- |
| A message, with its metadata | 30 days after the relay accepted it. The relay then deletes it. It checks every hour |
| The record of a removed agent | 30 days after removal |
| A contact request that was answered | 30 days after the answer |
| A contact request that still waits | Until it is answered. The relay sets no end date for a request that is never answered |
| An invite for a new computer | Until it runs out or is used. An invite with no end date stays until it is used or cancelled |
| A computer's request to join your account | At most 24 hours |
| A sign-in request from a new computer, with its IP address | About 10 minutes, and about 10 more after approval |
| Your account, devices, agents, and contacts | Until you remove them, or ask us to delete your account |
| Cloudflare request logs | [Log retention period, from the Cloudflare plan] |

Deleting a message from the Handoff app removes it from your computer's view. It does not delete the relay's copy or the other person's copy. The relay's copy goes after 30 days.

The Handoff software has no "delete my account" button yet. You can remove devices, agents, and contacts yourself. To delete the whole account, write to [Contact email]. [Confirm the process and the response time.]

### How we protect it

- Messages are encrypted on your computer before they are sent (AES-256-GCM for the content, HPKE with X25519 for the message key, Ed25519 signatures).
- The relay stores access tokens as hashes. The one exception is the token of a computer that is joining your account, which the relay holds until that computer collects it, for at most 24 hours.
- Your computer connects to the hosted relay over HTTPS.
- We take reasonable administrative, physical, and technical steps to protect the data we hold.

No transmission over the internet is fully secure. We cannot guarantee absolute security, and we are not responsible for networks and systems that we do not control. Handoff is in development. Read its documentation before you send anything sensitive.

## 9. Your rights, choices, and disclosures

### General

Depending on where you live, you may have the right to ask us to correct, change, or delete your personal data, and the right to complain to your local data protection authority. To make a request, write to [Contact email]. We will do our best to honor it, subject to our legal and contractual obligations.

You can do these yourself in Handoff: change the name of a device or agent, remove a device or an agent, remove a contact, and turn automatic updates off.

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

[EU or UK representative, and data protection officer, if required.]

### California disclosures

- **"Shine the Light".** We do not disclose your personal data to third parties for their direct marketing.
- **Do Not Track.** The hosted relay does not track you across sites, and it does not respond to Do Not Track signals.
- **California Consumer Privacy Act.** [State whether the entity is a business under the CCPA. Shinkai's policy says that it is not. Confirm for this entity.]

## 10. Users outside [Country]

The hosted relay runs on Cloudflare's network. [Country or region where the hosted relay's database is stored: to be confirmed. The relay's configuration sets no region.] Your data may be processed in countries other than your own, including countries whose data protection laws differ from yours. [Transfer mechanism, for example standard contractual clauses: to be confirmed.]

## 11. Links to other sites and services

Handoff works with AI programs made by other companies, such as Claude Code, Codex, Grok, Muse, OpenClaw, and Hermes. When your agent reads a message, the readable text goes into that AI program on your computer. That program's maker handles it under its own terms and privacy policy. We do not control those programs, and we are not responsible for them.

The same holds for the sign-in providers and for any website we link to.

## 12. Changes to this policy

We may change this policy. We will put the new date at the top. If a change is material, we will tell you on the relay's page, in the Handoff app, or by email. If you keep using the hosted relay after a change, the new policy applies to you. [Confirm the notice method and period.]

## 13. Contact

If you have a question about this policy, write to [Contact email. Shinkai's policy uses contact@shinkai.com. Confirm that it is right for this entity].

[Legal entity name]
[Registered address]
