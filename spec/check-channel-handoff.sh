#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
root=$PWD
out=$(mktemp -d)
echo "Verification files: $out"
export QUINT_HOME="${QUINT_HOME:-$HOME/.quint}"
export HOME="$out/home" MODELHUM_HOME="$out/modelhum" MODELHUM_SENTRY_DSN=off
export JAVA_TOOL_OPTIONS="-Djava.awt.headless=true"
unset MODELHUM_APP_TESTS MODELHUM_BIN MODELHUM_TEST_RELAY MODELHUM_E2E_RELEASE MODELHUM_E2E_TAG MODELHUM_FLAVOR
mkdir -p "$HOME"
export MODELHUM_MODEL_SEED="${MODELHUM_MODEL_SEED:-0x207}"
export MODELHUM_MODEL_HISTORIES="${MODELHUM_MODEL_HISTORIES:-34}"
chart=${STATECHART:-statechart}
command -v "$chart" >/dev/null || { echo 'Set STATECHART to the statechart executable.' >&2; exit 2; }

verify() {
  port=$(node -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')
  quint verify "spec/$1.qnt" --backend=tlc --invariant="$2" --server-endpoint="localhost:$port"
}

node --test test/channels-replay.test.ts test/local-names.test.ts test/gemini.test.ts test/start-group.test.ts test/e2e/claude-codex.test.ts
MODELHUM_MODEL_HISTORIES=800 node --test test/rooms-replay.test.ts
verify channels allRules
verify invitations allRules
verify handoff routingAndNames

broken=0
for flow in channel/Channel group-channel/GroupChannel handoff/Handoff; do
  dir=${flow%/*}
  model=${flow#*/}
  mkdir "$out/input-$dir"
  cp "$root/spec/flows/$dir/$model.tla" "$root/spec/flows/$dir/$model.cfg" "$root/spec/flows/$dir/view.mjs" "$out/input-$dir/"
  (cd "$out/input-$dir" && "$chart" "$model.tla" --config "$model.cfg" --view view.mjs --out "$out/$model") || {
    status=$?
    [ "$status" -eq 1 ] || exit "$status"
    broken=1
  }
done
verify handoff allRules
exit "$broken"
