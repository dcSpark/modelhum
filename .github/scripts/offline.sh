#!/bin/sh
#   sh .github/scripts/offline.sh <command> [argument]...
#
# Runs a command as this user, with this environment, on a Linux runner where only loopback works.
# So a test that starts the AI programs can reach the servers that it starts itself, and nothing else.
# It needs iproute2 and sudo without a password. The sudo of Ubuntu 26.04 cannot keep the environment,
# so a file takes it past sudo.
set -eu
environment=$(mktemp)
export -p > "$environment"
exec sudo -n unshare --net sh -euc '
  ip link set lo up
  user=$1
  shift
  exec runuser -u "$user" -- sh -euc ". \"\$0\"; rm \"\$0\"; exec \"\$@\"" "$@"
' sh "$(id -un)" "$environment" "$@"
