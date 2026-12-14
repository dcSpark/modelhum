#!/bin/sh
# sh client/build-web-plugin.sh output.zip [production|dev|https://test.example]
set -eu
cd "$(dirname "$0")/.."
dest=$(node -p 'require("node:path").resolve(process.argv[1])' "${1:?Give the new zip file name.}")
if [ -e "$dest" ]; then echo "The output file already exists." >&2; exit 1; fi
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
skill="$dir/skills/modelhum-web"
mkdir -p "$skill/scripts"
cp client/web-skill.md "$skill/SKILL.md"
bun build client/web-runner.ts --target=node --outfile="$skill/scripts/run.mjs"
node --input-type=module - "$dir" "${2:-production}" <<'JS'
import { writeFileSync } from "node:fs";
import table from "./flavors.json" with { type: "json" };
const [dir, target] = process.argv.slice(2);
const origin = table[target]?.relay ?? target;
if (new URL(origin).origin !== origin || !origin.startsWith("https://")) throw Error("Use a relay origin with HTTPS.");
const save = (name, content) => writeFileSync(dir + "/" + name + ".json", JSON.stringify({
  $schema: "https://agent-plugins.org/schemas/1.0.0/" + name + ".schema.json", ...content,
}, null, 2) + "\n");
save("plugin", { name: "modelhum-web", version: "0.1.0", description: "Test encrypted Modelhum messages with a personal cloud agent." });
save("mcp", { mcpServers: { modelhum: { type: "streamable-http", url: origin + "/mcp" } } });
JS
(cd "$dir" && zip -q -X -r "$dest" plugin.json mcp.json skills)
