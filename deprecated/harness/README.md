# Proof harness

Two simulated machines and a relay in Docker. On each machine, `dev` runs the agent and the `handoff` CLI, and `person` runs a bot that approves with a virtual passkey in Chromium. [docs/harness-contract.md](../docs/harness-contract.md) has the details.

Run from the repository root:

- `npm test` runs the unit and integration tests, with no Docker.
- `npm run proof` runs the scripted agent end to end and prints each check. The report, with every command and bot decision, lands in `harness/out/<time>/report.json`.
- `npm run proof:claude -- --runs 3` runs the real `claude -p` as each person over several turns, and prints a pass rate per check. Put `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY` in `harness/.env` first.
- `node harness/selftest/run.ts` checks the harness itself, with a fake CLI.

Set `HANDOFF_KEEP=1` to leave the containers running after a run.
