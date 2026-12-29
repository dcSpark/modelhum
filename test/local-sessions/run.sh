#!/bin/sh
set -eu

# The agents use local test providers. macOS also blocks all outbound IP traffic except loopback.
test "$(uname)" = Darwin
home=$(mktemp -d /tmp/modelhum-local.XXXXXXXX)
trap 'rm -r "$home"' EXIT
path="$(dirname "$(command -v node)"):$(dirname "$(command -v codex)"):$(dirname "$(command -v claude)"):/usr/bin:/bin:/usr/sbin:/sbin"
env -i PATH="$path" HOME="$home" TMPDIR="$home" MODELHUM_HOME="$home/.modelhum" \
    MODELHUM_BIN="${MODELHUM_BIN:-}" \
    MODELHUM_SENTRY_DSN=off MODELHUM_CLAUDE_INBOX="${MODELHUM_CLAUDE_INBOX:-0}" \
    sandbox-exec -p '
      (version 1)
      (allow default)
      (deny network-outbound)
      (allow network-outbound (remote ip "localhost:*") (remote unix-socket))
      (deny file-read* file-write* (subpath (param "CODEX")) (subpath (param "CLAUDE")) (subpath (param "MODELHUM"))
        (subpath (param "MODELHUM_DEV")) (literal (param "CLAUDE_CONFIG")))
      (deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/security") (literal "/usr/bin/osascript"))
    ' -D CODEX="$HOME/.codex" -D CLAUDE="$HOME/.claude" -D MODELHUM="$HOME/.modelhum" \
      -D MODELHUM_DEV="$HOME/.modelhum-dev" -D CLAUDE_CONFIG="$HOME/.claude.json" \
    node --test "${1:-test/local-sessions/run.mjs}"
