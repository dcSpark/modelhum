import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { flavorNamed } from "../client/src/flavor.ts";
import manifest from "./plugin/plugin.json" with { type: "json" };
import config from "./plugin/mcp.json" with { type: "json" };
import listing from "./submission.json" with { type: "json" };

const flavor = flavorNamed(process.env.MODELHUM_FLAVOR ?? "production");
const name = flavor.command + "-web";
const args = process.argv.slice(2);
const submission = args[0] === "--submission";
const versioned = submission || args[0] === "--release";
if (versioned ? args.length !== 3 : args.length !== 1 || !args[0]?.endsWith(".zip")) {
  throw new Error("Give a ZIP file name or use --release or --submission with a folder and a version.");
}
const version = versioned ? args[2]! : manifest.version;
if (submission && (flavor.name !== "production" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))) {
  throw new Error("Use the production flavor and a release version such as 1.2.3 for a directory submission.");
}
const dest = versioned ? resolve(args[1]!, name + (submission ? "-submission.zip" : ".zip")) : resolve(args[0]!);
if (existsSync(dest)) throw new Error("The output file already exists.");
const server = config.mcpServers.modelhum;
const skill = readFileSync(new URL("./plugin/skills/modelhum-web/SKILL.md", import.meta.url), "utf8");
const label = (text: string) => text.replaceAll("Modelhum", flavor.app);

function publicListing() {
  const video = process.env.MODELHUM_REVIEW_VIDEO_URL || undefined;
  if (video) {
    const url = new URL(video);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("Use an HTTPS video URL without credentials.");
    }
  } else {
    console.warn("The draft has no demo video.\nAdd the recording URL before you submit the plugin.");
  }
  return {
    author: { name: listing.interface.developerName, url: listing.interface.websiteURL },
    extensions: { "com.openai": { ...listing, review: { ...listing.review, demo_recording_url: video } } },
  };
}

const folder = mkdtempSync(join(tmpdir(), "modelhum-web-"));
try {
  const save = (file: string, value: object) => writeFileSync(join(folder, file), JSON.stringify(value, null, 2) + "\n");
  save("plugin.json", {
    ...manifest, name, version, description: label(manifest.description), homepage: flavor.installFrom,
    ...(submission && publicListing()),
  });
  save("mcp.json", {
    ...config,
    mcpServers: { [flavor.command]: { ...server, url: flavor.relay + "/mcp" } },
  });
  const path = "skills/" + name;
  mkdirSync(join(folder, path), { recursive: true });
  writeFileSync(join(folder, path, "SKILL.md"), label(skill.replace("name: " + manifest.name, "name: " + name)));
  const files = ["plugin.json", "mcp.json", path + "/SKILL.md"];
  if (submission) {
    mkdirSync(join(folder, "assets"));
    for (const icon of ["assets/logo.png", "assets/composer-icon.png"]) {
      copyFileSync(new URL("../plugins/modelhum/" + icon, import.meta.url), join(folder, icon));
      files.push(icon);
    }
  }
  mkdirSync(dirname(dest), { recursive: true });
  execFileSync("zip", ["-q", "-X", dest, ...files], { cwd: folder });
} finally {
  rmSync(folder, { recursive: true, force: true });
}
