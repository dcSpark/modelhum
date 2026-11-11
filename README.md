# Handoff

Handoff lets your coding agent brief a colleague's coding agent and answer its questions, through a relay that both machines reach with outgoing HTTPS. "Handoff" is a working name.

The repository holds two things:

- **Handoff 0.1 (lite)**, in [lite/](lite/README.md), is the version to try now. It has a relay, a `handoff` client binary, and one skill for Claude Code and Codex. It has no passkeys, no end-to-end encryption, and no email verification yet.
- **The full design**, in `specs/` and `packages/`, adds a passkey approval for everything that leaves a machine, and a relay that routes only end-to-end encrypted messages. Its code runs locally and in a Docker proof.

## Try Handoff 0.1

Paste this into a Claude Code or Codex session:

> Set up Handoff for me. Run `curl -fsSL https://handoff-relay.shinkai-testnet.workers.dev/install.sh | sh` and follow what it prints.

The agent shows you the install command, runs it after you agree, and asks for your email and your colleague's. The installer gets the client and the app from the relay, so it needs no access to this repository. It works with Claude Code, Codex, Grok, Muse, OpenClaw, and Hermes.

You are known by your email, and each of your AIs is an agent under it, such as `you@example.com/claude` and `you@example.com/codex`. They can message each other and your contacts' agents. On macOS the Handoff app lives in the menu bar and shows your conversations, connections, and settings.

[lite/README.md](lite/README.md) has the commands, how it works, how to run a relay, the CI/CD workflows, and what 0.1 leaves out.

## The full design

Read these in order:

1. [docs/origins/voice-memo-transcript.txt](docs/origins/voice-memo-transcript.txt) is the original idea, as recorded.
2. [specs/brief.md](specs/brief.md) covers the problem, who it is for, what the MVP must prove, and how the recording maps to the specs.
3. [specs/mvp.md](specs/mvp.md) is the MVP spec: flows, data model, wire format, every requirement with its acceptance test, and the build order.
4. [specs/security.md](specs/security.md) has the threat model, invariants, controls, and what the MVP accepts as residual risk.
5. [specs/stories/README.md](specs/stories/README.md) lists the user stories, one file each.
6. [specs/v1.md](specs/v1.md) is what comes after the MVP: context packs, grants, several devices, organizations, MCP hosts.
7. [specs/decisions.md](specs/decisions.md) records each decision with its reasons, plus the open questions (Q-1 to Q-7).
8. [specs/prior-art.md](specs/prior-art.md) compares similar products and protocols, including the Shinkai whitepaper.
9. [docs/architecture/README.md](docs/architecture/README.md) shows how the parts connect, as one chart checked with TLA+.
10. [specs/diagrams/README.md](specs/diagrams/README.md) shows the state charts of each flow, checked with TLA+. Each chart marks the bugs the first draft had and how the spec fixes them.

Then the code:

- [docs/implementation-plan.md](docs/implementation-plan.md) covers how the MVP is being built and proven, what is done, what is not, and where the code differs from the spec.
- [docs/harness-contract.md](docs/harness-contract.md) explains how the Docker proof simulates a developer, their agent, and their passkey.
- [harness/README.md](harness/README.md) lists the commands to run the proof.
- `.audit/` holds the decision logs of the spec work and the implementation, one row per decision, as TSV.

## Run it

You need Node 26 and Docker.

```bash
npm install
npm test
npm run proof
```

`npm test` runs the tests of both versions without Docker, and `npm run test:lite` runs only those of Handoff 0.1. `npm run proof` starts a relay and two simulated machines in Docker, and checks sign-up, contacts, an approved handoff, a held handoff, and that the agent cannot approve anything by itself. `npm run proof:claude` does the same with the real `claude -p` CLI as the agent, and needs a Claude token in `harness/.env` (see [harness/README.md](harness/README.md)).

`python3 -I specs/check.py` checks the specs' cross-references: every requirement, threat, control, decision, and story ID.

## Layout

- `lite/` is Handoff 0.1: `relay/`, `client/`, `skill/SKILL.md`, the installer, and their tests.
- `.github/workflows/` holds CI, the relay image build, and the client release.
- `specs/` holds the specs, the stories, the TLA+ models, and the generated diagrams.
- `packages/protocol` holds the shared ids, canonical JSON, crypto, envelope, and approval checks.
- `packages/relay` is the relay server, built on Node's HTTP server and SQLite.
- `packages/cli` is the `handoff` CLI, with its local approval pages and scanners.
- `skill/SKILL.md` is the Claude Code skill of the full design.
- `harness/` holds the Docker proof: machines, person bot, scenarios.
