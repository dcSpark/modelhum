import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renamed } from "../client/plugin-names.ts";
import { FLAVOR as flavor, flavorNamed } from "../client/src/flavor.ts";
import grok from "./grok-bot/plugin.json" with { type: "json" };
import chatgpt from "./plugin/plugin.json" with { type: "json" };
import listing from "./submission.json" with { type: "json" };

const isGrok = process.argv[2] === "--grok-bot";
const manifest = isGrok ? grok : chatgpt;
const archive = flavor.command + (isGrok ? "-grok-bot" : "-web");
const args = process.argv.slice(isGrok ? 3 : 2);
const submission = args[0] === "--submission";
const privateWork = !isGrok && !submission;
const root = new URL(isGrok ? "./grok-bot/" : privateWork ? "./private/" : "./plugin/", import.meta.url);
const name = privateWork ? archive + "-private" : archive;
const versioned = submission || args[0] === "--release";
if (versioned ? args.length !== 3 : args.length !== 1 || !args[0]?.endsWith(".zip")) {
  throw new Error("Give a ZIP file name, or use --release or --submission with a folder and a version.");
}
if (submission && isGrok) throw new Error("Grok Bot uses the public plugin repository for review.");
if (submission && flavor.name !== "production") throw new Error("Only production has a submission package. Set MODELHUM_FLAVOR=production.");
const dest = versioned ? resolve(args[1]!, archive + (submission ? "-submission.zip" : ".zip")) : resolve(args[0]!);
if (existsSync(dest)) throw new Error("The output file already exists.");
const version = versioned ? args[2]! : manifest.version;
const source = (file: string) => readFileSync(new URL(file, root), "utf8");
const label = (text: string) => text.replaceAll("Modelhum", flavor.app);
const named = (text: string) => label(renamed(text).replaceAll(flavorNamed("production").installFrom, flavor.installFrom));
const folder = mkdtempSync(join(tmpdir(), "modelhum-web-"));
try {
  const details = chatgpt.extensions["com.openai"].interface;
  const openai = {
    interface: privateWork ? {
      ...details,
      displayName: "Modelhum Private",
      shortDescription: "Check messages on request",
      longDescription: "Use the Modelhum cloud client in ChatGPT Work to send, read and answer encrypted messages. Check the inbox on request or wait in the current chat. This private plugin has no automatic notices or messaging panel.",
    } : details,
    ...(submission && listing),
  };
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
  const path = "skills/" + name;
  mkdirSync(join(folder, path, "scripts"), { recursive: true });
  const sourceName = privateWork ? "modelhum-web-private" : manifest.name;
  const skill = "skills/" + sourceName + "/";
  for (const file of ["SKILL.md", "scripts/modelhum.sh"]) {
    writeFileSync(join(folder, path, file), named(source(skill + file).replace("name: " + sourceName, "name: " + name)));
    files.push(path + "/" + file);
  }
  if (isGrok) {
    writeFileSync(join(folder, "README.md"), named(source("README.md")));
    files.push("README.md");
  }
  if (submission) {
    copyFileSync(new URL("./plugin/mcp.json", import.meta.url), join(folder, "mcp.json"));
    files.push("mcp.json");
  }
  execFileSync("zip", ["-q", "-X", dest, ...files], { cwd: folder });
} finally {
  rmSync(folder, { recursive: true, force: true });
}
