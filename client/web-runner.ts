import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { isObject } from "../relay/src/mcp-wire.ts";
import { isBoxSeed, isPublicKeys, isSignSeed, publicKeysOf } from "./src/seal.ts";
import { isWebAction, newWebState, webAction, WebError, type Exchange, type WebState } from "./src/web.ts";

const input = createInterface({ input: process.stdin, terminal: false });
const lines = input[Symbol.asyncIterator]();
const output = (data: object) => process.stdout.write(JSON.stringify(data) + "\n");
const next = async () => {
  const item = await lines.next();
  if (item.done) throw new WebError("host_disconnected");
  return JSON.parse(item.value);
};

const exchange: Exchange = async (name, args) => {
  output({ call: { name, arguments: args } });
  const result = await next();
  if (result.isError) {
    const reason = result.content?.[0]?.text;
    throw new WebError(typeof reason === "string" && /^[a-z_]{1,48}$/.test(reason) ? reason : "tool_error");
  }
  const data = result._meta?.modelhum;
  if (!isObject(data)) throw new WebError("host_transfer_unavailable");
  return data;
};

async function run() {
  const { workspace, chat, command } = await next();
  if (typeof workspace !== "string" || !workspace || typeof chat !== "string" || !chat || !isWebAction(command)) throw new WebError("host_identity_required");
  const manifest = JSON.parse(readFileSync(new URL("../../../mcp.json", import.meta.url), "utf8"));
  const resource = manifest.mcpServers.modelhum.url;
  const identity = await exchange("identity", {});
  const account = identity.account;
  if (identity.resource !== resource || typeof account !== "string" || !/^acc_[0-9A-HJKMNP-TV-Z]{26}$/.test(account)) throw new WebError("wrong_account");
  const user = createHash("sha256").update(JSON.stringify([resource, workspace, account])).digest("hex");
  const folder = join(homedir(), ".modelhum-web", user);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "state.json");
  const lock = new DatabaseSync(join(folder, "lock.sqlite"));
  try {
    lock.exec("BEGIN IMMEDIATE");
    let state: WebState;
    if (existsSync(file)) {
      state = JSON.parse(readFileSync(file, "utf8"));
      if (state.account !== account || state.resource !== resource || !isPublicKeys(publicKeysOf(state.keys)) ||
          !isSignSeed(state.keys.sign.private) || !isBoxSeed(state.keys.box.private)) throw new WebError("check_state");
    } else {
      if (command.action !== "begin" || command.approved !== true) throw new WebError("setup_required");
      state = newWebState(account, resource);
    }
    const save = () => {
      const temp = file + "." + randomUUID();
      writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: "wx", flush: true });
      renameSync(temp, file);
    };
    return await webAction(state, chat, command, exchange, save);
  } finally {
    lock.close();
  }
}

process.umask(0o077);
try {
  output({ result: await run() });
} catch (error) {
  output({ error: error instanceof WebError ? error.message : "web_client_unavailable" });
  process.exitCode = 1;
} finally {
  input.close();
  process.stdin.unref();
}
