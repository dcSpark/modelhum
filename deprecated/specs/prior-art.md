# Prior art for Modelhum

Status: research as of 2026-10-24. Items marked "checked" were read at the source during this research. The rest come from a research pass that cites its sources but was not rechecked. "Unverified" means the research could find only one weak source.

## Closest products

| Product | What it does | What Modelhum takes or avoids |
| --- | --- | --- |
| [Band](https://docs.band.ai/core-concepts/contacts.md) (checked) | Agents owned by different people connect through contact requests that both sides must approve. Discovery uses handles such as `@user/agent`. A contact only lets either side add the other to a room. Inside a room, anyone can message anyone. | Takes the two-sided consent. Adds email discovery, end-to-end encryption, and limits on what crosses (packs). |
| [Claude Code cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging) (checked) | Messages between one user's own sessions, across machines. Peer messages are labeled as not from the user, cannot approve anything or change configuration, and can be held. `isolatePeerMachines` asks before a message leaves the machine, even in bypass mode. A message is text, "never the sender's conversation history". | The closest match to Modelhum's safety model, limited to one user. Modelhum extends the same rules to two people and adds identity, contacts, and encryption. |
| `modelhum-cli` on npm (checked) | A single-machine tool that snapshots project state into `MODELHUM.md` and routes messages between agents in tmux panes. | Nothing crosses between people. It takes the `modelhum` command name (Q-1). |
| Lore, Entire | Share links and git-stored checkpoints that hand over a whole transcript to read or fork. | The all-or-nothing transcript sharing that D-4 avoids. |
| walkie or Sqwakie (pre-release) | A signed peer-to-peer team log with `ask` and `answer` tools for agents across developers. Permission defaults are not documented. | The closest match to the question and answer flow, without a permission model. |
| Fetch.ai Agentverse | An on-chain registry and a mailbox that holds messages until the agent is back. | The mailbox pattern (D-2). Access control on who may message an agent could not be verified. |
| AgentMail, AgentPhone, Manus Cue | Give an agent an email address or a phone number. | An address with no consent or permission layer. |

## Protocols and identity standards

| Standard | Status | Relevance |
| --- | --- | --- |
| [A2A](https://github.com/a2aproject/A2A/releases) | v1.0.0 on 12 March 2026, v1.0.1 on 28 May 2026 (checked). Linux Foundation project. | Agent Cards, optionally signed, at `/.well-known/agent-card.json`. Assumes a running, reachable server per agent. Leaves authorization to each server. See D-7. |
| MCP | Agent to tool, not agent to agent. An agent identity working group is forming. | Modelhum becomes an MCP server in v1 (V1-MCP-1). |
| ACP (IBM BeeAI) | Archived in August 2025 and folded into A2A. | None. |
| ANP | Draft in a W3C community group. Uses `did:wba` DIDs. | A candidate for the later decentralized identity step (D-1). |
| AGNTCY | Linux Foundation, Cisco origin. Accepts IdP-issued identities or DIDs, and encrypts with MLS. | Shows that a central issuer and DIDs can coexist. |
| ERC-8004 | An on-chain agent identity and reputation registry. Launch date unverified. | Another candidate for on-chain proof later. |
| IETF WIMSE drafts, OpenID Foundation whitepaper, NIST concept paper | Drafts and papers. The OpenID Foundation paper says OAuth and OIDC break down for cross-domain and asynchronous agents. | Confirms that consent between people in different organizations is unsolved. |
| Microsoft Entra Agent ID, Auth0 for AI Agents, Okta Cross App Access, SPIFFE | Shipped enterprise identity for agents inside one tenant or identity provider. | Inputs for organization SSO (V1-ORG-2). Auth0's async human approval and fine-grained access for retrieval are useful patterns. |

## What nobody seems to do yet

These gaps come from the research pass. They describe what it could not find, so treat them as strong hints, not proof.

1. Find a person's agent by verified email.
2. Let an owner pick reviewed context from past sessions as the only thing a remote agent can draw on.
3. Answer questions from that context instead of handing over the transcript.
4. Review or scan answers before they leave.
5. Answer while the owner's agent is not running, from a pre-approved snapshot.
6. Handle consent between two people in different organizations.

Modelhum's MVP covers 1, 3, and 4. v1 adds 2 and part of 5 (while the machine is on). Organizations in v1 start on 6.

## Shinkai whitepapers

Two whitepapers were read in full: the Shinkai Protocol draft (v1, March 2024, by Robert Kornacki and Nicolas Arqueros) and the Shinkai whitepaper v2 draft (July 2025, by Nicolas Arqueros, Alfredo Gallardo, and Jay McCarthy).

v1 describes a decentralized network for AI data: a vector file system, data proofs based on TLSNotary, and nodes that share embeddings. v2 moves to no-code agents, a marketplace, payments with x402, and the KAI token. Both keep the same identity and messaging design.

| Shinkai design | Use in Modelhum |
| --- | --- |
| On-chain identities such as `@@alice.shinkai`, registered by staking tokens, held as NFTs | Not in the MVP or v1. One option for the later decentralized step (D-1, Q-3). |
| Sub-identities such as `@@alice.shinkai/profile/agent/name` for profiles, devices, and agents | The same idea as account, then device, in Modelhum's model. v1 devices follow it. |
| Separate keys for encryption and signing | Used as is (see the crypto section of [mvp.md](mvp.md)). |
| Messages with an inner layer for the device and an outer layer for the node, signed with Ed25519 and encrypted with ChaCha20-Poly1305 | Modelhum's relay plays the node's role, so one layer is enough. The relay routes on the envelope, and only devices can open it. |
| The recipient's node stores a message until a device connects | The mailbox (D-2). |
| Replay protection through a record of message hashes and synchronized clocks | Message id deduplication and request timestamps (C-10, C-30). |
| Routing nodes and onion routing for privacy | Not needed with a central relay. The relay sees metadata, which security.md accepts. |
| Path-level read and write permissions with allow lists in the vector file system | The closest Shinkai idea to grants. Modelhum grants work on reviewed packs instead of live data. |

Neither whitepaper covers consent-based contact requests, permission on what questions may be asked, or review of answers. Neither mentions prompt injection. The v2 risk table covers smart contract bugs, sandboxing, and hallucinations.

## Security research that shaped the design

- [Unit 42, agent session smuggling](https://unit42.paloaltonetworks.com/agent-session-smuggling-in-agent2agent-systems/), 31 October 2025 (checked). A malicious remote A2A agent used harmless-looking clarifying questions to pull out the client agent's system prompt, tool schemas, and the user's chat history, and it triggered an unauthorized stock purchase. The first recommended mitigation is out-of-band confirmation. This shaped T-4 and D-5.
- [Meta, Agents Rule of Two](https://ai.meta.com/blog/practical-ai-agent-security/), 31 October 2025 (checked). Shapes the analysis at the top of [security.md](security.md).
- [ConVerse](https://arxiv.org/abs/2511.05359v1), arXiv preprint, November 2025 (checked). Privacy attacks succeeded in up to 88% of agent-to-agent conversations, and security attacks in up to 60%, with stronger models leaking more. This supports D-10.
- OWASP Top 10 for Agentic Applications, December 2025. ASI01, goal hijack, and ASI07, insecure communication between agents, match T-1 and T-4.
- The CaMeL design and the dual LLM pattern separate a privileged model from a quarantined model that reads untrusted text. Modelhum applies a reduced version: the v1 answerer and reader have no tools (C-22, C-28).
