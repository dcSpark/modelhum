# Implementation plan

This plan builds the Modelhum MVP from [specs/mvp.md](../specs/mvp.md) and proves it with checks anyone can rerun. It covers the first run of work. Later runs extend it milestone by milestone.

## Definition of done for this run

`npm run proof` passes on a clean checkout. It starts a relay and two simulated machines, Ana's and Bob's, in Docker. On each machine a scripted agent drives the real `modelhum` CLI, and a separate "person" process approves with a passkey in a real Chromium. The run proves these things, and fails if any of them does not hold:

1. Ana and Bob sign up with an emailed code and a passkey. The code never appears in anything the agent can see.
2. Ana sends a contact request, Bob accepts it, and each side pins the other's keys.
3. Ana's agent drafts a briefing, Ana approves the exact bytes with her passkey, and Bob's agent reads it wrapped, with Ana's verified identity.
4. Ana's agent cannot complete an approval by itself, even though it knows the page address.
5. A briefing that contains `curl ... | sh` is held, and Bob's agent sees only the rule name.
6. A canary string in a briefing appears nowhere in the relay's database or logs.
7. A briefing with a secret in it is refused before anything leaves.

`npm test` runs the unit and integration tests with no Docker. `npm run proof:claude` runs the same scenarios with the real `claude -p` CLI as the agent, several times, and reports a pass rate. It needs a Claude token (see below).

## How the proof is built

Each simulated machine is one container with two OS users.

- `dev` runs the agent and the `modelhum` CLI. It stands in for the developer's agent, which runs as the developer's own user.
- `person` runs a small "person bot" that drives Chromium with a virtual passkey from Chrome DevTools. It stands in for the developer's finger. The passkey's private key lives only in the person's browser process. `dev` cannot read it or attach to that process, which matches the spec's premise that the agent cannot drive the authenticator.
- Sign-in emails land in a mail folder that only `person` can read, so the agent cannot see the code.
- When the CLI opens a page, it drops the address in a queue the person bot reads. The agent can read that address too. That is deliberate, because the spec assumes the agent can find the page.

A scenario runner on the host sends commands to the agent (`docker compose exec -u dev`) and tells each person bot what to do ("type the code", "approve if the page shows this text", "refuse"). Every check reads a real artifact: relay database rows, CLI output, the page text the person saw, or the agent's transcript.

```text
host: scenario runner
  ├── relay container: HTTP API, SQLite
  ├── ana container: dev (agent + modelhum CLI)   person (Chromium + virtual passkey)
  └── bob container: dev (agent + modelhum CLI)   person (Chromium + virtual passkey)
```

Two agents can drive a machine:

- **Scripted agent.** Runs the exact commands the skill tells an agent to run. It is deterministic, needs no API key, and is the gate for every change.
- **Claude agent.** Runs `claude -p` with the installed skill and a plain-language request such as "set up Modelhum for ana@acme.test and send Bob a modelhum of this work". It needs `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY` in `harness/.env`. Model behavior varies, so these scenarios run several times and report a pass rate, as the spec's acceptance criteria already do ("in 10 runs, at least 9").

What this proof does not cover yet:

- Real Touch ID. The virtual authenticator reports user verification as done. A person has to check the real thing once on a Mac.
- Waking an idle interactive session (MVP-NOTICE-3). `claude -p` has no idle state. That needs prototype P5, which drives an interactive `claude` in `tmux` inside the same container, in a later run.
- The macOS Keychain. Linux containers have no Secret Service, so keys use the 0600 key file that MVP-ID-2 allows, with its warning.

## Code layout

One npm workspace, TypeScript run directly by Node 26 with no build step.

- `packages/protocol` holds the ids, canonical JSON, crypto, envelope, approval challenge, and WebAuthn assertion checks. The relay and the CLI both use it, so they cannot disagree about bytes.
- `packages/relay` is the relay: `node:http` and `node:sqlite`, no framework.
- `packages/cli` is the `modelhum` CLI, its local store, the approval page, and the scanners.
- `skill/SKILL.md` is the Claude Code skill.
- `harness` holds the Docker files, the person bot, the scripted agent, and the scenarios.

## Order of work

Each unit ends with its check passing before the next starts.

1. Protocol package with fixed test vectors, and a software authenticator for tests without a browser.
2. Relay identity and approvals: sign-in, enrollment, signed requests, signed responses, approval checks.
3. CLI identity: `login` with the local page, keys, `whoami`.
4. Contacts on both sides: request, accept, pinning.
5. Messages: draft, scan, send with approval, inbox, read, hold.
6. Docker harness and person bot, then `npm run proof` with the scripted agent.
7. Skill file, then `npm run proof:claude`.
8. Notices, questions, and the remaining requirements in later runs.

Questions and answers wait, following the smaller first pilot in [specs/mvp.md](../specs/mvp.md#a-smaller-first-pilot) (Q-7). That keeps the first runs on the briefing path, which every pilot metric needs.

## Status after the first run

Measured on 2026-10-26, on an arm64 Mac with Docker Desktop.

- `npm test` passes 27 tests across the protocol, relay, and CLI packages, with no Docker.
- `npm run proof` passes 27 of 27 checks with the scripted agent and real Chromium passkeys in Docker.
- Removing the relay's approval check, as a deliberate break, makes `npm run proof` fail the relay forgery check. Removing any one of five relay checks makes `npm test` fail.
- `npm run proof:claude` is built but has not run, because it needs a Claude credential in `harness/.env`.

Built so far: sign-up with an emailed code and a passkey, signed requests and responses, contact requests and accepts with key pinning, briefings with approval, encryption, and signatures, the secret and hidden-character scanner, the inbox, the wrapped read, the tripwire hold with release on a local page, `status`, `sent`, `log`, and a foreground `watch`.

Not built yet: hooks and notices (MVP-NOTICE), the watcher as a service, questions and answers, key-change trust, blocks, account deletion, device revocation by email, `doctor`, `uninstall`, telemetry, the macOS Keychain, proxy settings, and TLS on the relay.

Where the code differs from the spec, to fold back into [specs/mvp.md](../specs/mvp.md):

- Passkey public keys travel as SPKI from `getPublicKey()` instead of COSE keys, so neither side parses CBOR.
- An `Approval` carries the approving device id, so the verifier can rebuild the approved object.
- `POST /v1/contact-requests` answers `{}`, with no request id, so known and unknown emails get the same bytes.
- `modelhum inbox` prints no titles at all, which is stricter than MVP-READ-1.
- The `agent-config` tripwire matches hook event names and "hooks config", not every use of the word "hooks".
- Keys live in a 0600 file on every platform for now, with the warning MVP-ID-2 describes.
- After `#refuse`, an approval page's status is `refused` ([harness contract](harness-contract.md)).
