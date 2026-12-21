#!/bin/sh
# Run on a disposable Linux VM with Node 26, npm, iproute2 and passwordless sudo.
set -eu
cd "$(dirname "$0")/../.."
work=$(mktemp -d /var/tmp/modelhum-stress.XXXXXXXX)
export TMPDIR="$work" HOME="$work/home" MODELHUM_HOME="$work/home/mh" MODELHUM_SENTRY_DSN=off
mkdir -p "$HOME"
npm ci --ignore-scripts --no-audit --no-fund
npm install --global --prefix "$work/agents" --no-audit --no-fund \
  @anthropic-ai/claude-code@2.1.353 @openai/codex@0.179.0

# Bring up only loopback, then drop privileges before either CLI starts.
sudo -n unshare --net sh -ec '
  ip link set lo up
  exec runuser -u "$1" -- env -i TMPDIR="$2" HOME="$2" PATH="$3" MODELHUM_HOME="$2/mh" \
    MODELHUM_SENTRY_DSN=off MODELHUM_ROUNDS="$4" sh -ec "
      claude --version
      codex --version
      node --test --test-reporter=spec test/stress/channel.ts
    "
' sh "$(id -un)" "$HOME" "$work/agents/bin:$PATH" "${MODELHUM_ROUNDS:-100}"
