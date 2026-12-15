#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
dest=$(node -p 'require("node:path").resolve(process.argv[1])' "${1:?Give the new zip file name.}")
if [ "$#" -ne 1 ] || [ -e "$dest" ]; then
  echo "Give one new zip file name." >&2
  exit 1
fi
node --input-type=module <<'JS'
import table from "./flavors.json" with { type: "json" };
import config from "./plugins/modelhum-web/mcp.json" with { type: "json" };
if (config.mcpServers.modelhum.url !== table.production.relay + "/mcp") throw Error("Check the Modelhum relay URL.");
JS
cd plugins/modelhum-web
zip -q -X "$dest" plugin.json mcp.json skills/modelhum-web/SKILL.md
