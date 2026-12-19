import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renamed } from "./names.ts";
import { writeSkills } from "./skills.ts";
import { FLAVOR as flavor, flavorNamed } from "../client/src/flavor.ts";
import grok from "./grok-bot/plugin.json" with { type: "json" };
import chatgpt from "./chatgpt/store/plugin.json" with { type: "json" };
import listing from "./chatgpt/store/submission.json" with { type: "json" };

const isGrok = process.argv[2] === "--grok-bot";
const manifest = isGrok ? grok : chatgpt;
const root = new URL(isGrok ? "./grok-bot/" : "./chatgpt/store/", import.meta.url);
const name = flavor.command + (isGrok ? "-grok-bot" : "-web");
const args = process.argv.slice(isGrok ? 3 : 2);
const sync = isGrok && args.length === 1 && args[0] === "--sync";
const submission = args[0] === "--submission";
const versioned = submission || args[0] === "--release";
if (!sync && (versioned ? args.length !== 3 : args.length !== 1 || !args[0]?.endsWith(".zip"))) {
  throw new Error("Give a ZIP file name, or use --release or --submission with a folder and a version.");
}
if (submission && isGrok) throw new Error("Grok Bot uses the public plugin repository for review.");
if (submission && flavor.name !== "production") throw new Error("Only production has a submission package. Set MODELHUM_FLAVOR=production.");
const version = versioned ? args[2]! : manifest.version;
const source = (file: string) => readFileSync(new URL(file, root), "utf8");
const label = (text: string) => text.replaceAll("Modelhum", flavor.app);
const named = (text: string) => label(renamed(text).replaceAll(flavorNamed("production").installFrom, flavor.installFrom));

const guide = isGrok ? "references/grok-bot.md" : "references/chatgpt.md";
const skills = {
  plugin: name,
  entry: named(source("entry.md")).trim(),
  guide,
  files: {
    [guide]: named(source(guide)),
    "scripts/modelhum.sh": named(source("scripts/modelhum.sh")),
    ...(submission && { "scripts/work.sh": source("scripts/work.sh") }),
  },
};

if (sync) {
  if (flavor.name !== "production") throw new Error("Only production can update the marketplace files.");
  writeSkills(fileURLToPath(root), skills);
  process.exit(0);
}

const dest = versioned ? resolve(args[1]!, name + (submission ? "-submission.zip" : ".zip")) : resolve(args[0]!);
if (existsSync(dest)) throw new Error("The output file already exists.");
const folder = mkdtempSync(join(tmpdir(), "modelhum-web-"));
try {
  const openai = { ...chatgpt.extensions["com.openai"], ...(submission && listing) };
  const plugin = { ...manifest, name, version, homepage: flavor.installFrom, ...(!isGrok && { extensions: { "com.openai": openai } }) };
  writeFileSync(join(folder, "plugin.json"), label(JSON.stringify(plugin, null, 2)) + "\n");
  const files = ["plugin.json"];
  mkdirSync(join(folder, "assets"));
  const { logo, composerIcon } = openai.interface;
  const icons = isGrok ? { "assets/icon.png": "icon" } : { [logo]: "128x128@2x", [composerIcon]: "64x64" };
  for (const [file, size] of Object.entries(icons)) {
    copyFileSync(new URL(`../app/src-tauri/${flavor.icons}/${size}.png`, import.meta.url), join(folder, file));
    files.push(file);
  }
  files.push(...writeSkills(folder, skills));
  if (isGrok) {
    writeFileSync(join(folder, "README.md"), named(source("README.md")));
    files.push("README.md");
  }
  if (submission) {
    copyFileSync(new URL("mcp.json", root), join(folder, "mcp.json"));
    files.push("mcp.json");
  }
  execFileSync("zip", ["-q", "-X", dest, ...files], { cwd: folder });
} finally {
  rmSync(folder, { recursive: true, force: true });
}
