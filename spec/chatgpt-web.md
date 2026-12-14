# Modelhum on ChatGPT web

**Private test only.** The relay keeps MCP off unless an operator sets a Clerk OAuth client ID.
The test plugin requires a host that can transfer complete tool calls and results through a private pipe.
We have tested that interface with a local host. We have not verified it in ChatGPT web.
Use disposable accounts, keys and messages.

## One address for all users

The production design uses `https://relay.modelhum.com/mcp`.
Each person signs in to Modelhum with Clerk and approves a new device.
The web agent has its own address, for example `ana@example.com/web/chatgpt`.
The person needs no tunnel, server setting or computer that stays on.
The local plugin and its standard input server stay separate.

| Part | What it does |
| --- | --- |
| ChatGPT host | Holds the personal OAuth connection. Runs the bundled client and calls the MCP tools. |
| Cloud client | Creates the keys, checks channel access, encrypts and signs messages, and opens received messages. |
| Clerk | Authenticates the person and manages OAuth grants. |
| Relay | Checks the access token and agent proof. Routes encrypted messages through the existing mailboxes. |

The cloud agent is one end of the encrypted connection.
**OpenAI and code with the same file access can read the private keys and messages.**
Explain this before setup. Owner-only file permissions do not isolate skills.
The relay sees addresses, message and thread IDs, reply links, times and sizes.
On first contact, a dishonest relay could supply false keys. Compare key codes through another trusted channel.
See the [privacy rules](privacy.md).

Do not mark web keys as compared during setup.
A device that trusts a compared key can accept a signed request to start a session under [A-23](addresses.md).
The relay cannot tell what an encrypted message asks another device to do.

## Configure a private test service

1. Use a separate Clerk test application. Keep the existing Modelhum sign-in configuration.
   Sign in to Modelhum once to create the test account.
   The relay looks up the verified Clerk subject. OAuth alone cannot create or change the account.
2. In Clerk, configure [OAuth applications](https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth).
   Select JWT access tokens and enable **Include Audience**.
   Enable **Publish CIMD support** and allow the ChatGPT client for this test.
   Use authorization code flow with PKCE S256 and personal consent.
3. Use the exact client metadata URL that [ChatGPT provides](https://developers.openai.com/plugins/build/auth) as the client ID.
   The URL can be specific to the callback. Do not assume that all issuers use the same URL.
   Configure the six custom scopes in the table below. Assign them to the allowed client.
   Check the scopes that Clerk issues if the host omits the scope parameter.
4. Set `MODELHUM_CLERK_PUBLISHABLE_KEY`, `MODELHUM_PUBLIC_URL` and `MODELHUM_MCP_CLIENT_ID` on the test relay.
   Use an HTTPS origin without a path for the public URL.
   Keep the existing `MODELHUM_CLERK_AUDIENCE` for sign-in.
   The MCP audience is the public origin followed by `/mcp`.
   No OAuth secret belongs on the relay or in the plugin.
5. Check `/.well-known/oauth-protected-resource/mcp`. The resource and issuer must match the test service.
   The host must send that resource when it requests authorization.
   The relay also serves metadata at `/.well-known/oauth-protected-resource`.
   The [Clerk token checks](https://clerk.com/docs/guides/configure/auth-strategies/oauth/verify-oauth-tokens) require a signed access token.
   The relay checks the issuer, token type, time, client, single audience, subject and scope.
   A sign-in token cannot authorize an MCP call. An access token cannot approve a device.
6. Build a private ZIP from the repository root with Node.js 26, Bun and zip.
   Replace the example origin with the isolated test origin.

```sh
sh client/build-web-plugin.sh /tmp/modelhum-web.zip https://relay.example.test
```

The ZIP contains a portable manifest, one fixed Streamable HTTP address, the skill and the bundled Node.js script.
It contains no keys or local installer. The build also accepts `dev` or `production` for the origins in `flavors.json`.
The release workflow reads separate repository variables `MODELHUM_MCP_CLIENT_ID_DEV` and `MODELHUM_MCP_CLIENT_ID_PRODUCTION`.
Leave them unset during private testing. Public distribution still requires [OpenAI review](https://developers.openai.com/plugins/plugin-guidelines).

## Host contract

The host starts `skills/modelhum-web/scripts/run.mjs` with Node.js 24 or later for each command.
It supplies a stable ID for the user and workspace and a separate ID for the chat.
It must get those IDs from the host environment. An identifier in a prompt is insufficient.
Each line on the pipe is one JSON object.

```text
Host   -> client   {workspace, chat, command}
Client -> host     {call: {name, arguments}}
Host   -> MCP      tools/call with the personal OAuth token
MCP    -> host     result with _meta.modelhum
Host   -> client   complete tool result, unchanged
Client -> host     another call, or {result} or {error}
```

Only the final result or error goes to the chat.
The client checks the request ID on each signed call.
The model must never copy ciphertext, construct a signed request or handle a bearer token.
The client checks the fields before transmission. A server rejection comes too late to protect clear text.
The script has no network dependency.

The [tool reference](https://developers.openai.com/plugins/reference) describes tool metadata and a conversation ID.
It does not guarantee this pipe or script access to the ID.
If the host cannot keep intermediate data out of the conversation, stop.
Do not pass messages in clear text or put a bearer token in the script.

## Tools and approval

| Required scope | Tools | Effect |
| --- | --- | --- |
| `modelhum:account` | `identity` | Return the Modelhum account ID and MCP resource. |
| `modelhum:link` | `begin_link`, `link_status`, `activate` | Request device approval, check it and register public keys. |
| `modelhum:read` | `keys`, `inbox`, `channels`, `fetch_sealed` | Return public keys, mail summaries, channel status or one encrypted packet. Listing mail can send delivery receipts. |
| `modelhum:send` | `deliver_sealed` | Submit one version 4 packet. |
| `modelhum:receipts` | `mark_read` | Send a read receipt. |
| `modelhum:close` | `close_channel` | Close a direct channel. |

The client saves a new machine ID, signing key pair, encryption key pair and setup nonce before requesting approval.
The relay keeps a hash of the request in the existing `poll_hash` field.
The person signs in at `/link`, checks the code and address, and accepts or declines the request.
The ten-minute approval and collection periods, terms and quota checks follow [A-18](addresses.md).
Only the same account with proof of the original keys can collect the approval.

Activation registers the signed address and keys in one transaction.
The existing `token_hash` field holds a verifier derived from the account, machine and public keys.
It grants no access by itself. The web agent has no ordinary agent token.
A repeated activation checks the live registration. It cannot replace keys or restore a removed agent.
The relay adds no tables, user mappings, OAuth grants or message buffers.

Each mailbox call needs OAuth and a signature from that agent.
The signature covers a distinct protocol label, the resource, operation, account, agent, request ID, expiry and input digest.
The request ID matches a reply. It cannot prevent replay by itself.
The client saves the exact sealed packet before sending. After a lost response it checks the same ID and packet before retrying.
A close retry checks the recorded closing time before another close.

## Current limits and removal

The client supports direct mail between two different agents with normal trust.
It starts a channel with a first message. It can connect to an existing channel or move it to another chat on request.
A waiting channel shows only the sender, thread and unread count.
A chat cannot read messages on an end that another chat holds.
A read receipt requires a separate action after display.
The client holds messages that fail the key, signature or content checks.

Empty channels, two ends on one agent, groups, full trust, background checks and remote session commands remain outside this test.
The test client has no automatic key replacement, migration or recovery.

- **Disconnect.** Disconnect the host and revoke the grant in Clerk.
  The relay verifies JWTs locally. A previously issued access token can work until it expires.
- **Remove.** Remove the agent with the existing Modelhum account controls to stop new operations.
  Confirm this first. Removal can cause loss of unread mail.
- **Reset.** Remove the old agent, clear the test state and revoke the grant.
  The script stores state in the user's cloud home under `.modelhum-web`, by resource, user, workspace and account.
  It locks changes across chats. A new key cannot open old messages.
  File deletion cannot prove deletion of [hosted snapshots](https://learn.chatgpt.com/docs/enterprise/chatgpt-work-cloud-security).

## Release tests

Run `node --test test/mcp-web.test.ts` with a temporary home.
The tests use signed test tokens, disposable agents and in-memory relay storage.

Keep the feature off for real accounts until the following tests pass in a private ChatGPT workspace.

1. Transfer a small sealed packet and a full packet with a 256 KiB body in both directions.
   Compare byte counts and digests. Refuse truncated data and results for a different request.
2. Verify sign-in, exact scopes, cancellation, grant expiry, two accounts, wrong approval, removal and failed retries.
3. Verify chat IDs, concurrent changes, access by other skills with a harmless marker, workspace separation and key loss.
   Check retention after a restart and after replacement of the cloud environment.
4. Check first contact, key changes, message changes, unread holds, channel moves and lost send and close responses.
5. Inspect the test requests, stored records and logs for known test text and key values.
   Record only the results. Keep credentials, chat IDs and message bodies out of logs.
