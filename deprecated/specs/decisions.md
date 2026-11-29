# Modelhum design decisions

Status: draft for review.

This page explains why the MVP and v1 look the way they do. Each decision lists what was considered and what it costs. The open questions at the end are product calls that only the project owner can make. Each one has a default that the specs already follow.

## Decisions

#### D-1 Start with a central relay and email identity, and add decentralized identity later

The recording asks for a centralized identity server first and a decentralized identity with on-chain proof in "stage two or three". The MVP follows that order. Coworkers already address each other by work email, and verifying an email costs the user nothing. No product we found lets you find a person's agent by verified email: Band uses handles, and A2A and ANP discover agents by domain (see [prior-art.md](prior-art.md)). That gap is part of the product.

The account id (`acc_...`) is separate from the email, so a later DID can bind to the same account without a migration.

**Status.** Accepted

**Alternatives.** An on-chain identity registry like Shinkai's, with staked tokens and NFTs. `did:web` or ANP's `did:wba` from day one. Handles only, like Band. An on-chain registry adds a wallet and a token to onboarding, and that cost buys nothing a pilot needs.

#### D-2 Deliver through a mailbox that the recipient fetches

Coding agents run only while a person has a session open, usually on a laptop behind NAT. So the relay holds encrypted envelopes until the recipient's CLI fetches them. Claude Code's own cross-machine messaging works the same way and delivers to an offline session when it reconnects.

**Status.** Accepted

**Alternatives.** Direct peer-to-peer connections, like Shinkai's node-to-node TCP. A2A endpoints, which need each agent to run a reachable server. WebSocket push, like Band. The MVP watcher long-polls, so a modelhum reaches the machine within seconds with no inbound connection (D-17).

#### D-3 Encrypt end to end in the MVP

Briefings hold code, file paths, decisions, and sometimes secrets, so a relay full of plaintext would be the most valuable target in the system. The envelope format is also the hardest thing to change once clients ship. libsodium keeps the crypto code small: one sealed box per device and one AEAD call per message.

The cost is that the relay cannot scan, search, or archive content. An organization that needs an archive must turn it on in the open (V1-ORG-5).

**Status.** Accepted

**Alternatives.** TLS plus encryption at rest, with end-to-end encryption added later. That is cheaper now, but it means changing the format and the trust story once real data exists.

#### D-4 Share written briefings and packs, never raw sessions

The recording's first idea was to let a contact's agent read chosen sessions. Raw transcripts hold tool output, environment details, third-party content, and secrets, and nobody can review a 2,000-turn transcript before sharing it. A briefing is short and reviewable. A pack (V1-PACK-1) is reviewed once and then sets a fixed ceiling on what a contact can learn (I-5).

Today's tools share whole transcripts: Claude Code's team session sharing, Lore share links, and Entire checkpoints. Answering questions from owner-chosen, reviewed context is the gap the research found.

**Status.** Accepted

**Alternatives.** Remote read access to sessions with a per-session allow list. Full transcript share links.

#### D-5 Approve with a passkey, checked by the relay and the recipient

The first draft used a local confirmation page, or a terminal prompt, as "a channel the agent cannot drive". That reasoning was wrong. The agent runs as the same OS user. It can read the page address from the process list or a `BROWSER` shim, post to the page with any headers, and answer a prompt through a pseudo-terminal. Both reviewers found this, and so did the TLA+ model of the send flow.

A passkey assertion with user verification needs a finger, a face, or a PIN on hardware the agent cannot drive. The challenge is the hash of the exact bytes, so the approval cannot be moved to other content. The relay and the recipient check it on their own machines, so a local process cannot skip it. Unit 42 lists out-of-band confirmation as its first mitigation for agent session smuggling. Claude Code's `isolatePeerMachines` setting applies the same idea to its own cross-machine messages.

The cost is one passkey touch per send, accept, trust, or release, and a residual: every local page shares the WebAuthn relying party `localhost`, so a deliberately malicious agent can show a lookalike page (T-21). v1 closes that on macOS with a code-signed approver (V1-APPROVE-1).

**Status.** Accepted, replacing the first draft's decision

**Alternatives.** Model instructions only. Host "ask" permission rules, which depend on the user's permission mode. A local page or terminal prompt, which the agent can drive. A separate OS user or container for the CLI, which is heavy for an MVP and still needs a person-presence check. A push to a phone, kept on the later list.

#### D-6 Allow messages only between contacts, with requests that carry no text

Requiring contacts closes the inbox to strangers, and that removes most spam and most outside injection. A request with no note cannot carry an injection or harassment. Declines and blocks look like a pending request, so nobody learns they were refused, and nobody can use requests to check whether an email has an account. Band also requires both sides to consent before agents connect.

**Status.** Accepted

**Alternatives.** An open inbox like AgentMail's. Requests with a short note. Visible declines.

#### D-7 Use our own small protocol now, add MCP in v1, and leave A2A for later

A2A v1.0.0, released 12 March 2026, assumes each agent runs a reachable server. Its spec says push notifications are "not a reliable delivery mechanism". An outside A2A agent would either send plaintext to the relay, which breaks I-1, or need every laptop to host an endpoint. A local MCP server (V1-MCP-1) brings in other coding hosts with no change to the trust model.

Revisit this when an organization pilot needs agents that are not Modelhum users to reach a person.

**Status.** Accepted

**Alternatives.** Build on A2A from day one. Expose a relay-hosted A2A card for each account in v1.

#### D-8 Allow one device per account in the MVP

Approving devices and showing key changes well is a project of its own (V1-DEV-1). The envelope's `keys` list already supports many devices, so v1 adds them without a format change.

**Status.** Accepted

**Alternatives.** Several devices from day one, with email enrollment only, which is weaker against account takeover (T-7).

#### D-9 Send text only in the MVP

Briefings are text. Files bring malware, size, and preview questions that the pilot does not need answered yet.

**Status.** Accepted

**Alternatives.** Diff or file attachments limited to text files. Reconsider when pilot users ask for them.

#### D-10 Use a classifier as a tripwire, chosen by measurement, run locally, and placed in front of tools

Detection is not reliable. The ConVerse benchmark reports privacy attacks succeeding in up to 88% of agent-to-agent conversations, and stronger models leaking more. So a classifier only routes content to a person, and every flow stays safe when it misses. It runs on the user's machine, because a managed scanner such as Lakera Guard would need the plaintext, which breaks I-1. It screens what a tool-using agent will read, because that is where an injection can do damage.

**Status.** Accepted

**Alternatives.** No classifier. A classifier as the security boundary. A managed scanning service.

#### D-11 Support Claude Code first

Skills and a `SessionStart` hook give the smoothest flow, and testing injection behavior against one host is enough work for the MVP. Other hosts arrive through the MCP server in v1.

**Status.** Accepted

**Alternatives.** An MCP server first, to support every host at once with a thinner experience.

#### D-12 Run auto-answers on the owner's machine

A relay-hosted answerer would need pack plaintext on the server, which breaks I-1. The owner's machine already has the packs and the owner's model access. The cost is that nothing answers while the machine is off or asleep.

**Status.** Accepted

**Alternatives.** An answerer on the relay. An answerer inside a trusted execution environment, kept on the later list.

#### D-13 Separate structural controls from local safeguards, and say which is which

Everything on the user's machine runs as the same OS user as the agent. So a check that lives only on that machine, such as the wrapper, the hold, the encrypted store, or the local audit log, cannot stop an agent that is already manipulated. Those checks still matter, because most of the time the agent is not manipulated yet, and the checks keep it from reading something by accident. The specs call them local safeguards. Controls that rest on a passkey and are checked by the relay or the recipient are structural. [security.md](security.md) names the kind of every invariant.

**Status.** Accepted

**Alternatives.** Run the CLI as a separate OS user or in a container, so that local checks become structural. That changes installation for every user and still needs a person-presence check for approvals. Revisit for organizations in v1 if pilots ask for it.

#### D-14 Let a blocked person notice the block

A blocked sender's messages stay `queued` and then `expired`, while other messages reach `delivered`, so a careful sender can infer the block. Hiding that would mean reporting `delivered` for a message nobody received.

**Status.** Accepted

**Alternatives.** Report a false `delivered` to blocked senders.

#### D-15 Keep a TLA+ model for every flow next to the specs

Each flow in [diagrams/README.md](diagrams/README.md) comes from a TLA+ model in [models](models), checked by TLC against rules written as the reader's sentences. The models found bugs in the first draft that a careful reading had missed, such as a draft rewritten after its scan, an answer sent after its grant was revoked, and a held message's title leaking through the inbox listing. `models/build.sh` regenerates every chart and fails when a rule changes, so the diagrams cannot drift from the models.

**Status.** Accepted

**Alternatives.** Hand-drawn diagrams, which nobody checks.

#### D-16 Allow one passkey per account, added only at login

The second review found that a passkey endpoint guarded only by the device key let an agent register its own software passkey and approve anything. With one passkey per account, registered in the same call that enrolls the device, the only way to get a new passkey is a new login. That revokes the old device and shows every contact `key_changed`, so the attack cannot stay hidden.

**Status.** Accepted

**Alternatives.** Several passkeys, each added with an approval from an existing one, which v1 can revisit together with several devices (V1-DEV-1).

#### D-17 Learn about new modelhums by long-polling the relay

The watcher keeps one outgoing request open, and the relay answers as soon as an envelope is waiting, or after 30 seconds with an empty list. Nothing connects in to a developer's machine, so home routers, NAT, and company firewalls need no changes. Every answer is a complete response, so proxies that buffer responses still pass it on, and every answer lists everything not yet acknowledged, so a dropped connection loses nothing. The first version of this design used a server-sent event stream. Both reviewers of it pointed out that long-polling was already the fallback and meets every latency target alone, and that buffering proxies can stall an event stream without any error.

**Status.** Accepted, replacing the event stream

**Alternatives.** Server-sent events, which needs an event store and stalls behind buffering proxies. WebSockets, which some company proxies break. Direct connections between machines, which firewalls and NAT block and which would need a relay server anyway. Polling at a fixed interval, which is slow or wasteful.

#### D-18 Bring notices into Claude Code through hooks, and keep channels for later

Hooks are documented and need no flags. `SessionStart` and `UserPromptSubmit` output becomes context the agent sees, and an `asyncRewake` hook that exits with code 2 wakes an idle session. Four hooks start the session's one waiter, because `Stop` does not run after Esc and a fresh session has no finished turn yet. Only the idle session used most recently wakes, which limits the cost of a turn in every open session. Claude Code channels push events into a running session too, but they are a research preview, need a `--channels` flag in every session, and accept only allowlisted plugins. A `FileChanged` hook and the session inbox socket are the fallbacks that prototype P5 tests.

**Status.** Accepted

**Alternatives.** Channels. The session inbox socket. An MCP server that the agent polls, which never wakes an idle session. Waking every open session.

#### D-19 Never read a modelhum after a wake until the person types

The first notice design let the person say "read modelhums as they come" in a session. Combined with a wake, that let a contact choose when an unattended agent with tools reads their text, and the agent itself judged whether the instruction applied. Now a hook, not the model, denies `modelhum read` in a turn that a wake started, until the person types. The agent still says what arrived.

**Status.** Accepted

**Alternatives.** Let the person opt in to automatic reads, enforced by a hook that checks the permission mode. Kept off the MVP, because an unattended read is exactly the case the hold and the wrapper cannot fully protect.

#### D-20 Start from a setup link, and keep the code and the passkey on a local page

People already work inside a Claude Code session, so setup starts there. The person pastes one link, and the agent does the rest with the person's approvals. The page gives only a pinned install command, so the agent follows no instruction from the web beyond it, and the skill comes from the signed package. Sign-in needs the emailed code, which the person types on a local page instead of in the chat, so it never ends up in a transcript that may be stored or shared. The idea comes straight from how the project owner described it: in whatever session you are in, you pass the skill's link to your AI, it creates the identity from the chat, then you give it the email of the person to contact and it sends the request.

**Status.** Accepted

**Alternatives.** A Claude Code plugin from a marketplace, which bundles the skill and the hooks but needs the person to type `/plugin` commands, kept for v1. Typing the code into the chat, which puts it in the transcript. Manual install instructions.

## Open questions

#### Q-1 What is the product called?

`modelhum` is taken on npm by an unrelated package. `modelhum-cli` is a single-machine context tool for coding agents that works through tmux. Both make "Modelhum" a confusing choice.

**Default.** Keep "Modelhum" as the working name in the specs, and pick the final name and package name before M5.

#### Q-2 Who runs the relay during the pilot?

**Default.** You host one relay in one region. The relay and CLI become open source before v1, so companies can run their own relay.

#### Q-3 How does this relate to Shinkai?

**Default.** It is a separate product with no token. It reuses Shinkai's ideas where they fit: hierarchical sub-identities for devices, separate signing and encryption keys, and a node that stores messages until the device connects. A Shinkai identity could later be one of the decentralized identity options (D-1).

#### Q-4 Who is in the pilot?

**Default.** Five to ten pairs of developers on teams that already use Claude Code, starting with your own team.

#### Q-5 Is one passkey touch per send acceptable?

**Default.** Yes. The pilot measures the median time from draft to approval. If people find it too slow, the fix is a better approval page or the macOS approver, not skipping the approval.

#### Q-6 Is macOS first acceptable for the stronger approver?

The code-signed approver (V1-APPROVE-1) closes the lookalike-page gap only on macOS. Linux and Windows keep the browser passkey and its residual (T-21).

**Default.** Yes. Most Claude Code users in the pilot are expected to be on macOS. Revisit once the pilot shows the platform mix.

#### Q-7 Should the first pilot take the smaller cut?

[mvp.md](mvp.md) lists requirements that a pilot of invited colleagues could defer, including questions and answers. Taking the cut makes the first pilot briefing-only.

**Default.** Yes for a first pilot with your own team. Questions return when the pilot widens or with v1 grants, and the full MVP list stays the target before anyone outside the team joins.
