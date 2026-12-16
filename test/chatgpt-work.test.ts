// The web plugin's skill in ChatGPT Work: its script installs the client in the folder that Work
// keeps, and each chat has a home of its own.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { SKILLS } from "../client/src/flavor.ts";
import { clerk, signedIn } from "./fake-clerk.ts";
import { messageId, relayAndMachines, threadId, until } from "./harness.ts";

const REPO = join(import.meta.dirname, "..");
const skip = process.platform === "win32" ? "ChatGPT Work runs Linux" : process.env.MODELHUM_TEST_RELAY ? "needs the test's own relay, with sign-in" : false;
const root = mkdtempSync(join(tmpdir(), "modelhum-chatgpt-work-"));
after(() => rmSync(root, { recursive: true, force: true }));

const { relay, machine } = relayAndMachines({ clerk });
const CODE = /enter this code:\n  ([A-Z]{4}-[A-Z]{4})\n/;

const INSTALLER = `file://${join(REPO, "install.sh")}`;

/** A file of the skill in the production ZIP. */
function packaged(folder: string, file: string): string {
  const archive = join(folder, "web.zip");
  if (!existsSync(archive)) execFileSync("sh", [join(REPO, "client", "build-web-plugin.sh"), archive], { env: { ...process.env, MODELHUM_FLAVOR: "production" } });
  return execFileSync("unzip", ["-p", archive, "skills/modelhum-web/" + file], { encoding: "utf8" });
}

/** The skill's script, with `workspace` in place of /workspace and the installer of this repository. */
function scriptFor(workspace: string, installer = INSTALLER): string {
  const folder = mkdtempSync(join(root, "plugin-"));
  const text = packaged(folder, "scripts/modelhum.sh");
  assert.match(text, /=\/workspace\/\.modelhum /);
  assert.match(text, / https:\/\/modelhum\.com\/install\.sh /);
  const script = join(folder, "modelhum.sh");
  writeFileSync(script, text.replaceAll("/workspace", workspace).replace("https://modelhum.com/install.sh", installer));
  return script;
}

/** A release whose client is this repository's source. */
function release(): string {
  const folder = mkdtempSync(join(root, "release-"));
  const client = `#!/bin/sh\nexec '${process.execPath}' '${join(REPO, "client", "src", "modelhum.ts")}' "$@"\n`;
  writeFileSync(join(folder, `modelhum-${process.platform}-${process.arch}`), client);
  for (const { file } of SKILLS) writeFileSync(join(folder, file), readFileSync(join(REPO, "skill", file)));
  const sums = readdirSync(folder).map((name) => `${createHash("sha256").update(readFileSync(join(folder, name))).digest("hex")}  ${name}\n`);
  writeFileSync(join(folder, "checksums.txt"), sums.join(""));
  return folder;
}

function run(command: string[], env: NodeJS.ProcessEnv, input = ""): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0]!, command.slice(1), { env, stdio: "pipe" });
    const said = { stdout: "", stderr: "" };
    child.stdout.setEncoding("utf8").on("data", (text: string) => (said.stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (said.stderr += text));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, ...said }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

async function approve(email: string, code: string) {
  const ask = async (path: string, body: object) => {
    const response = await fetch(relay.url + path, { method: "POST", headers: { authorization: `Bearer ${signedIn(Date.now, email, { name: "Ana" })}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()) as { address: string; agents: { agent: string; program: string; address: string }[] };
  };
  await ask("/v1/person", {});
  const seen = await ask("/v1/links/look", { code });
  await ask("/v1/links/answer", { code, approve: true, address: seen.address, agents: seen.agents.map((a) => a.agent) });
  return seen.agents;
}

test("the skill's script installs the client in the kept folder, and each chat sends and reads with it", { skip }, async () => {
  const workspace = mkdtempSync(join(root, "workspace-"));
  const script = scriptFor(workspace);
  const from = release();
  const cloud = machine("cloud");
  let chats = 0;
  const chat = () => {
    const home = join(root, `chat-${++chats}`);
    mkdirSync(join(home, ".codex"), { recursive: true });
    const { MODELHUM_HOME: _, MODELHUM_DEVICE: __, ...env } = cloud.env({ HOME: home, MODELHUM_DOWNLOAD_BASE: `file://${from}`, MODELHUM_OPEN_FILE: "", CODEX_THREAD_ID: `chat-${chats}` });
    return { home, run: (args: string[], input?: string) => run(["sh", script, ...args], env, input) };
  };

  const first = chat();
  const unready = await first.run(["status"]);
  assert.match(unready.stderr, /^Installing Modelhum\. This can take two minutes\. Do not stop this command\.\nInstalled Modelhum\.\n/);
  assert.match(unready.stdout, /^Modelhum is not set up on this machine\./);
  assert.equal(readFileSync(join(workspace, ".modelhum", "SKILL.md"), "utf8"), readFileSync(join(REPO, "skill", "SKILL.md"), "utf8"), "the instructions that the skill names");
  assert.equal(statSync(join(workspace, ".modelhum")).mode & 0o777, 0o700);

  const setup = ["setup", "--agent", "chatgpt", "--wait", "0"];
  const asked = await first.run(setup);
  assert.doesNotMatch(asked.stderr, /Installed/, "the script installs once");
  assert.match(asked.stdout, /^To set up ChatGPT Work on this machine, /);
  assert.deepEqual((await approve("ana@acme.test", CODE.exec(asked.stdout)![1]!)).map((a) => [a.address, a.program]), [["ana@acme.test/chatgpt-work/chatgpt", "chatgpt-work"]]);
  assert.match((await first.run(setup)).stdout, /^Ready\. You are ana@acme\.test\/chatgpt-work\/chatgpt /);

  const mac = machine("mac");
  const waiting = mac.start(["setup", "--agent", "claude"], undefined, { CLAUDECODE: "1" });
  await approve("ana@acme.test", await until(() => CODE.exec(waiting.output().stdout)?.[1], "the code"));
  assert.equal((await waiting.done).code, 0);

  const sent = await first.run(["send", "--to", "mac/claude", "--title", "Hi", "--new-agent"], "hello Claude");
  assert.equal(sent.code, 0, sent.stderr);
  assert.deepEqual([existsSync(join(first.home, ".config")), existsSync(join(first.home, "Library")), existsSync(join(first.home, ".modelhum"))], [false, false, false], "no watcher, and nothing else in the chat's own home");
  const thread = threadId(sent.stdout);
  const claude = { CLAUDECODE: "1" };
  await mac.ok(["connect-to-channel", "chatgpt-work/chatgpt", thread], undefined, claude);
  assert.match(await mac.ok(["read", messageId(await mac.ok(["inbox"], undefined, claude))], undefined, claude), /\nhello Claude\n/);
  await mac.ok(["send", "--channel", thread], "hello ChatGPT", claude);

  const second = chat();
  const read = await second.run(["read", messageId((await second.run(["inbox"])).stdout)]);
  assert.match(read.stdout, /\nhello ChatGPT\n/, "another chat has the same agent and its channels");

  const analytics = await second.run(["analytics", "on"]);
  assert.notEqual(analytics.code, 0, "the client does not take ChatGPT for the person");
});

test("on a computer that has Modelhum, the skill's script runs that client and installs nothing, also next to a /workspace folder", { skip }, async () => {
  const home = mkdtempSync(join(root, "computer-"));
  const workspace = mkdtempSync(join(root, "project-"));
  mkdirSync(join(home, ".modelhum", "bin"), { recursive: true });
  writeFileSync(join(home, ".modelhum", "bin", "modelhum"), `#!/bin/sh\nprintf '%s\\n' "$@" "harness=\${MODELHUM_HARNESS-}" "home=\${MODELHUM_HOME-}"\nexit 7\n`, { mode: 0o755 });
  const ran = await run(["sh", scriptFor(workspace), "inbox", "--channel", "a b"], { PATH: process.env.PATH, HOME: home });
  assert.deepEqual(ran, { code: 7, stdout: "inbox\n--channel\na b\nharness=\nhome=\n", stderr: "" });
  assert.deepEqual(readdirSync(workspace), []);
});

test("the command that the skill offers on a computer without Modelhum installs the client that its script and its instructions then use", { skip }, async () => {
  const home = mkdtempSync(join(root, "new-computer-"));
  const { MODELHUM_HOME: _, MODELHUM_DEVICE: __, ...env } = machine("new").env({ HOME: home, MODELHUM_DOWNLOAD_BASE: `file://${release()}`, MODELHUM_OPEN_FILE: "", MODELHUM_NO_APP: "1" });
  const command = /`(curl [^`]+)`/.exec(packaged(mkdtempSync(join(root, "plugin-")), "SKILL.md"))![1]!;
  assert.equal(command, "curl -fsSL https://modelhum.com/install.sh | sh");
  const installed = await run(["sh", "-c", command.replace("https://modelhum.com/install.sh", INSTALLER)], env);
  assert.equal(installed.code, 0, installed.stderr);
  assert.match(installed.stdout, /\nTo set up this machine, run:\n  \S*\/\.modelhum\/bin\/modelhum setup /);
  assert.match(readFileSync(join(home, ".modelhum", "SKILL.md"), "utf8"), /\n## Setup\n/);
  const ran = await run(["sh", scriptFor(join(root, "no-such-folder")), "status"], env);
  assert.match(ran.stdout, /^Modelhum is not set up on this machine\./);
});

test("the skill's script changes nothing on a computer without Modelhum, and says what to turn on when it has no internet", { skip }, async () => {
  const home = mkdtempSync(join(root, "home-"));
  const env = { PATH: process.env.PATH, HOME: home };
  const elsewhere = await run(["sh", scriptFor(join(root, "no-such-folder")), "status"], env);
  assert.equal(elsewhere.code, 3);
  assert.equal(elsewhere.stderr, "modelhum: Modelhum is not installed on this computer.\nNothing changed.\n\nThe person installs it from https://modelhum.com.\n");

  const workspace = mkdtempSync(join(root, "offline-"));
  const offline = await run(["sh", scriptFor(workspace, `file://${join(root, "no-installer.sh")}`), "status"], env);
  assert.equal(offline.code, 2);
  assert.match(offline.stderr, /could not download Modelhum\.\nNothing was installed\.\n\n.*\n.*Allow public internet access\.\n$/);
  assert.deepEqual([readdirSync(workspace), readdirSync(home)], [[], []]);
});
