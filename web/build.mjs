import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const local = (path) => fileURLToPath(new URL(path, import.meta.url));

export async function widget() {
  const result = await build({
    entryPoints: [local("./panel.ts")],
    inject: [local("./buffer.ts")],
    write: false, metafile: true, bundle: true, minify: true, platform: "browser", target: "es2022", legalComments: "inline",
    plugins: [{
      name: "browser-crypto",
      setup(builder) {
        builder.onResolve({ filter: /^\.\/primitives\.ts$/ }, () => ({ path: local("./primitives.ts") }));
      },
    }],
  });
  const html = await readFile(local("./index.html"), "utf8");
  const packages = new Set();
  for (const [file, sizes] of Object.entries(Object.values(result.metafile.outputs)[0].inputs)) {
    if (!sizes.bytesInOutput) continue;
    let dir = dirname(resolve(file));
    while (dirname(dir) !== dir) {
      const parent = basename(dirname(dir));
      if (parent === "node_modules" || parent.startsWith("@")) {
        packages.add(dir);
        break;
      }
      dir = dirname(dir);
    }
  }
  const licenses = await Promise.all([...packages].map(async (dir) => {
    const license = await readFile(resolve(dir, "LICENSE"), "utf8").catch(() => readFile(resolve(dir, "LICENSE.md"), "utf8"));
    return basename(dir) + "\n" + license;
  }));
  const notices = licenses.join("\n").replaceAll("*/", "* /");
  return html.replace("/* panel */", () => "/*!\n" + notices + "\n*/\n" + result.outputFiles[0].text);
}

if (import.meta.main) {
  const path = local("../relay/src/modelhum.html");
  const html = await widget();
  if (await readFile(path, "utf8").catch(() => "") !== html) await writeFile(path, html);
}
