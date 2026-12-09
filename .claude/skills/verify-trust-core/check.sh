#!/bin/sh
# usage: sh .claude/skills/verify-trust-core/check.sh [--model]
# SKILL.md in this folder says when to run it and how to read what it prints.
set -eu
cd "$(git rev-parse --show-toplevel)"
here=.claude/skills/verify-trust-core
covered="spec/keys.qnt client/src/trust.ts test/trust-replay.test.ts test/itf.ts"
# The version that CI runs, in .github/workflows/ci.yml.
version=0.33.1
if command -v quint >/dev/null 2>&1 && [ "$(quint --version)" = "$version" ]; then
  QUINT=quint
else
  QUINT="npx --yes @informalsystems/quint@$version"
fi
export QUINT

synced=$(cat "$here/synced-at")
# shellcheck disable=SC2086
if git diff --quiet "$synced" -- $covered; then
  echo "The covered files are as they were at $synced."
else
  echo "The covered files changed after $synced:"
  # shellcheck disable=SC2086
  git diff --name-only "$synced" -- $covered | sed 's/^/  /'
fi
echo

echo "1 of 3. The model must still find the first-use attack."
found=$($QUINT run spec/keys.qnt --invariant=relayNeverReadsOrForges 2>&1) || true
case "$found" in
  *"Invariant violated"*) echo "It does." ;;
  *)
    printf '%s\n' "$found" | tail -n 20
    echo "The model no longer finds the first-use attack that spec/privacy.md describes."
    exit 1 ;;
esac
echo

histories=${MODELHUM_MODEL_HISTORIES:-5000}
echo "2 of 3. The trust code must decide $histories histories of the model as the model does."
home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
HOME="$home" MODELHUM_HOME="$home/.modelhum" MODELHUM_MODEL_HISTORIES="$histories" node --test test/trust-replay.test.ts
echo

# shellcheck disable=SC2086
if [ "${1:-}" = "--model" ] || ! git diff --quiet "$synced" -- spec/keys.qnt; then
  echo "3 of 3. Every history of the model must keep every rule."
  port=$(node -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')
  $QUINT verify spec/keys.qnt --invariant=allRules --backend=tlc --server-endpoint="localhost:$port"
else
  echo "3 of 3. Skipped, because spec/keys.qnt is as it was at $synced."
  echo "To run it also, add --model."
fi
