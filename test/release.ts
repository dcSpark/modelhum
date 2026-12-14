import { createHash } from "node:crypto";
import { join } from "node:path";
import { memoryStore } from "../relay/src/downloads.ts";

/** A local release whose client prints the tag's version, and a way to run the source client as a given version. */
export function testRelease(tag = "v9.9.9") {
  const files: Record<string, string> = {
    [`modelhum-${process.platform}-${process.arch}`]: `#!/bin/sh\nprintf '%s\\n' '${tag.slice(1)}'\n`,
    "SKILL.md": "Modelhum skill for " + tag,
    "create-channel-here.SKILL.md": "Create a channel here",
    "create-full-trust-channel-here.SKILL.md": "Create a full-trust channel here",
    "connect-to-channel.SKILL.md": "Connect to a channel",
    "disconnect-from-channel-here.SKILL.md": "Disconnect from a channel here",
    "start-session-on-device.SKILL.md": "Start a session on another device",
  };
  files["checksums.txt"] = Object.entries(files).map(([name, contents]) => `${createHash("sha256").update(contents).digest("hex")}  ${name}\n`).join("");
  const entries: Record<string, string> = { latest: tag };
  for (const [file, value] of Object.entries(files)) entries[tag + "/" + file] = value;
  const client = (version: string): [string, string[]] => {
    const defines = `globalThis.MODELHUM_VERSION = ${JSON.stringify(version)};`;
    return [process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(defines), join(import.meta.dirname, "../client/src/modelhum.ts")]];
  };
  return { entries, client, store: memoryStore(entries) };
}
