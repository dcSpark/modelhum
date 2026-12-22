import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { FLAVOR } from "../client/src/flavor.ts";
import * as chatgpt from "./chatgpt/store/package.ts";
import * as claude from "./claude-code/package.ts";
import * as grok from "./grok-bot/package.ts";
import { named } from "./names.ts";
import { writeSkills } from "./skills.ts";

const args = process.argv.slice(2);
const plugin = args[0] === "--grok-bot" ? grok : args[0] === "--claude" ? claude : chatgpt;
if (plugin !== chatgpt) args.shift();
const submission = args[0] === "--submission";
const versioned = submission || args[0] === "--release";
if (versioned ? args.length !== 3 : args.length !== 1 || !args[0]?.endsWith(".zip")) {
  throw new Error("Give a ZIP file name, or use --release or --submission with a folder and a version.");
}
if (submission && plugin !== chatgpt) throw new Error("Use the extracted release ZIP in the plugin repository for review.");
if (submission && FLAVOR.name !== "production") throw new Error("Only production has a submission package. Set MODELHUM_FLAVOR=production.");
const version = versioned ? args[2]! : plugin.version;
const archive = plugin.archive + (submission ? "-submission.zip" : ".zip");
const dest = versioned ? resolve(args[1]!, archive) : resolve(args[0]!);
if (existsSync(dest)) throw new Error("The output file already exists.");

const folder = mkdtempSync(join(tmpdir(), "modelhum-web-"));
const files: string[] = [];
function add(path: string, content: string | URL, mode?: number) {
  const file = join(folder, path);
  mkdirSync(dirname(file), { recursive: true });
  if (typeof content === "string") writeFileSync(file, content, { mode });
  else copyFileSync(content, file);
  files.push(path);
}

const source = (file: string) => readFileSync(new URL(file, plugin.root), "utf8");
const icon = (size: string) => new URL(`../app/src-tauri/${FLAVOR.icons}/${size}.png`, import.meta.url);
const common = { name: plugin.name, version, homepage: FLAVOR.installFrom };

export interface Package {
  common: typeof common;
  versioned: boolean;
  submission: boolean;
  add: typeof add;
  source: typeof source;
  icon: typeof icon;
  resources: Record<string, string>;
}

try {
  const guide = plugin.guide;
  const resources = { [guide]: named(source(guide)), "scripts/modelhum.sh": named(source("scripts/modelhum.sh")) };
  plugin.build({ common, versioned, submission, add, source, icon, resources });
  files.push(...writeSkills(folder, { plugin: plugin.name, entry: named(source("entry.md")).trim(), guide, files: resources }));
  execFileSync("zip", ["-q", "-X", dest, ...files], { cwd: folder });
} finally {
  rmSync(folder, { recursive: true, force: true });
}
