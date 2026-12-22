import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SKILLS } from "../client/src/flavor.ts";

const repo = join(import.meta.dirname, "..");
export const sources = Object.fromEntries(SKILLS.map(({ name, installed }) => [name, `skills/${name}/${installed}`]));

export function files(folder: string, under = ""): string[] {
  return readdirSync(join(folder, under), { withFileTypes: true })
    .flatMap((entry) => (entry.name === ".DS_Store" ? [] : entry.isDirectory() ? files(folder, `${under}${entry.name}/`) : [`${under}${entry.name}`]))
    .sort();
}

export function pluginHash(folder: string): string {
  const hash = createHash("sha256");
  for (const file of files(folder)) hash.update(`${file}\0`).update(readFileSync(join(folder, file))).update("\0");
  return hash.digest("hex");
}

export function builtPlugin(root: string, flavor = process.env.MODELHUM_FLAVOR) {
  const folder = mkdtempSync(join(root, "built-"));
  const archive = join(folder, "modelhum-plugin.tar.gz");
  execFileSync(process.execPath, [join(repo, "plugins/desktop.ts"), archive], { stdio: "pipe", env: { ...process.env, MODELHUM_FLAVOR: flavor } });
  const unpacked = join(folder, "unpacked");
  mkdirSync(unpacked);
  execFileSync("tar", ["-xzf", archive, "-C", unpacked]);
  return { archive, unpacked };
}
