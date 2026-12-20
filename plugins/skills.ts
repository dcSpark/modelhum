import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FLAVOR, flavorNamed, SKILLS, skillFolder, skillReleaseFile } from "../client/src/flavor.ts";
import { renamed } from "./names.ts";

interface PortableSkills {
  plugin: string;
  entry: string;
  guide: string;
  files: Record<string, string>;
}

const shared = "../modelhum/shared.md";
const intro = FLAVOR.name === "production" ? "" : `${FLAVOR.app}, the test version of ${flavorNamed("production").app}. `;

function readSkill({ name, installed }: (typeof SKILLS)[number], outputName: string = name): string {
  const path = "skills/" + name + "/" + installed;
  const source = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const header = `---\nname: ${name}\ndescription: `;
  if (!source.startsWith(header)) throw new Error(`${path} must start with the name "${name}" and a description.`);
  return `---\nname: ${outputName}\ndescription: ${intro}${renamed(source.slice(header.length))}`;
}

export const sharedInstructions = () => readSkill(SKILLS[0]);

export function writeSkills(folder: string, layout: "desktop" | "standalone" | PortableSkills): string[] {
  const files: string[] = [];
  function add(path: string, content: string) {
    const file = join(folder, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    files.push(path);
  }

  for (const skill of SKILLS) {
    const { name, file, installed } = skill;
    const path = "skills/" + name + "/";
    const text = readSkill(skill, layout === "standalone" ? skillFolder(FLAVOR, name) : name);
    if (layout === "standalone") {
      add(skillReleaseFile(FLAVOR, file), text.replaceAll(shared, `../${FLAVOR.command}/shared.md`));
      continue;
    }
    if (layout === "desktop") {
      add(path + installed, text);
      continue;
    }
    if (installed === "shared.md") continue;
    if (!text.includes(shared)) throw new Error(file + " must link to the shared instructions.");

    // A cloud chat can receive one skill without the rest of the plugin.
    const command = text
      .replaceAll("/" + FLAVOR.command + ":", "/" + layout.plugin + ":")
      .replaceAll(shared, layout.guide)
      .replace(/^# .+$/m, (heading) => heading + "\n\n" + layout.entry);
    add(path + installed, command);
    for (const [file, content] of Object.entries(layout.files)) add(path + file, content);
  }
  return files;
}

if (import.meta.main) {
  const [folder, ...extra] = process.argv.slice(2);
  if (!folder || extra.length) throw new Error("Give a folder for the standalone skills.");
  writeSkills(folder, "standalone");
}
