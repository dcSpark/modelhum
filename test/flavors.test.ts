// The two flavors of Modelhum (client/src/flavor.ts): production keeps every name that it had
// before there were flavors, dev shares none of them, and no text of the client or of the
// app's window names production's command or folder in place of the flavor's.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { FLAVOR_NAMES, flavorNamed, SKILLS, skillFolder, skillReleaseFile } from "../client/src/flavor.ts";

const ROOT = join(import.meta.dirname, "..");

test("the client and plugins include every skill source", () => {
  const sources = readdirSync(join(ROOT, "skills"), { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile() && file.name.endsWith(".md"))
    .map((file) => relative(ROOT, join(file.parentPath, file.name)));
  assert.deepEqual(SKILLS.map(({ name, installed }) => join("skills", name, installed)).sort(), sources.sort());
  const copies = readdirSync(join(ROOT, "plugins"), { recursive: true, withFileTypes: true }).filter((file) => file.name === "skills");
  assert.deepEqual(copies, [], "build plugin skills from the root skills directory");
});

test("production's names are the ones that installed clients, services and plugins already have", () => {
  assert.deepEqual(flavorNamed("production"), {
    name: "production",
    app: "Modelhum",
    appFile: "Modelhum",
    identifier: "io.dcspark.modelhum",
    icons: "icons",
    command: "modelhum",
    home: ".modelhum",
    relay: "https://relay.modelhum.com",
    site: "https://modelhum.com",
    signInReturn: "http://127.0.0.1:47615/callback",
    installFrom: "https://modelhum.com",
    worker: "modelhum-relay",
    latest: "latest",
    skillPrefix: "",
    watchLabel: "io.dcspark.modelhum.watch",
    watchUnit: "modelhum-watch.service",
    watchRunValue: "ModelhumWatch",
    appLabel: "io.dcspark.modelhum.menu",
    appEntry: "io.dcspark.modelhum.desktop",
    appRunValue: "Modelhum",
  });
  const production = flavorNamed("production");
  assert.deepEqual(
    SKILLS.map(({ name, file }) => [skillFolder(production, name), skillReleaseFile(production, file)]),
    [
      ["modelhum", "SKILL.md"],
      ["message-an-agent", "message-an-agent.SKILL.md"],
      ["check-messages", "check-messages.SKILL.md"],
      ["manage-contacts", "manage-contacts.SKILL.md"],
      ["create-channel-here", "create-channel-here.SKILL.md"],
      ["create-full-trust-channel-here", "create-full-trust-channel-here.SKILL.md"],
      ["connect-to-channel", "connect-to-channel.SKILL.md"],
      ["disconnect-from-channel-here", "disconnect-from-channel-here.SKILL.md"],
      ["start-session-on-device", "start-session-on-device.SKILL.md"],
    ],
  );
});

test("dev has a name of its own for everything that production names on a computer", () => {
  const dev = flavorNamed("dev");
  assert.equal(dev.command, "modelhum-dev");
  assert.equal(dev.app, "Modelhum Dev");
  assert.equal(dev.watchLabel, "io.dcspark.modelhum.dev.watch");
  assert.equal(dev.watchUnit, "modelhum-dev-watch.service");
  assert.equal(dev.watchRunValue, "ModelhumDevWatch");
  assert.equal(dev.installFrom, "https://relay-dev.modelhum.com");
  const production = flavorNamed("production");
  for (const key of Object.keys(production) as (keyof typeof production)[]) {
    assert.notEqual(dev[key], production[key], `both flavors have the ${key} ${String(production[key])}`);
  }
  for (const { name, file } of SKILLS) {
    assert.notEqual(skillFolder(dev, name), skillFolder(production, name));
    assert.notEqual(skillReleaseFile(dev, file), skillReleaseFile(production, file));
  }
  assert.throws(() => flavorNamed("nightly"), /production and dev/);
});

test("each flavor other than production runs from the source as a file named after its command, which its hooks and services name", () => {
  for (const name of FLAVOR_NAMES.filter((name) => name !== "production")) {
    const file = join(ROOT, "client", "src", `${flavorNamed(name).command}.ts`);
    assert.ok(existsSync(file), `${relative(ROOT, file)} is missing`);
    assert.match(readFileSync(file, "utf8"), new RegExp(`MODELHUM_FLAVOR = "${name}"`));
  }
});

/** The text of every string, template piece, JSX text and regular expression in the client and the app's window. */
function texts(): { where: string; text: string }[] {
  const found: { where: string; text: string }[] = [];
  for (const folder of ["client/src", "app/src"]) {
    for (const name of readdirSync(join(ROOT, folder)).filter((file) => /\.tsx?$/.test(file))) {
      const file = join(ROOT, folder, name);
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const visit = (node: ts.Node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node) || ts.isRegularExpressionLiteral(node)) {
          found.push({ where: `${folder}/${name}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`, text: node.text });
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
  return found;
}

// The labels that seal.ts signs and hashes under. They name the protocol, not the command, and
// are the same in both flavors.
const SIGNED_LABEL = /^modelhum (?:key code|device key code|contact key code|address|message key|message|file|wake|agent wake|device command|approvals) v\d/;

test("no text of the client or of the app's window names the command modelhum or the folder .modelhum directly: each names the flavor's", () => {
  const all = texts();
  assert.ok(all.length > 1000, `only ${all.length} texts were found`);
  const command = all.filter(({ text }) => /(?<![\w.-])modelhum (?!-)/.test(text) && !SIGNED_LABEL.test(text));
  assert.deepEqual(command.map(({ where, text }) => `${where}: ${JSON.stringify(text)}`), []);
  const folder = all.filter(({ text }) => /(?<![\w])\.modelhum(?![\w-])/.test(text));
  assert.deepEqual(folder.map(({ where, text }) => `${where}: ${JSON.stringify(text)}`), []);
});
