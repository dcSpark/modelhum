#!/bin/sh
client="${MODELHUM_HOME:-$HOME/.modelhum}/bin/modelhum"
[ -x "$client" ] || exit 0
if [ "${1:-}" = turn ]; then
  "$client" notice turn --harness codex 2>/dev/null || :
else
  "$client" notice hook --harness codex || :
fi
exit 0
