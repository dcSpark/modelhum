import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { renamed } from "./names.ts";
import { writeSkills } from "./skills.ts";
import { FLAVOR as flavor, flavorNamed } from "../client/src/flavor.ts";
import { isReleaseTag } from "../relay/src/downloads.ts";
import grok from "./grok-bot/plugin.json" with { type: "json" };
import chatgpt from "./chatgpt/store/plugin.json" with { type: "json" };
import listing from "./chatgpt/store/submission.json" with { type: "json" };
import claude from "./claude-code/.claude-plugin/plugin.json" with { type: "json" };

const args = process.argv.slice(2);
const target = args[0] === "--grok-bot" ? "grok-bot" : args[0] === "--claude" ? "claude" : "chatgpt";
if (target !== "chatgpt") args.shift();
const packages = {
  "grok-bot": { manifest: grok, folder: "grok-bot", suffix: "-grok-bot" },
  chatgpt: { manifest: chatgpt, folder: "chatgpt/store", suffix: "-web" },
  claude: { manifest: claude, folder: "claude-code", suffix: "-claude" },
} as const;
const { manifest, folder: sourceFolder, suffix } = packages[target];
const root = new URL("./" + sourceFolder + "/", import.meta.url);
// Claude Code loads the marketplace copy first when the two manifest names match.
// https://code.claude.com/docs/en/plugins/loading#name-conflicts
const name = target === "claude" ? renamed(claude.name) : flavor.command + suffix;
const submission = args[0] === "--submission";
const versioned = submission || args[0] === "--release";
if (versioned ? args.length !== 3 : args.length !== 1 || !args[0]?.endsWith(".zip")) {
  throw new Error("Give a ZIP file name, or use --release or --submission with a folder and a version.");
}
if (submission && target !== "chatgpt") throw new Error("Use the extracted release ZIP in the plugin repository for review.");
if (submission && flavor.name !== "production") throw new Error("Only production has a submission package. Set MODELHUM_FLAVOR=production.");
const version = versioned ? args[2]! : manifest.version;
const source = (file: string) => readFileSync(new URL(file, root), "utf8");
const label = (text: string) => text.replaceAll("Modelhum", flavor.app);
const production = flavorNamed("production");
const named = (text: string) => label(renamed(text).replaceAll(production.installFrom, flavor.installFrom));

const archive = flavor.command + suffix + (submission ? "-submission.zip" : ".zip");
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

const icon = (size: string) => new URL(`../app/src-tauri/${flavor.icons}/${size}.png`, import.meta.url);
try {
  const guide = "references/" + target + ".md";
  const resources: Record<string, string> = { [guide]: named(source(guide)) };
  const launcher = named(source("scripts/modelhum.sh"));
  resources["scripts/modelhum.sh"] = launcher;
  const common = { name, version, homepage: flavor.installFrom };
  if (target === "claude") {
    if (versioned && !isReleaseTag("v" + version)) throw new Error("Give the Modelhum release version without v.");
    const site = chatgpt.extensions["com.openai"].interface;
    const plugin = {
      ...claude, ...common, author: chatgpt.author, license: grok.license,
      description: "Exchange encrypted messages with your agents and contacts in Claude Code or Claude web.",
      documentationUrl: claude.repository + "#install",
      supportUrl: site.supportURL,
      termsOfServiceUrl: site.termsOfServiceURL,
      privacyPolicyUrl: site.privacyPolicyURL,
      network: { hosts: [new URL(flavor.relay).hostname] },
    };
    add(".claude-plugin/plugin.json", renamed(JSON.stringify(plugin, null, 2)) + "\n");
    add("hooks/claude.json", renamed(source("hooks/claude.json")));
    add("hooks/local.sh", renamed(source("hooks/claude.sh")), 0o755);
    add("hooks/claude.sh", renamed(source("scripts/plugin-hook.sh")), 0o755);
    add("assets/logo.png", icon("128x128@2x"));
    for (const file of ["LICENSE-MIT", "LICENSE-APACHE"]) add(file, new URL("../" + file, import.meta.url));
    add("README.md", label(source("README.md")).replaceAll(new URL(production.relay).hostname, new URL(flavor.relay).hostname));
    resources["references/shared.md"] = renamed(source("../../skills/modelhum/shared.md"));
    resources["scripts/install.sh"] = source("../../install.sh");
    resources["scripts/modelhum.sh"] = launcher
      .replace("@flavor@", flavor.name)
      .replace("@relay@", flavor.relay)
      .replace("@release@", versioned ? "v" + version : "latest");
  } else if (target === "grok-bot") {
    add("plugin.json", label(JSON.stringify({ ...grok, ...common }, null, 2)) + "\n");
    add("assets/icon.png", icon("icon"));
    add("README.md", named(source("README.md")));
  } else {
    const openai = { ...chatgpt.extensions["com.openai"], ...(submission && listing) };
    const plugin = { ...chatgpt, ...common, extensions: { "com.openai": openai } };
    add("plugin.json", label(JSON.stringify(plugin, null, 2)) + "\n");
    add(openai.interface.logo, icon("128x128@2x"));
    add(openai.interface.composerIcon, icon("64x64"));
    if (submission) {
      resources["scripts/work.sh"] = source("scripts/work.sh");
      add("mcp.json", new URL("mcp.json", root));
    }
  }
  files.push(...writeSkills(folder, { plugin: name, entry: named(source("entry.md")).trim(), guide, files: resources }));
  execFileSync("zip", ["-q", "-X", dest, ...files], { cwd: folder });
} finally {
  rmSync(folder, { recursive: true, force: true });
}
