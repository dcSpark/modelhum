#!/bin/sh
# Runs the tests of live sessions, or only the files that you name.
# macOS blocks all outbound IP traffic except loopback here. On Linux, the caller gives a network with only loopback.
set -eu
cd "$(dirname "$0")/../.."

[ $# -gt 0 ] || set -- test/local-sessions/run.mjs test/local-sessions/wake.mjs test/local-sessions/codex-open.mjs
set -- node --test --test-reporter=spec "$@"
if [ "$(uname)" = Darwin ]; then
  set -- sandbox-exec -p '
      (version 1)
      (allow default)
      (deny network-outbound)
      (allow network-outbound (remote ip "localhost:*") (remote unix-socket))
      (deny file-read* file-write* (subpath (param "CODEX")) (subpath (param "CLAUDE")) (subpath (param "MODELHUM"))
        (subpath (param "MODELHUM_DEV")) (literal (param "CLAUDE_CONFIG")))
      (deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/security") (literal "/usr/bin/osascript"))
    ' -D CODEX="$HOME/.codex" -D CLAUDE="$HOME/.claude" -D MODELHUM="$HOME/.modelhum" \
      -D MODELHUM_DEV="$HOME/.modelhum-dev" -D CLAUDE_CONFIG="$HOME/.claude.json" "$@"
elif [ "$(wc -l < /proc/net/route)" -gt 1 ]; then
  echo "This computer has a network. Run this test where only loopback is up, as test/stress/run.sh does." >&2
  exit 1
fi

home=$(mktemp -d /tmp/modelhum-local.XXXXXXXX)
trap 'rm -r "$home"' EXIT
path="$(dirname "$(command -v node)"):$(dirname "$(command -v codex)"):$(dirname "$(command -v claude)"):/usr/bin:/bin:/usr/sbin:/sbin"
env -i PATH="$path" HOME="$home" TMPDIR="$home" MODELHUM_HOME="$home/.modelhum" \
  MODELHUM_BIN="${MODELHUM_BIN:-}" MODELHUM_CLAUDE_INBOX="${MODELHUM_CLAUDE_INBOX:-0}" MODELHUM_SENTRY_DSN=off "$@"
