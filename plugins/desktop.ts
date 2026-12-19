import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import chatgpt from "../.agents/plugins/marketplace.json" with { type: "json" };
import claude from "../.claude-plugin/marketplace.json" with { type: "json" };
import { FLAVOR } from "../client/src/flavor.ts";
import { renamed } from "./names.ts";
import { writeSkills } from "./skills.ts";

const root = join(import.meta.dirname, "..");
const desktop = chatgpt.plugins[0]!.source.path;
const claudeCode = claude.plugins[0]!.source;
const icons = join(root, "app", "src-tauri", FLAVOR.icons);

function generate(chatgptFolder: string, claudeFolder: string) {
  for (const folder of [chatgptFolder, claudeFolder]) {
    writeSkills(folder, "desktop");
    mkdirSync(join(folder, "assets"), { recursive: true });
    copyFileSync(join(icons, "128x128@2x.png"), join(folder, "assets/logo.png"));
  }
  copyFileSync(join(icons, "64x64.png"), join(chatgptFolder, "assets/composer-icon.png"));
}

function pack(archive: string) {
  const stage = mkdtempSync(join(tmpdir(), "modelhum-plugins-"));
  try {
    // Installed clients and both installers look for this path in the archive.
    const installed = "./plugins/modelhum";
    const marketplace = structuredClone(chatgpt);
    marketplace.plugins[0]!.source.path = installed;
    mkdirSync(join(stage, ".agents/plugins"), { recursive: true });
    writeFileSync(join(stage, ".agents/plugins/marketplace.json"), JSON.stringify(marketplace, null, 2) + "\n");
    cpSync(join(root, ".claude-plugin/marketplace.json"), join(stage, ".claude-plugin/marketplace.json"));
    for (const file of [".codex-plugin", ".mcp.json", "hooks"]) cpSync(join(root, desktop, file), join(stage, installed, file), { recursive: true });
    for (const file of [".claude-plugin", "hooks"]) cpSync(join(root, claudeCode, file), join(stage, claudeCode, file), { recursive: true });
    if (FLAVOR.name !== "production") {
      for (const entry of readdirSync(stage, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const file = join(entry.parentPath, entry.name);
        writeFileSync(file, renamed(readFileSync(file, "utf8")));
      }
    }
    generate(join(stage, installed), join(stage, claudeCode));
    mkdirSync(dirname(archive), { recursive: true });
    execFileSync("tar", ["-czf", archive, ".agents", ".claude-plugin", "plugins"], {
      cwd: stage, env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    console.log("Built " + archive);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (!args.length) {
  if (FLAVOR.name !== "production") {
    console.error(`build-plugin.sh: plugins/ keeps the plugin of production, and MODELHUM_FLAVOR is ${FLAVOR.name}.
Nothing changed.

To build the plugin of ${FLAVOR.name}, run:
  MODELHUM_FLAVOR=${FLAVOR.name} sh build-plugin.sh --release <folder>`);
    process.exit(1);
  }
  generate(join(root, desktop), join(root, claudeCode));
} else if (args.length === 1 && !args[0]!.startsWith("-")) {
  pack(resolve(args[0]!));
} else if (args.length === 2 && args[0] === "--release") {
  const folder = resolve(args[1]!);
  pack(join(folder, FLAVOR.command + "-plugin.tar.gz"));
  writeSkills(folder, "standalone");
} else {
  console.error("usage: sh build-plugin.sh [<archive>]");
  process.exit(1);
}
