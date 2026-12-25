import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const TEXTS = ["README.md", "RELEASING.md", "install.sh", "install.ps1", "spec", "skills", "plugins", "app/src", "client/src", "relay/src"];
// OpenAI reviews each change to these files: spec/chatgpt-submission.md
const STORE_PLUGIN = join("plugins", "chatgpt", "store");

const NAMES: { goes: RegExp; use: string }[] = [
  { goes: /Claude(?:'s)?\s+(?:desktop\s+)?app\b/g, use: "Claude Desktop" },
  { goes: /Claude\s+(?:only\s+)?on\s+the\s+web\b/g, use: "Claude web" },
  { goes: /(?:claude\.ai|[Uu]nified(?:\s+Claude)?)\s+chats?\b/g, use: "Claude web chat" },
  { goes: /Claude\s+directory\s+plugin\b/g, use: "Claude plugin ZIP" },
  { goes: /ChatGPT\s+desktop\b(?!\s+app)/g, use: "ChatGPT desktop app" },
];

const filesIn = (path: string): string[] =>
  statSync(join(ROOT, path)).isFile() ? [path] : readdirSync(join(ROOT, path)).flatMap((name) => filesIn(join(path, name)));

function textOf(file: string): string {
  const text = readFileSync(join(ROOT, file), "utf8");
  return file.endsWith(".md") ? text : text.replace(/^[ \t]*(?:\/\/|\/?\*|#).*$/gm, "");
}

test("each Claude and ChatGPT product has one name in what people and AIs read", () => {
  const files = TEXTS.flatMap(filesIn).filter((file) => /\.(?:md|json|tsx?|sh|ps1)$/.test(file) && !file.startsWith(STORE_PLUGIN));
  const found = files.flatMap((file) => {
    const text = textOf(file);
    return NAMES.flatMap(({ goes, use }) =>
      [...text.matchAll(goes)].map((hit) => `${file}:${text.slice(0, hit.index).split("\n").length}: "${hit[0].replace(/\s+/g, " ")}" goes. Use "${use}".`));
  });
  assert.ok(found.length === 0, `a product has a second name:\n${found.join("\n")}`);
});
