import { createHash, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { memoryStore } from "../relay/src/downloads.ts";

/** A local release signed by a test publisher. Direct invocation makes a key for CI's native test binary. */
export function testRelease(installer = readFileSync(join(import.meta.dirname, "../install.sh"), "utf8"), tag = "v9.9.9", privateKey = generateKeyPairSync("ed25519").privateKey) {
  const publisher = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
  const files: Record<string, string | Uint8Array> = {
    [`handoff-${process.platform}-${process.arch}`]: `#!/bin/sh\nprintf '%s\\n' '${tag.slice(1)}'\n`,
    "SKILL.md": "Handoff skill for " + tag,
    "create-channel-here.SKILL.md": "Create a channel",
    "connect-to-channel.SKILL.md": "Connect to a channel",
    "install.sh": installer,
  };
  const checksums = Object.entries(files).map(([name, contents]) => `${createHash("sha256").update(contents).digest("hex")}  ${name}\n`).join("");
  files["checksums.txt"] = checksums;
  files["checksums.sig"] = sign(null, Buffer.from(`Handoff release ${tag}\n${checksums}`), privateKey);
  const entries: Record<string, string | Uint8Array> = { latest: tag };
  for (const [file, value] of Object.entries(files)) entries[tag + "/" + file] = value;
  const client = (version: string): [string, string[]] => {
    const defines = `globalThis.HANDOFF_VERSION = ${JSON.stringify(version)}; globalThis.HANDOFF_RELEASE_PUBLIC_KEY = ${JSON.stringify(publisher)}; process.env.HANDOFF_APP ??= process.env.HANDOFF_HOME + "/Handoff.app";`;
    return [process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(defines), join(import.meta.dirname, "../client/src/handoff.ts")]];
  };
  return { entries, publisher, client, store: memoryStore(entries) };
}

if (import.meta.main) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(process.argv[2]!, privateKey.export({ type: "pkcs8", format: "der" }), { mode: 0o600 });
  console.log(publicKey.export({ type: "spki", format: "der" }).toString("base64"));
}
