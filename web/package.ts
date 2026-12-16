import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renamed } from "../client/plugin-names.ts";
import { FLAVOR as flavor } from "../client/src/flavor.ts";
import manifest from "./plugin/plugin.json" with { type: "json" };

const name = flavor.command + "-web";
const args = process.argv.slice(2);
const release = args[0] === "--release";
if (release ? args.length !== 3 : args.length !== 1 || !args[0]?.endsWith(".zip")) {
  throw new Error("Give a ZIP file name or use --release with a folder and a version.");
}
const dest = release ? resolve(args[1]!, name + ".zip") : resolve(args[0]!);
if (existsSync(dest)) throw new Error("The output file already exists.");
const version = release ? args[2]! : manifest.version;
const source = (file: string) => readFileSync(new URL("./plugin/skills/" + manifest.name + "/" + file, import.meta.url), "utf8");
const label = (text: string) => text.replaceAll("Modelhum", flavor.app);
const folder = mkdtempSync(join(tmpdir(), "modelhum-web-"));
try {
  writeFileSync(join(folder, "plugin.json"), label(JSON.stringify({ ...manifest, name, version, homepage: flavor.installFrom }, null, 2)) + "\n");
  const { logo, composerIcon } = manifest.extensions["com.openai"].interface;
  mkdirSync(join(folder, "assets"));
  for (const [file, size] of [[logo, "128x128@2x"], [composerIcon, "64x64"]] as const) {
    copyFileSync(new URL(`../app/src-tauri/${flavor.icons}/${size}.png`, import.meta.url), join(folder, file));
  }
  const path = "skills/" + name;
  const script = "scripts/modelhum.sh";
  mkdirSync(join(folder, path, "scripts"), { recursive: true });
  writeFileSync(join(folder, path, "SKILL.md"), label(renamed(source("SKILL.md").replace("name: " + manifest.name, "name: " + name))));
  writeFileSync(join(folder, path, script), label(renamed(source(script))));
  execFileSync("zip", ["-q", "-X", dest, "plugin.json", logo, composerIcon, path + "/SKILL.md", path + "/" + script], { cwd: folder });
} finally {
  rmSync(folder, { recursive: true, force: true });
}
