#!/bin/sh
if [ "${CLAUDE_CODE_REMOTE:-}" != true ] || [ ! -d "$HOME/.claude-web/.modelhum" ]; then
  exec sh "${0%/*}/local.sh" "$@"
fi
[ "${1:-}" = hook ] || exit 0
sh "${0%/*}/../skills/check-messages/scripts/modelhum.sh" notice-hook
exit 0
