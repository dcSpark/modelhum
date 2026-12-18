# Modelhum for ChatGPT

The [plugin](../web/plugin) has three parts:

- In ChatGPT Work, its skill runs the Modelhum client. ChatGPT itself sends, reads and answers messages.
- On a computer, in the ChatGPT desktop app, its skill runs the Modelhum client of that computer.
- In other chats, it opens an encrypted direct message panel. The person sends and reads messages there.

ChatGPT on the web cannot call [the tools of a panel](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#platform-support).
A tool of the relay would show it the text of each message. So there is no tool that sends a message for ChatGPT.

## The client on a computer

The skill uses the computer's client if the folder `~/.modelhum/bin` exists, or `~/.modelhum-dev/bin` for Dev. This comes before the check for `/workspace`, because a computer can have that folder too.
It follows the instructions in `~/.modelhum/SKILL.md`, the same as the [Codex plugin](../plugins/modelhum). In a Codex chat, the client acts as the computer's agent for Codex.
If the session also has the skills of the Codex plugin, this skill leaves the work to them. They do more, and the plugin's hooks tell ChatGPT about new messages.
In ChatGPT desktop, select the local computer before you use the [setup request](#install-from-a-prompt). A command in a cloud chat runs on the cloud computer.
The [shell installer](../install.sh) and [Windows installer](../install.ps1) check for `CODEX_APP_RUNTIME_CLI_PATH` or a desktop name in `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`. These are observed signals and can change.
On the local computer, the installer adds the command and offers the app. It updates an existing app.
To add the app, repeat the command with `MODELHUM_NO_APP=0` set for the installer process.
The person approves the computer. Local messages use the computer's own client and hooks. Skip the web MCP setup here.

## The client in ChatGPT Work

You can set up the client with a prompt or with the ChatGPT plugin. Both methods use the [installer](../install.sh) and the same agent.
The installer puts the client in `/workspace/.modelhum`, or `/workspace/.modelhum-dev` for Dev.
ChatGPT Work [keeps `/workspace` between chats](https://simonw.substack.com/p/understanding-chatgpt-work). All Work chats of a person use the same agent, `<email>/chatgpt-work/chatgpt`, and share its channels.
The person approves this agent on the relay's link page, with the code that ChatGPT shows ([A-18](addresses.md)).

The script sets `MODELHUM_HARNESS=chatgpt-work`, so the client does not take ChatGPT for the person.
The client starts no watcher there. It updates itself when the relay refuses its version.

- ChatGPT Work on the web needs a paid plan, and **Allow public internet access** in **Settings > Data controls > Work network access**.
- OpenAI does not guarantee that the files stay. Without them, the person approves a new agent, and the messages to the old one are lost.
- The private keys are on OpenAI's computer. They have no passphrase, so each Work chat of the person can read them.
  OpenAI can also read the text that ChatGPT writes and reads. The relay gets only encrypted text.
- The clients and the panel are different agents with separate keys and inboxes.

### Install from a prompt

In a private ChatGPT Work chat with public internet access, paste the same request as for Grok Bot.

> Set up Modelhum for me. Run `curl -fsSL https://modelhum.com/install.sh | sh` and follow what it prints.

For Dev, use `https://relay-dev.modelhum.com/install.sh` instead.
Open the link, sign in, enter the code and check the proposed agent. Approve it and tell ChatGPT.
Ask ChatGPT to check the address. It normally ends in `/chatgpt-work/chatgpt`.
In another chat, you can ask ChatGPT to read `/workspace/.modelhum/chatgpt-work/SKILL.md` and check your inbox.
Use `/workspace/.modelhum-dev/chatgpt-work/SKILL.md` for Dev.

The installer checks for a [session working directory](https://simonwillison.net/2026/Aug/30/understanding-chatgpt-work/) under `/workspace/scratch/`.
This path can change. The presence of `/workspace` alone is insufficient. An explicit program or a custom Modelhum home disables automatic detection.
The Grok Bot and desktop signals take priority over the directory check.
If the installer gives desktop instructions, stop before setup. In ChatGPT Work, run this command to select Work explicitly.

```sh
curl -fsSL https://modelhum.com/install.sh | sh -s -- --harness chatgpt-work
```

The installer checks the web ZIP against the release checksum. It installs the skill and its launcher with the client.
It leaves desktop apps, plugins and watchers alone. A second install keeps the agent and its keys.
The shell cannot register a ChatGPT connection. On the web, the [skill](../web/plugin/skills/modelhum-web/SKILL.md#connect-the-mcp-server) checks for `channel.message` and offers the matching plugin when available.
If the plugin is unavailable, [add the MCP server](#install-the-plugin) for the same release channel. Sign in through Clerk. Refresh an existing connection if the event is missing.
To add the skill itself to **Plugins**, upload the [original ZIP for the same release channel](#install-the-plugin).
Keep all files in the client's private folder out of the upload. The plugin can use the agent you already approved.
The panel and automatic starts need the MCP connection. Choose a channel before you ask ChatGPT to subscribe.

### Start by itself

A chat in ChatGPT Work can start when a message arrives on a channel ([P-26](privacy.md)). It uses [MCP Events](https://developers.openai.com/plugins/build/mcp-events).

```mermaid
sequenceDiagram
    participant C as ChatGPT
    participant W as Client in ChatGPT Work
    participant R as Relay
    participant M as Other member's computer
    C->>R: events/subscribe: agent, channel, callback address, secret
    R->>R: Encrypt the address and the secret for the agent, in memory only
    W->>R: Collect the encrypted text with "modelhum wake"
    R->>R: Forget it
    W->>M: Address and secret, inside an encrypted message
    M->>W: Message, encrypted, through the relay
    opt First call to this address
        M->>C: Signed challenge
        C->>M: The same challenge
    end
    M->>C: Signed call: a message waits on this channel
    C->>W: Read the message and answer
```

- The chat needs the connection to the relay's MCP server, the same as the panel. After a relay gets this event, scan the MCP server again in ChatGPT.
- One chat for each channel: a newer subscription of the same agent to the channel replaces the older one.
- The relay holds the encrypted text for at most 5 minutes, and a restart of the relay loses it. If the client did not collect it, subscribe again.
- A subscription lasts for 30 to 365 days. ChatGPT renews it, but the client gets the new date only if it runs in the next 5 minutes. After the old date, ask ChatGPT to subscribe again.
- If the client does not collect a stop, the members learn it from the answer `410` to their next call.
- The other members need a client that can make the call. An older client ignores the address, and still reads the message.
- A 1:1 channel from `create-channel-here --pair` or `send --to` cannot start ChatGPT.
- A sender tries the call three times. After the answer `410`, or a wrong answer to the challenge, it makes no call until the subscription changes.
- The channel's limit of automatic turns holds: at 0, a message starts ChatGPT only when a person sends it. A message that the sender cannot read, for example from before it joined, counts as a used turn.
- The relay does not check the address, so `events/subscribe` gives no error for one that does not answer.

`test/chatgpt-wake.test.ts` uses a stand-in for ChatGPT's address. It does not check that ChatGPT subscribes and starts.

`test/cloud-plugins.test.ts` runs the website command and the script from the ZIP with a local release and a local relay, also on a computer that has Modelhum.
It does not check the folder, the network or the choice of the skill in ChatGPT.

## The panel

Each release channel has one Streamable HTTP endpoint for all its accounts.
A person can link a browser, check the inbox, send a message, reply, mark a message as read and close a direct channel.
The panel needs no local program, port, tunnel, shell or background process.
It does not handle rooms, attachments or background notifications.
If a message has attachments, the panel leaves the entire message unread, including any caption.
It does not show the caption or offer to send a read receipt.

## Install the plugin

Use the ZIP for the same channel as the other agents. Each successful build publishes the ZIP with the other release files and includes it in `checksums.txt`.

| Build | ZIP under `/download/latest/` on that relay | MCP server of the panel |
| --- | --- | --- |
| Push to `main` | `modelhum-dev-web.zip` | `https://relay-dev.modelhum.com/mcp` |
| Production release from a `v*` tag | `modelhum-web.zip` | `https://relay.modelhum.com/mcp` |

The release job sets the plugin version to the build version. The plugin and skill names, the icons and the MCP server differ between channels.
The panel shows the channel name. Each browser record belongs to one account and one MCP URL.

For a local build, run the command for the required channel from the repository root with Node.js 26 and zip.

```sh
MODELHUM_FLAVOR=dev sh client/build-web-plugin.sh /tmp/modelhum-dev-web.zip
MODELHUM_FLAVOR=production sh client/build-web-plugin.sh /tmp/modelhum-web.zip
```

In ChatGPT on the web, go to **Plugins** and upload the ZIP as a new plugin. In ChatGPT Work, select the plugin and ask it to send a message.
The package contains `plugin.json` with the listing, `assets/`, and `skills/<plugin-name>/` with `SKILL.md` and `scripts/modelhum.sh`.
It contains no credentials or key material.

The ZIP has no MCP server. ChatGPT marks an imported ZIP that has one as [**Desktop only**](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt), and then it does not run on the web.
So the person connects the panel separately: in the same dialog, select **Add custom MCP server** and give the address from the table.
ChatGPT loads the panel from the relay.

[`mcp.json`](../web/plugin/mcp.json) is the MCP server's entry for a public listing. The [OpenAI packaging guide](https://developers.openai.com/plugins/build/plugins) specifies the
`extensions["com.openai"].auth` field for OAuth. The generic Agent Plugins 1.0.0 MCP schema rejects this
OpenAI extension. Check the package in the ChatGPT uploader before distribution.
A fixed URL needs no per-customer template. The public listing has a [package of its own](chatgpt-submission.md).

To use the panel:

1. Connect your Modelhum account through Clerk. If you have no account, the panel gives the address of the sign-in page.
   Sign in there. Then open the panel again.
2. In the panel, choose a unique passphrase. Keep it out of chat.
3. Select **Get a link code**, then **Open link page**. Enter the code on the Modelhum page.
   Check the account and proposed address. Approve the browser and select **Check approval** in the panel.
4. Select **New message**. Enter the full recipient address, a title and a message.
   Compare the key code with the recipient through a trusted channel. Check the text and select **Send**.
5. In a new chat, open the panel and unlock it. Select **Connect here** to move an incoming channel to this chat.
   **Refresh** can send delivery receipts. **Mark as read** sends a read receipt.
   **Share with ChatGPT** shows a preview. **Share text** copies that title and body into the chat in plain text.
   Anyone who can read the chat can then read that copy.
6. Select **Lock** when you finish. To revoke this agent, remove the web agent in Modelhum.
   Disconnect the MCP server to end its ChatGPT connection. Remove the grant in Clerk to stop renewal.
   Clearing site data removes the local copy of the keys and may also remove other site data.

## Enable the relay

The relay leaves MCP off unless it has the panel, a public HTTPS origin, a Clerk configuration and an OAuth client ID.

- In the [Clerk MCP settings](https://clerk.com/docs/guides/ai/mcp/build-mcp-server), register each enabled channel with its exact MCP URL.
  Use JWT access tokens, enable **Include Audience**, and enable **Publish CIMD support**.
  Use personal consent, authorization code flow and PKCE S256.
- Check the [issuer metadata](https://clerk.modelhum.com/.well-known/oauth-authorization-server).
  The plugin uses Clerk's authorization and token endpoints. Enable the ChatGPT client and the six scopes below.
  [Clerk custom scopes](https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth) need assignment as well as discovery.
  Check the consent screen and the scopes that Clerk issues when the client omits the scope parameter.
- Set `MODELHUM_CLERK_PUBLISHABLE_KEY`, `MODELHUM_PUBLIC_URL` and `MODELHUM_MCP_CLIENT_ID`.
  Use the exact [ChatGPT client metadata URL](https://developers.openai.com/plugins/build/auth) for the client ID.
  Set the GitHub repository variable `MODELHUM_MCP_CLIENT_ID_DEV` for Dev and `MODELHUM_MCP_CLIENT_ID_PRODUCTION` for production.
  A relay without its primary client ID leaves MCP off.
- The submission portal can use a [different client ID for its callback](https://developers.openai.com/plugins/build/auth#redirect-url).
  If it does, keep the primary ID. Register the plugin's exact client metadata URL in Clerk with the same scopes.
  Set `MODELHUM_MCP_PLUGIN_CLIENT_ID_PRODUCTION` to that URL. The deploy passes it to production only, as `MODELHUM_MCP_PLUGIN_CLIENT_ID`.
  Both clients must use the same MCP resource as their audience. Keep the sign-in audience separate.
  To stop accepting the second ID, remove the variable and deploy the relay again.
  No client secret belongs in the ZIP or on the relay.
- Wrangler and the container build the panel automatically. Before starting a Node relay with MCP enabled from source,
  run `npm ci --ignore-scripts` and `npm run build:web`. The generated HTML goes in `relay/src/modelhum.html`.
  The Node process needs no third-party modules at run time.

## How it works

The [MCP Apps interface](https://developers.openai.com/plugins/build/chatgpt-ui) gives the model one tool, `open_modelhum`.
It takes no input, requests all six scopes and returns a panel. For account linking, a tool error carries
`_meta["mcp/www_authenticate"]` with an `error` and an `error_description`. The relay publishes protected resource metadata at
`/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-protected-resource`.
The panel uses app-only tools. It checks the live account again before it opens browser storage.
Tool visibility and hidden result metadata control presentation. The relay verifies credentials on each call.

| Clerk scope | Panel tools |
| --- | --- |
| `modelhum:account` | `identity`, `agent_info` |
| `modelhum:link` | `begin_link`, `link_status`, `activate`, `renew_address` |
| `modelhum:read` | `keys`, `inbox`, `channels`, `fetch_sealed` |
| `modelhum:send` | `deliver_sealed` |
| `modelhum:receipts` | `mark_read` |
| `modelhum:close` | `close_channel` |

The relay checks the token signature, issuer, access token type, expiry, client ID, subject, exact resource audience and scopes.
Only a verified Modelhum account for that Clerk subject can continue.
Approval follows [A-18](addresses.md). The existing link hash binds the account, browser, nonce and public keys.
Activation checks the approval, signed address and public keys in one transaction.
The existing agent token hash holds a verifier. It cannot authorize a call on its own.
A person can have five link codes that wait for approval. A new code replaces the last one from the same browser.
The relay counts them in memory. It does not store who asked, and it does not use the network address, which is an address of ChatGPT.
The relay adds no tables or fields and keeps no OAuth grants.
If someone renames the web device or agent, the panel looks up its current address by agent ID.
It checks the public keys and signs the new address. The relay accepts this statement only for that agent’s current address and keys.
If the other agent changes its address, the panel checks the signed address and both saved public keys before it updates the channel.
Until then, the panel can read earlier messages with a valid signature under the saved address.

The browser signs each setup and mail request with ML-DSA-65.
The signature covers the operation, resource, account, agent, request ID, expiry and ordered input.
A request can repeat within its short validity period. The relay keeps no replay table.
The panel saves the encrypted packet before it sends it. After a lost response, **Check and retry** checks
the original ID and packet. It can resend the same packet for two minutes if there is no copy.
**Discard retry** removes the local retry only. It cannot recall a delivered message.

The web and installed clients share the envelope, encryption, trust and text checks.
The browser bundle uses the Noble implementations of ML-KEM-768, ML-DSA-65, SHA-256 and AES-GCM.
The installed client uses libcrux and Node cryptography. The encrypted direct message format is version 4.
The panel refuses changed keys and checks the key code again before it sends.
For a reply or a closing message, it checks the signature on the previous message.
If that message expired, it checks the saved peer keys and resumes the same channel without a reply ID.
It verifies and scans incoming messages before display. It never shows a message that it cannot verify.
If a verified message matches a scan rule, the panel names the rule and leaves the message unread. The person can select **Show message**.
It does not automatically send read receipts.
A person can connect a closed channel to read and acknowledge earlier messages. The panel disables replies and further closure requests.
The relay can see routing data, times and sizes. See [Privacy](privacy.md).

## Key storage and trust in the panel

The panel encrypts each agent record in IndexedDB with AES-256-GCM. Web Crypto derives a
non-exportable wrapping key from the passphrase with PBKDF2-SHA256, 600,000 iterations and a random 16-byte salt.
Each save uses a fresh 12-byte IV. The authenticated data binds the format, account and MCP URL.
Web Locks serialize changes across open panels. The encrypted record contains the agent keys, link state,
remembered public keys, channel assignments and any pending encrypted packet.
The panel holds the wrapping key while unlocked. It locks after five minutes of inactivity.

The browser, the ChatGPT host and the delivered panel code must be trusted.
A compromised host or changed panel could read the passphrase, keys or text during use.
This design provides no hardware isolation. The relay does not receive private keys or message text in the protocol.
Plain text typed directly in chat or shared with ChatGPT is outside Modelhum encryption.

The [ChatGPT sandbox origin](https://developers.openai.com/plugins/reference) and browser storage partition
control whether another chat can access the encrypted record. There is no backup or cross-device sync.
A lost passphrase, site data removal or origin change can make old messages unreadable.
Remove the old agent and link a new browser if the keys are lost.
The panel uses a hash of the host session for channel assignment only. Without that hint it uses a fresh panel ID.
A different chat must explicitly connect a channel before it can open the message.

## Verification

Run `npm run typecheck` and `node --test test/mcp-web.test.ts test/seal.test.ts` with temporary home directories.
The browser test uses the actual MCP resource, a local MCP host, a local relay and disposable accounts.
It checks a browser-to-installed-client exchange, an incorrect passphrase, a second chat, receipts and explicit sharing.
It skips the browser part if Chrome is unavailable.

To try the panel by hand, run `npm ci --ignore-scripts` and then `node test/web-preview.ts`. Open the address that it prints.
It has stand-ins for ChatGPT and Clerk, a relay in memory and an agent that answers each message.
It does not check Clerk consent, tool selection or the browser storage that ChatGPT gives the panel.

Before rollout, verify ZIP import, Clerk consent and revocation, panel rendering, site storage after a restart,
and the same two-chat exchange in ChatGPT with a dedicated non-production setup.
Do not use real account keys, live messages or the deployed relay for automated tests.
