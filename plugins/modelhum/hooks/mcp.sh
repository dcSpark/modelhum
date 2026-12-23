#!/bin/sh
# Codex runs this as the plugin's MCP server (.mcp.json): the modelhum client's tools, as Codex.
client="${MODELHUM_HOME:-$HOME/.modelhum}/bin/modelhum"
[ -f "$client" ] || client="$client.exe"
if [ ! -x "$client" ]; then
  printf '%s\n' "modelhum: the Modelhum MCP server did not start, because the modelhum client is not installed." "" "To install it, run:" "  curl -fsSL https://modelhum.com/install.sh | sh" >&2
  exit 1
fi
exec "$client" mcp --harness codex
