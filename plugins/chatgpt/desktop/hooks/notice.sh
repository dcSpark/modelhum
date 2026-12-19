#!/bin/sh
client="${MODELHUM_HOME:-$HOME/.modelhum}/bin/modelhum"
[ -x "$client" ] || exit 0
"$client" notice "${1:-hook}" --harness codex || :
