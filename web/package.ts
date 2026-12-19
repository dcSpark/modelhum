import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { renamed, skill } from "../client/plugin-names.ts";
import { FLAVOR as flavor, flavorNamed, SKILLS } from "../client/src/flavor.ts";
import grok from "./grok-bot/plugin.json" with { type: "json" };
import chatgpt from "./plugin/plugin.json" with { type: "json" };
import listing from "./submission.json" with { type: "json" };

const isGrok = process.argv[2] === "--grok-bot";
const manifest = isGrok ? grok : chatgpt;
const root = new URL(isGrok ? "./grok-bot/" : "./plugin/", import.meta.url);
const name = flavor.command + (isGrok ? "-grok-bot" : "-web");
const args = process.argv.slice(isGrok ? 3 : 2);
const submission = args[0] === "--submission";
const versioned = submission || args[0] === "--release";
if (versioned ? args.length !== 3 : args.length !== 1 || !args[0]?.endsWith(".zip")) {
  throw new Error("Give a ZIP file name, or use --release or --submission with a folder and a version.");
}
if (submission && isGrok) throw new Error("Grok Bot uses the public plugin repository for review.");
if (submission && flavor.name !== "production") throw new Error("Only production has a submission package. Set MODELHUM_FLAVOR=production.");
const dest = versioned ? resolve(args[1]!, name + (submission ? "-submission.zip" : ".zip")) : resolve(args[0]!);
if (existsSync(dest)) throw new Error("The output file already exists.");
const version = versioned ? args[2]! : manifest.version;
const source = (file: string) => readFileSync(new URL(file, root), "utf8");
const label = (text: string) => text.replaceAll("Modelhum", flavor.app);
const named = (text: string) => label(renamed(text).replaceAll(flavorNamed("production").installFrom, flavor.installFrom));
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
  function add(path: string, content: string) {
    const file = join(folder, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    files.push(path);
  }

  if (isGrok) {
    const from = "skills/" + grok.name + "/";
    const to = "skills/" + name + "/";
    add(to + "SKILL.md", named(source(from + "SKILL.md").replace("name: " + grok.name, "name: " + name)));
    add(to + "scripts/modelhum.sh", named(source(from + "scripts/modelhum.sh")));
    add("README.md", named(source("README.md")));
  } else {
    const instructions = named(source("references/chatgpt.md"));
    const launcher = named(source("scripts/modelhum.sh"));
    const work = submission ? source("scripts/work.sh") : undefined;
    const entry = named(source("entry.md")).trim();
    const shared = "../modelhum/shared.md";
    for (const { name: command, file } of SKILLS) {
      if (file === "SKILL.md") continue;
      const text = skill(readFileSync(new URL("../skill/" + file, import.meta.url), "utf8"));
      if (!text.includes(shared)) throw new Error(file + " must link to the shared instructions.");
      const path = "skills/" + command + "/";
      const instructionsForCommand = text
        .replaceAll("/" + flavor.command + ":", "/" + name + ":")
        .replace(shared, "references/chatgpt.md")
        .replace(/^# .+$/m, "$&\n\n" + entry);
      add(path + "SKILL.md", instructionsForCommand);
      add(path + "references/chatgpt.md", instructions);
      add(path + "scripts/modelhum.sh", launcher);
      if (work) add(path + "scripts/work.sh", work);
    }
  }
  if (submission) {
    copyFileSync(new URL("./plugin/mcp.json", import.meta.url), join(folder, "mcp.json"));
    files.push("mcp.json");
  }
  execFileSync("zip", ["-q", "-X", dest, ...files], { cwd: folder });
} finally {
  rmSync(folder, { recursive: true, force: true });
}
