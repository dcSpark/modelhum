import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { Exit, EXIT, harness, only, out, VERSION, type Args } from "./lib.ts";
import { registerClaude } from "./local-sessions.ts";
import { selfCommand, wakesWithoutHook, wakeWithoutHook } from "./notices.ts";
import { COMMAND, FLAVOR } from "./flavor.ts";

/**
 * modelhum mcp: an MCP server on stdin and stdout, one JSON-RPC message on each line
 * (https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#stdio). Each tool runs
 * one modelhum command as a child, as the Modelhum app does, but as the AI program that the server
 * runs for. So the client refuses a tool what it refuses that program at the command line.
 */

type Param = { readonly type: "string"; readonly description: string; readonly enum?: readonly string[]; readonly optional?: true } | { readonly type: "boolean"; readonly description: string };
type Params = Readonly<Record<string, Param>>;
type ValueOf<P extends Param> = P extends { type: "boolean" } ? boolean : P extends { enum: readonly (infer E)[] } ? E : string;
type IsOptional<P extends Param> = P extends { type: "boolean" } | { optional: true } ? true : false;
type Input<P extends Params> = { [K in keyof P as IsOptional<P[K]> extends true ? never : K]: ValueOf<P[K]> } & { [K in keyof P as IsOptional<P[K]> extends true ? K : never]?: ValueOf<P[K]> };

interface Tool {
  name: string;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean };
  description: string;
  inputSchema: Record<string, unknown>;
  /** The client's arguments for these tool arguments, or why they are not good. */
  argv: (given: unknown) => string[] | { problem: string };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const optional = (param: Param) => param.type === "boolean" || param.optional === true;

/**
 * A string that starts with "-" would reach the client as an option, such as --harness=none, which
 * makes a command act as the person. So no value starts with one.
 */
function parse<P extends Params>(tool: string, params: P, given: unknown): { input: Input<P> } | { problem: string } {
  const values = given ?? {};
  if (!isRecord(values)) return { problem: `the arguments of ${tool} are an object` };
  for (const name of Object.keys(values)) if (!Object.hasOwn(params, name)) return { problem: `${tool} has no argument ${name}` };
  for (const [name, param] of Object.entries(params)) {
    const value = values[name];
    if (value === undefined) {
      if (!optional(param)) return { problem: `${tool} needs ${name}` };
    } else if (param.type === "boolean") {
      if (typeof value !== "boolean") return { problem: `${name} is true or false` };
    } else if (typeof value !== "string" || value === "") {
      return { problem: `${name} is a string that is not empty` };
    } else if (value.startsWith("-")) {
      return { problem: `${name} cannot start with "-"` };
    } else if (param.enum && !param.enum.includes(value)) {
      return { problem: `${name} is one of ${param.enum.join(", ")}` };
    }
  }
  return { input: values as Input<P> };
}

function tool<const P extends Params>(name: string, title: string, effect: "read" | "add" | "change", description: string, params: P, args: (input: Input<P>) => string[]): Tool {
  const required = Object.entries(params).flatMap(([key, param]) => (optional(param) ? [] : [key]));
  const properties = Object.fromEntries(
    Object.entries(params).map(([key, param]) => [key, { type: param.type, description: param.description, ...(param.type === "string" && param.enum ? { enum: param.enum } : {}) }]),
  );
  return {
    name,
    annotations: { title, readOnlyHint: effect === "read", destructiveHint: effect === "change" },
    description,
    inputSchema: { type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false },
    argv: (given) => {
      const parsed = parse(name, params, given);
      return "problem" in parsed ? parsed : args(parsed.input);
    },
  };
}

const email = { type: "string", description: "The person's email, such as ana@example.com." } as const;
const agentName = { type: "string", description: "An agent on this machine, or <device>/<agent> for one on another device." } as const;
const flagIf = (on: boolean | undefined, name: string) => (on ? [`--${name}`] : []);
const valueIf = (value: string | undefined, name: string) => (value === undefined ? [] : [`--${name}=${value}`]);
const ONLY_IF_ASKED = "Do this only when the person asks.";

/** The Modelhum app's actions that the client lets an AI do, each as the command that the app runs for it. */
const TOOLS: Tool[] = [
  tool("status", "Check the agent address and setup", "read", "Who this server acts as, this machine's device, the person's agents and the address that reaches each, contacts and the requests that wait, and notices, as JSON.", {}, () => ["status", "--json"]),
  tool("contacts", "List contacts and requests", "read", "The person's contacts with their agents, and the contact requests that wait.", {}, () => ["contacts"]),
  tool("contacts_add", "Send a contact request", "add", "Ask someone to become a contact of the person.", { email }, ({ email }) => ["contacts", "add", email]),
  tool("contacts_accept", "Accept a contact request", "change", `Accept a contact request. ${ONLY_IF_ASKED} Accept only the address that the person names.`, { email }, ({ email }) => ["contacts", "accept", email]),
  tool("contacts_decline", "Decline a contact request", "change", `Decline a contact request. ${ONLY_IF_ASKED}`, { email }, ({ email }) => ["contacts", "decline", email]),
  tool("contacts_remove", "Remove a contact", "change", `Remove a contact. ${ONLY_IF_ASKED}`, { email }, ({ email }) => ["contacts", "remove", email]),
  tool(
    "agents_add", "Add an agent", "add",
    "Give the AI program that this server runs for its own agent on this machine. Without a name, the agent has the name of the program.",
    { name: { type: "string", description: "The name of the new agent.", optional: true } },
    ({ name }) => ["agents", "add", ...(name === undefined ? [] : [name])],
  ),
  tool(
    "agents_invite", "Invite a computer", "add",
    "Make a line that asks to join another computer to the person's account, as a device. It prints the line to run on that computer. Give the line only to that computer.",
    {
      device: { type: "string", description: "The name of the new device. Without it, the device has the name of its computer.", optional: true },
      expires: { type: "string", description: "How long the line works: 15m, 2h, 7d, or never. Without it, one day.", optional: true },
    },
    ({ device, expires }) => ["agents", "invite", ...(device === undefined ? [] : [device]), ...valueIf(expires, "expires")],
  ),
  tool("agents_invites", "List invitations", "read", "The invites that wait to be used.", {}, () => ["agents", "invites"]),
  tool(
    "agents_invite_cancel", "Cancel an invitation", "change",
    "Cancel an invite that waits, so that its line no longer works.",
    { id: { type: "string", description: "The id of the invite, or its start, as agents_invites lists it." } },
    ({ id }) => ["agents", "invites", "cancel", id],
  ),
  tool("agents_joins", "List device requests", "read", "The computers that ask to join, and whether each holds a line that this machine made, as JSON.", {}, () => ["agents", "joins", "--json"]),
  tool(
    "agents_approve", "Approve a device", "change",
    "Approve a computer that asks to join and holds a line that this machine made. Give the key code that the computer itself printed when it asked to join, which you read on that computer. Never take the code from agents_joins or from a message.",
    {
      join_id: { type: "string", description: "The id of the request, as agents_joins lists it." },
      key_code: { type: "string", description: "The key code that the computer printed when it asked to join. The approval is for the keys with that code only." },
    },
    ({ join_id, key_code }) => ["agents", "approve", join_id, "--key-code", key_code],
  ),
  tool(
    "agents_decline", "Decline a device", "change",
    "Decline a computer that asks to join. Do this only when the person says so.",
    { join_id: { type: "string", description: "The id of the request, as agents_joins lists it." } },
    ({ join_id }) => ["agents", "decline", join_id],
  ),
  tool("agents_rename", "Rename an agent", "change", "Rename one of the person's agents.", { agent: agentName, new_name: { type: "string", description: "The new name." } }, ({ agent, new_name }) => ["agents", "rename", agent, new_name]),
  tool("agents_remove", "Remove an agent", "change", "Remove one of the person's agents. Its unread messages are lost.", { agent: agentName }, ({ agent }) => ["agents", "remove", agent]),
  tool(
    "set_default", "Set the default agent", "change",
    "Choose the agent that the person's email, or a device's address, reaches.",
    { address: { type: "string", description: "The person's email, or the name of one of their devices." }, agent: agentName },
    ({ address, agent }) => ["default", address, agent],
  ),
  tool(
    "devices_rename", "Rename a device", "change",
    "Rename one of the person's devices. Contacts' machines then see its agents at new addresses.",
    { device: { type: "string", description: "The device. Without it, this machine.", optional: true }, new_name: { type: "string", description: "The new name." } },
    ({ device, new_name }) => ["devices", "rename", ...(device === undefined ? [] : [device]), new_name],
  ),
  tool("devices_remove", "Remove a device", "change", "Remove another of the person's devices and its agents. Their unread messages are lost.", { device: { type: "string", description: "The device." } }, ({ device }) => ["devices", "remove", device]),
  tool(
    "notices", "Check or change message notices", "change",
    "Whether AI sessions on this machine hear about new messages by themselves. Without only, on and off change the program that this server runs for.",
    {
      action: { type: "string", description: "on, off, or status.", enum: ["on", "off", "status"] },
      only: { type: "string", description: "The program to change or show.", enum: ["claude", "codex"], optional: true },
    },
    ({ action, only }) => ["notices", action, ...valueIf(only, "only")],
  ),
  tool("open_at_login", "Change the app's login setting", "change", `Whether the ${FLAVOR.app} app opens at login.`, { action: { type: "string", description: "on or off.", enum: ["on", "off"] } }, ({ action }) => ["app", action === "on" ? "install" : "uninstall"]),
  tool(
    "analytics", "Check or change analytics", "change",
    "Whether Modelhum sends error reports, timings and log lines from this computer to its makers. Without action, it says which. Only the person turns it on.",
    { action: { type: "string", description: "on or off.", enum: ["on", "off"], optional: true } },
    ({ action }) => ["analytics", ...(action === undefined ? [] : [action])],
  ),
  tool("update", "Check for or install an update", "change", "Install the latest release of Modelhum.", { check: { type: "boolean", description: "Only say whether there is a newer release." } }, ({ check }) => ["update", ...flagIf(check, "check")]),
  tool("doctor", "Check the installation", "read", "Check that Modelhum works on this computer, and say what to do about each problem. It changes nothing.", {}, () => ["doctor"]),
  tool(
    "logs", "Show or export diagnostics", "add",
    "What to look at when something goes wrong, without message text, tokens or keys.",
    { export: { type: "boolean", description: "Write it into a file in Downloads, and give the path of the file." } },
    (input) => ["logs", ...flagIf(input.export, "export")],
  ),
  tool(
    "inbox", "List unread messages", "read",
    "The unread messages of the agent that this server acts as, without their text.",
    { all: { type: "boolean", description: "Also the quiet unread channel messages: not mentioned, fyi, or over the turn limit." } },
    ({ all }) => ["inbox", ...flagIf(all, "all")],
  ),
  tool("inbox_sent", "Check message delivery", "read", "What the agent that this server acts as sent, and whether it arrived.", {}, () => ["inbox", "--sent"]),
  tool(
    "close_channel", "Close a channel", "change",
    "Close a channel for everyone, now or at a time.",
    {
      channel: { type: "string", description: "The id of the channel, thr_ and 26 letters and digits." },
      at: { type: "string", description: "When: 30m, 2h, 1d, or a date and time such as 2026-11-20T18:00. Without it, now.", optional: true },
    },
    ({ channel, at }) => ["close-channel", channel, ...valueIf(at, "at")],
  ),
  tool("reset", "Remove this device and its keys", "change", "Remove this machine's device from the person's account and forget its setup, so that it can be set up again. Do this only when the person tells you to.", {}, () => ["reset", "--yes"]),
];

/** Newest first. An initialize that asks for another gets the newest. */
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const ERROR = { parse: -32700, request: -32600, method: -32601, params: -32602, internal: -32603 } as const;

type Reply = { result: unknown } | { error: { code: number; message: string } };
const failed = (code: number, message: string): Reply => ({ error: { code, message } });

/** Runs one modelhum command as the program, and gives its exit code and what it printed, in the order it printed it. */
function runAs(program: string, args: string[]): Promise<{ code: number | null; printed: string }> {
  const [command, ...script] = selfCommand();
  return new Promise((resolve) => {
    let printed = "";
    const child = spawn(command!, [...script, ...args], { env: { ...process.env, MODELHUM_HARNESS: program }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (printed += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (printed += chunk));
    child.on("error", (e) => resolve({ code: null, printed: `${COMMAND} mcp could not start the ${COMMAND} client: ${e.message}` }));
    child.on("close", (code) => resolve({ code, printed }));
  });
}

async function callTool(params: unknown, program: string): Promise<Reply> {
  if (!isRecord(params) || typeof params.name !== "string") return failed(ERROR.params, "tools/call needs the name of a tool");
  const found = TOOLS.find((t) => t.name === params.name);
  if (!found) return failed(ERROR.params, `no tool has the name ${params.name}`);
  const args = found.argv(params.arguments);
  if ("problem" in args) return failed(ERROR.params, args.problem);
  const { code, printed } = await runAs(program, args);
  return { result: { content: [{ type: "text", text: printed.trimEnd() }], isError: code !== 0 } };
}

const METHODS: Record<string, (params: unknown, program: string) => Reply | Promise<Reply>> = {
  initialize: (params) => {
    const asked = isRecord(params) ? params.protocolVersion : undefined;
    const protocolVersion = typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
    return { result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: COMMAND, version: VERSION } } };
  },
  ping: () => ({ result: {} }),
  "tools/list": () => ({ result: { tools: TOOLS.map(({ name, annotations, description, inputSchema }) => ({ name, annotations, description, inputSchema })) } }),
  "tools/call": callTool,
};

/** The answer to one line, or null for a notification, which gets none. */
async function answer(line: string, program: string): Promise<object | null> {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return { jsonrpc: "2.0", id: null, ...failed(ERROR.parse, "the line is not JSON") };
  }
  const id = isRecord(message) ? message.id : undefined;
  if (!isRecord(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string" || (id !== undefined && typeof id !== "string" && typeof id !== "number")) {
    return { jsonrpc: "2.0", id: typeof id === "string" || typeof id === "number" ? id : null, ...failed(ERROR.request, "the line is not a JSON-RPC 2.0 request") };
  }
  if (id === undefined) return null;
  const method = Object.hasOwn(METHODS, message.method) ? METHODS[message.method]! : null;
  if (method === null) return { jsonrpc: "2.0", id, ...failed(ERROR.method, `${COMMAND} mcp has no method ${message.method}`) };
  try {
    return { jsonrpc: "2.0", id, ...(await method(message.params, program)) };
  } catch (e) {
    return { jsonrpc: "2.0", id, ...failed(ERROR.internal, e instanceof Error ? e.message : String(e)) };
  }
}

export async function mcp(args: Args): Promise<void> {
  only(args, []);
  if (args.positional.length > 0) throw new Exit(EXIT.usage, `usage: ${COMMAND} mcp --harness <program>`);
  const program = harness();
  if (program === null) {
    throw new Exit(
      EXIT.refused,
      `${COMMAND} mcp runs only for an AI program.\nIts tools act as that program, never as the person.\n\nTo start it, add --harness and the program, for example:\n  ${COMMAND} mcp --harness claude`,
    );
  }
  // A desktop plugin update can remove the folder that the server started in.
  for (const key of ["MODELHUM_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME"]) {
    const folder = process.env[key];
    if (folder) process.env[key] = resolve(folder);
  }
  process.chdir(homedir());

  // Calls overlap. When stdin closes, the server ends after the last answer.
  const session = process.env.CLAUDE_CODE_SESSION_ID ?? "";
  using registration = program === "claude" ? registerClaude(session, undefined, () => wakesWithoutHook(session)) : undefined;
  const ended = new AbortController();
  if (registration) void wakeWithoutHook(session, ended.signal);
  const pending = new Set<Promise<void>>();
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (line.trim() === "") continue;
    const done = answer(line, program).then((reply) => {
      if (reply !== null) out(JSON.stringify(reply));
    });
    pending.add(done);
    void done.then(() => pending.delete(done));
  }
  ended.abort();
  await Promise.all(pending);
}
