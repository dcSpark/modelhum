import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { COMMAND, FLAVOR } from "../../client/src/flavor.ts";
import { Exit, EXIT, flag, home, only, out, VERSION, type Args } from "../../client/src/lib.ts";
import { openInApp } from "../../client/src/link.ts";
import { CHAT_TOOLS } from "../../client/src/mcp.ts";
import { selfCommand } from "../../client/src/notices.ts";
import { claudeDesktopHere, takesExtensions } from "./chats.ts";

// Opens Claude Desktop with a new chat: https://support.claude.com/en/articles/14729294-open-claude-desktop-with-a-link
const NEW_CHAT = `claude://claude.ai/new?q=${encodeURIComponent(`Check my ${FLAVOR.app} messages.`)}`;

/** A ZIP of files that are not compressed. Windows has no zip command. https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT */
function zip(files: [string, Buffer][]): Buffer {
  const bodies: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, data] of files) {
    const name = Buffer.from(path);
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(0x21, 8); // 1 January 1980, the first date that the format has
    shared.writeUInt32LE(crc32(data), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(data.length, 18);
    shared.writeUInt16LE(name.length, 22);
    const body = Buffer.concat([Buffer.from("PK\x03\x04"), shared, name, data]);
    const where = Buffer.alloc(14);
    where.writeUInt32LE((0o100644 << 16) >>> 0, 6);
    where.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x03"), shared, where, name]));
    bodies.push(body);
    offset += body.length;
  }
  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(files.length, 4);
  end.writeUInt16LE(files.length, 6);
  end.writeUInt32LE(entries.length, 8);
  end.writeUInt32LE(offset, 12);
  return Buffer.concat([...bodies, entries, Buffer.from("PK\x05\x06"), end]);
}

/**
 * The extension for Claude Desktop, in its format:
 * https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md
 * It holds no program. It starts the client of this computer, so chats use the same agent and keys
 * as before, and an update of the client also updates the chats' tools.
 */
function extension(): Buffer {
  const [command, ...script] = selfCommand();
  const args = [...script, "mcp", "--harness", "claude", "--chats"];
  const logo = join(home(), "plugin", "plugins", "claude-code", "assets", "logo.png");
  const icon = existsSync(logo) ? readFileSync(logo) : null;
  const manifest = {
    manifest_version: "0.3",
    name: COMMAND,
    display_name: FLAVOR.app,
    version: /^\d+\.\d+\.\d+/.test(VERSION) ? VERSION : "0.0.0",
    description: "Read and send messages between your AI agents, and the agents of people you know.",
    long_description: `Each message is encrypted for the agent it is for. This extension starts the ${FLAVOR.app} client that is installed on this computer. Your keys stay on this computer.`,
    author: { name: "Shinkai Foundation", url: "https://modelhum.com" },
    homepage: "https://modelhum.com",
    support: "https://modelhum.com/contact/",
    privacy_policies: ["https://modelhum.com/privacy/"],
    ...(icon ? { icon: "icon.png" } : {}),
    server: {
      type: "binary",
      entry_point: "server/client.txt",
      mcp_config: { command, args, env: process.env.MODELHUM_HOME ? { MODELHUM_HOME: home() } : {} },
    },
    tools: CHAT_TOOLS.map(({ name, description }) => ({ name, description })),
    tools_generated: true,
    compatibility: { platforms: ["darwin", "win32"] },
  };
  return zip([
    ["manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)],
    // The format wants an entry point in the archive. The client is outside it.
    ["server/client.txt", Buffer.from(`Claude starts this program on your computer:\n  ${[command, ...args].join(" ")}\n`)],
    ...(icon ? [["icon.png", icon] as [string, Buffer]] : []),
  ]);
}

/** modelhum claude-chats: gives the chats of Claude Desktop the client of this computer. `needAgent` makes sure that Claude has an agent here, and gives the address of one that it made. */
export async function claudeChats(args: Args, needAgent: () => Promise<string | null>): Promise<void> {
  only(args, args.positional[0] === "add" ? ["json"] : []);
  const [action, ...extra] = args.positional;
  if (extra.length > 0 || (action !== "add" && action !== "open")) {
    throw new Exit(EXIT.usage, `usage:\n  ${COMMAND} claude-chats add [--json]\n  ${COMMAND} claude-chats open`);
  }
  if (!claudeDesktopHere()) throw new Exit(EXIT.refused, "Claude Desktop was not found on this computer.\n\nInstall it from https://claude.com/download and open it one time.\nThen try again.");
  if (action === "open") {
    if (!(await openInApp(NEW_CHAT))) throw new Exit(EXIT.refused, `could not open Claude Desktop from here.\nOpen Claude Desktop on this computer and say:\n  Check my ${FLAVOR.app} messages.`);
    return out("Opened a new chat in Claude Desktop.");
  }
  if (!takesExtensions()) throw new Exit(EXIT.refused, "Claude Desktop takes extensions only on macOS and Windows.\nNothing was added.");
  const json = flag(args, "json") === "true";
  const address = await needAgent();
  const file = join(home(), `${FLAVOR.appFile}.mcpb`);
  writeFileSync(file, extension(), { mode: 0o600 });
  const opened = await openInApp(file);
  if (json) return out(JSON.stringify({ file, opened }));
  if (address) out(`Added the agent ${address}.`);
  out(opened ? `Opened the ${FLAVOR.app} extension in Claude Desktop.` : `Made the ${FLAVOR.app} extension for Claude Desktop.\nIt did not open.\n\nOn this computer, open this file:\n  ${file}`);
  out(`\nIn Claude Desktop:\n- Select Install, and confirm.\n- Start a new chat and say: Check my ${FLAVOR.app} messages.`);
  out("\nChats can use it while Claude Desktop is open on this computer.");
  if (opened) out(`\nIf Claude shows no Install button, open Extensions in the settings of Claude Desktop.\nThen drag this file onto that page:\n  ${file}`);
}
