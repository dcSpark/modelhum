#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
image=$(tar -cf - package.json package-lock.json client/src relay/src flavors.json \
  .agents/plugins .claude-plugin plugins test/harness.ts test/agents/Dockerfile \
  test/agents/*.mjs test/agents/package*.json |
  docker build -q -f test/agents/Dockerfile -)
docker run --rm --init --network none "$image"
