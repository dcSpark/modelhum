#!/bin/sh
#   sh .github/scripts/offline.sh <command> [argument]...
#
# Runs a command as this user on a Linux runner where only loopback works. So a test that starts
# the AI programs can reach the servers that it starts itself, and nothing else.
# It needs iproute2 and sudo without a password. sudo sets a PATH of its own, so PATH goes as an argument.
set -eu
exec sudo -n --preserve-env unshare --net sh -euc '
  ip link set lo up
  user=$1 path=$2 home=$3
  shift 3
  exec runuser -u "$user" -- env PATH="$path" HOME="$home" "$@"
' sh "$(id -un)" "$PATH" "$HOME" "$@"
