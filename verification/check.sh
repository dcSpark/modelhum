#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export HOME="$scratch" MODELHUM_HOME="$scratch/modelhum" HANDOFF_HOME="$scratch/handoff"
export MODELHUM_SENTRY_DSN=off MODELHUM_AUTO_UPDATE=off DOTNET_CLI_TELEMETRY_OPTOUT=1
unset MODELHUM_APP_TESTS HANDOFF_APP_TESTS MODELHUM_RELAY MODELHUM_TEST_RELAY MODELHUM_BIN
case "$(dafny --version)" in
  4.11.0|4.11.0+*) ;;
  *) echo 'Install Dafny 4.11.0 to run the protocol proofs.' >&2; exit 1 ;;
esac
python3 claims.py
python3 assemble.py "$scratch/proofs"
dafny build --cores 2 --verification-time-limit 30 -t:py -o "$scratch/model" "$scratch/proofs/"*.dfy
PYTHONPATH="$scratch/model-py" python3 vectors.py | node replay.mjs
python3 mutations.py "$scratch/proofs"
cd ..
node --test test/outbox-identity.test.ts test/room-admission.test.ts test/verified-trust.test.ts test/local-history.test.ts test/link-authority.test.ts test/bound-address.test.ts test/pairing-lifetime.test.ts test/lock-ownership.test.ts test/lock-pairing.test.ts test/lock.test.ts test/notice-config-timeout.test.ts test/join.test.ts test/trust.test.ts test/rooms-core.test.ts test/seal.test.ts
node --test --test-name-pattern='^(A-23: (an AI approves|disabled|narrowed|different|expired|forgotten|reset|unreadable)|setup creates an identity|two people connect|A-13|P-24|P-25|Finding |A-22|a local reset|A-21: two moves)' \
  test/channels.test.ts test/client.test.ts test/rooms-security.test.ts test/put-away.test.ts test/start-session.test.ts
node --test --test-name-pattern='^(contacts:|P-2:|account deletion:)' test/relay.test.ts
