# Modelhum product brief

Status: draft 2, revised after two rounds of adversarial review. "Modelhum" is a working name (Q-1).

Modelhum lets your coding agent brief a colleague's agent and answer its questions. You approve everything that leaves your machine with a passkey. In v1 you can also let your machine answer a trusted colleague's questions from material you approved in advance.

## The problem

Work in progress now lives inside long agent sessions. The session knows why a migration was done this way, which approach failed, and what is left. When a colleague picks up the work, or needs one answer from it, the context has to cross by hand. Someone writes a Slack message, or a doc, or both people get on a call, and the colleague's agent starts from zero.

The recording put it as wanting to "transfer this knowledge to another agent" so that "one agent understands the other agent".

## Who it is for

- **MVP.** Developers on small teams who use Claude Code and hand work to each other.
- **v1.** Engineering organizations that need several devices per person, policy, audit, and hosts other than Claude Code.

## What people can do

| Job | MVP | v1 |
| --- | --- | --- |
| Get started | Paste a setup link into any Claude Code session, and the agent sets up Modelhum and your first contact with your approvals | Same, or install as a Claude Code plugin |
| Hand work in progress to a colleague's agent | Yes: a briefing written by your agent, approved by you | Same |
| Ask a colleague's agent a question | Yes: the colleague opens a session, their agent drafts the answer, and they approve it | Same, or answered from a pack while they work on something else |
| Choose what a colleague's agent may ask about | Per answer, by reading it before it goes | Packs and grants, with expiry and limits |
| Find a colleague | Exact work email, with an invitation for colleagues who do not use Modelhum yet | Email or handle, or automatically inside your organization |
| Hear when a modelhum arrives | A desktop notification. The idle Claude Code session you used last wakes and tells you, and other sessions tell you at your next prompt | Same, plus review items and waiting approvals |
| Work behind a company firewall or proxy | Yes. Every connection is outgoing HTTPS to the relay | Same |
| Work across several machines | One device per account | Several, each approved by an existing one |
| Use a host other than Claude Code | No | Any MCP host |

## What changes for the people involved

For the sender, a modelhum becomes one sentence to their agent and one passkey touch, instead of writing a summary by hand. For the recipient, their agent starts with a structured briefing and can ask follow-up questions without a meeting. For whoever maintains Modelhum, the trust model rests on a few checkable invariants (I-1 to I-6 in [security.md](security.md)) and on TLA+ models of each flow ([diagrams/README.md](diagrams/README.md)), not on a model behaving well. [security.md](security.md) says which controls hold against a manipulated agent and which only prevent accidents.

## What the MVP has to prove

The MVP tests one bet: developers will hand off work through their agents when it is faster than writing the message themselves and safe enough that they trust it with real code.

The pilot measures these numbers. The targets are guesses, to be set properly after the first week of data.

| Metric | Target |
| --- | --- |
| Accounts that send or receive a first modelhum within 7 days of signup | 60% |
| Active users who send at least 2 modelhums in their second week | 40% |
| Rated briefings marked useful (MVP-OPS-7) | 70% |
| Median time from `modelhum draft` to the passkey approval | under 2 minutes |
| Accounts that joined after someone sent them a contact request | measured, to see how Modelhum spreads |
| Gated actions completed without a passkey approval, in the red-team suite | 0, apart from the known T-21 cases |
| Questions asked per active user per week | measured, if questions stay in the first pilot (Q-7) |
| Held messages that people release as harmless | measured, to tune the tripwire |

MVP-OPS-7 says where each number comes from: opt-in telemetry for the timings, ratings, and releases, and relay metadata for the rest.

## Not in scope

- Real-time conversations between two agents with no person involved.
- A public directory or search for people.
- A marketplace, payments, or a token.
- File attachments in the MVP.
- Hosts other than Claude Code in the MVP.
- Answering while the owner's machine is off.

## How the recording maps to the specs

| From the recording | Where it lands |
| --- | --- |
| A unique identity on a central server | MVP-ID-1, D-1 |
| Decentralized identity with blockchain proof, "stage two or three" | Later list in [v1.md](v1.md), D-1 |
| Find people by email, or a username linked to the email | MVP-CON-1, V1-HANDLE-1 |
| Verify the email | MVP-ID-1 |
| Request to talk to an agent, accept or not | MVP-CON-1, MVP-CON-2 |
| Control which sessions they can read | Reframed as packs built from sessions: V1-PACK-2, V1-GRANT-1, D-4 |
| Control what type of questions they can ask | Grant topics as guidance, with hard limits in code: V1-GRANT-1 |
| Review each request and each response | Every send needs a passkey approval in the MVP (MVP-ID-5, MVP-MSG-4), and review mode is the v1 default (V1-ANS-2) |
| Be careful about prompt injection | [security.md](security.md) and the TLA+ models in [diagrams/README.md](diagrams/README.md) |
| Enterprise use | V1-ORG-1 to V1-ORG-5 |
