import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import chatgpt from "../.agents/plugins/marketplace.json" with { type: "json" };
import claude from "../.claude-plugin/marketplace.json" with { type: "json" };
import { FLAVOR } from "../client/src/flavor.ts";
import { renamed } from "./names.ts";
import { writeSkills } from "./skills.ts";

const icons = join(import.meta.dirname, "..", "app", "src-tauri", FLAVOR.icons);

function pack(archive: string) {
  const stage = mkdtempSync(join(tmpdir(), "modelhum-plugins-"));
  try {
    // Installed clients and both installers look for these paths in the archive.
    const desktop = "./plugins/modelhum";
    const claudeCode = "./plugins/claude-code";
    const catalogs = {
      ".agents/plugins/marketplace.json": { ...chatgpt, plugins: [{ ...chatgpt.plugins[0], source: { source: "local", path: desktop } }] },
      ".claude-plugin/marketplace.json": { ...claude, plugins: [{ ...claude.plugins[0], source: claudeCode }] },
    };
    for (const [file, catalog] of Object.entries(catalogs)) {
      mkdirSync(dirname(join(stage, file)), { recursive: true });
      writeFileSync(join(stage, file), JSON.stringify(catalog, null, 2) + "\n");
    }
    for (const file of [".codex-plugin", ".mcp.json", "hooks"]) cpSync(join(import.meta.dirname, "chatgpt/desktop", file), join(stage, desktop, file), { recursive: true });
    for (const file of [".claude-plugin", "hooks"]) cpSync(join(import.meta.dirname, "claude-code", file), join(stage, claudeCode, file), { recursive: true });
    if (FLAVOR.name !== "production") {
      for (const entry of readdirSync(stage, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const file = join(entry.parentPath, entry.name);
        writeFileSync(file, renamed(readFileSync(file, "utf8")));
      }
    }
    for (const folder of [desktop, claudeCode]) {
      writeSkills(join(stage, folder), "desktop");
      mkdirSync(join(stage, folder, "assets"), { recursive: true });
      copyFileSync(join(icons, "128x128@2x.png"), join(stage, folder, "assets/logo.png"));
    }
    copyFileSync(join(icons, "64x64.png"), join(stage, desktop, "assets/composer-icon.png"));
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
if (args.length === 1 && !args[0]!.startsWith("-")) {
  pack(resolve(args[0]!));
} else if (args.length === 2 && args[0] === "--release") {
  const folder = resolve(args[1]!);
  pack(join(folder, FLAVOR.command + "-plugin.tar.gz"));
  writeSkills(folder, "standalone");
} else {
  console.error("usage: sh build-plugin.sh <archive> | --release <folder>");
  process.exit(1);
}
