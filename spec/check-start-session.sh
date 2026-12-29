#!/bin/sh
# Checks rule A-23 (which requests start an AI session on this machine) three ways:
# every history of spec/start-session.qnt, the model's histories against the client's
# decideStart, and the rule's tests with two machines. .claude/skills/verify-start-session
# says how to read what this prints.
set -eu
cd "$(dirname "$0")/.."

if [ -z "${QUINT:-}" ]; then
  if command -v quint >/dev/null 2>&1 && [ "$(quint --version)" = "0.33.1" ]; then QUINT=quint
  else QUINT="npx --yes @informalsystems/quint@0.33.1"; fi
fi
export QUINT
export npm_config_cache="${npm_config_cache:-$HOME/.npm}"
model=spec/start-session.qnt
port=$(node -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')

echo "1 of 4: every history of the model, 12 steps deep (needs Java 17 or later)"
$QUINT verify "$model" --invariant=allRules --backend=tlc --server-endpoint="localhost:$port"

echo "2 of 4: the model still finds the line that somebody else saw, the click on false keys, and the device that somebody else holds"
for gap in onlyYouEverStart onlyYouStartWhileTheLineIsSecret onlyYourOwnDeviceShares; do
  found=$($QUINT run "$model" --invariant=$gap 2>&1) || true
  case "$found" in
    *"Invariant violated"*) echo "It does." ;;
    *) printf '%s\n' "$found" | tail -n 20; echo "The model no longer finds it: $gap." >&2; exit 1 ;;
  esac
done

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export HOME="$scratch/home" MODELHUM_HOME="$scratch/modelhum"
mkdir -p "$HOME"

echo "3 of 4: the model's histories against the client"
node --test test/start-session-replay.test.ts

echo "4 of 4: the rule's tests with two machines"
node --test test/start-session.test.ts

echo "Rule A-23 holds in the model, and the client decides as the model does."
