#!/bin/sh
if [ "${CLAUDE_CODE_REMOTE:-}" != true ] || [ ! -d "$HOME/.claude-web/.modelhum" ]; then
  exec sh "${0%/*}/local.sh" "$@"
fi
case "${1:-}" in
  waiter|interrupt) ;;
  *) exit 0 ;;
esac
sh "${0%/*}/../skills/check-messages/scripts/modelhum.sh" notice-waiter
[ "$?" = 2 ] && exit 2
exit 0
