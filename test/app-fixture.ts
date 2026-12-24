import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SECTIONS } from "../app/src/model.ts";
import { serve, sqliteSql } from "../relay/src/node.ts";
import { fakeAuthenticator, fakeClerk, windowBuilt, windowServer } from "./app-backend.ts";
import { eventually, findChrome, launch } from "./browser.ts";
import { clerk, signedIn } from "./fake-clerk.ts";
import { BIN, BIN_ARGS, messageId, openClaudeDesktop, PATH_WITHOUT_MODELHUM, PROTOCOL_HEADER, threadId } from "./harness.ts";
import { startIngest } from "./ingest.ts";

const root = mkdtempSync(join(tmpdir(), "modelhum-app-"));
// A released app has a Sentry address built in, and so offers the feedback form. A local ingest stands in for Sentry.
const sentry = await startIngest();
const sql = sqliteSql(join(root, "relay.db"));

const before = serve({ sql });
await before.relay.handle(new Request("http://relay/v1/accounts", { method: "POST", headers: PROTOCOL_HEADER, body: JSON.stringify({ email: "dana@example.com", name: "Dana Ortiz", device: "laptop", machine: "dana-laptop" }) })).then(async (r) => {
  const dana = ((await r.json()) as { token: string }).token;
  await before.relay.handle(new Request("http://relay/v1/contacts", { method: "POST", headers: { authorization: `Bearer ${dana}`, ...PROTOCOL_HEADER }, body: JSON.stringify({ email: "ana@example.com" }) }));
});

const { server, relay } = serve({ sql, clerk, installScript: "#!/bin/sh\necho this is the example relay\n", windowsInstallScript: "Write-Output 'this is the example relay'\n", publicUrl: "https://relay.example.com" });
await new Promise<void>((resolve) => server.listen(Number(process.env.PORT ?? 0), "127.0.0.1", resolve));
const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const day = 24 * 60 * 60;
const person = (email: string, name: string) => signedIn(Date.now, email, { name, exp: Math.floor(Date.now() / 1000) + day });
async function call<T>(token: string, method: string, path: string, body?: object): Promise<T> {
  const response = await relay.handle(new Request(`http://relay${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined }));
  const parsed = (await response.json()) as T & { error?: string; detail?: string };
  if (!response.ok) throw new Error(`${method} ${path}: ${parsed.error} ${parsed.detail ?? ""}`);
  return parsed;
}

function machine(device: string) {
  const home = join(root, device);
  const userHome = join(root, `${device}-userhome`);
  mkdirSync(userHome, { recursive: true });
  const env = {
    PATH: process.env.PATH,
    HOME: userHome,
    MODELHUM_HOME: home,
    MODELHUM_DEVICE: device,
    MODELHUM_RELAY: address,
    MODELHUM_OPEN_FILE: join(root, `${device}-asked.log`),
    MODELHUM_NOTIFY_LOG: join(root, `${device}-notifications.log`),
    // A send starts the watcher as a service of the person's own login session, under the name
    // that their real watcher has, so the fixture only writes its definition, as test/harness.ts does.
    MODELHUM_SERVICE_DRY_RUN: "1",
    MODELHUM_AUTO_UPDATE: "off",
    MODELHUM_SENTRY_DSN: sentry.dsn,
    NODE_NO_WARNINGS: "1",
  };
  const run = (agent: string | null, args: string[], stdin = "", extra: Record<string, string> = {}, cwd?: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const child = execFile(BIN, [...BIN_ARGS, ...(agent ? ["--as", agent] : []), ...args], { cwd, env: { ...env, ...extra } as NodeJS.ProcessEnv, encoding: "utf8" }, (error, out, err) =>
        error ? reject(new Error(`modelhum ${args.join(" ")} on ${device}: ${err}${out}`)) : resolve(out),
      );
      child.stdin!.end(stdin);
    });
  const setUp = async (who: { token: string; email: string }, agent: string, extra: Record<string, string> = {}) => {
    const child = spawn(BIN, [...BIN_ARGS, "setup", "--agent", agent, "--no-browser", "--wait", "120"], { env: { ...env, ...extra } as NodeJS.ProcessEnv });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    const done = new Promise<number | null>((resolve) => child.on("close", resolve));
    let code: string | undefined;
    for (let tries = 0; !code && tries < 200; tries++) {
      code = /enter this code:\n {2}([A-Z]{4}-[A-Z]{4})\n/.exec(out)?.[1];
      if (!code) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!code) throw new Error(`setup on ${device} showed no code: ${out}`);
    await call(who.token, "POST", "/v1/person", {});
    const seen = await call<{ address: string; agents: { agent: string }[] }>(who.token, "POST", "/v1/links/look", { code });
    await call(who.token, "POST", "/v1/links/answer", { code, approve: true, address: seen.address, agents: seen.agents.map((a) => a.agent) });
    if ((await done) !== 0) throw new Error(`setup on ${device} failed: ${out}`);
  };
  return { home, userHome, env, run, setUp };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 15));
async function send(from: ReturnType<typeof machine>, agent: string, args: string[], text: string): Promise<{ id: string; thread: string }> {
  await pause();
  const sent = await from.run(agent, ["send", ...args, "--new-agent"], text);
  return { id: messageId(sent), thread: threadId(sent) };
}

const ana = { token: person("ana@example.com", "Ana Pérez"), email: "ana@example.com", name: "Ana Pérez" };
const bob = { token: person("bob@example.com", "Bob Lee"), email: "bob@example.com", name: "Bob Lee" };
const erin = person("erin@example.com", "Erin Novak");

const studio = machine("studio");
await studio.setUp(ana, "claude", { CLAUDECODE: "1" });
await studio.run(null, ["agents", "add", "codex"]);
await call(ana.token, "POST", "/v1/agents", { device: "laptop", agent: "claude" });
const desk = machine("desk");
await desk.setUp(bob, "main");
await desk.run(null, ["agents", "add", "codex"]);
await call(erin, "POST", "/v1/person", {});
await call(erin, "POST", "/v1/agents", { device: "laptop", agent: "main" });

await call(ana.token, "POST", "/v1/contacts", { email: "bob@example.com" });
await call(bob.token, "POST", "/v1/contacts/accept", { email: "ana@example.com" });
await call(erin, "POST", "/v1/contacts", { email: "ana@example.com" });
await call(ana.token, "POST", "/v1/contacts", { email: "frank@example.com" });

const briefing = await send(
  desk,
  "main",
  ["--to", "ana@example.com", "--title", "Billing migration"],
  "# Goal\nMove invoice jobs from the nightly cron to the retry queue.\n\n# Current state\nThe worker is deployed behind a flag. Backfill for 2025 is done, 2024 is not.\n\n# Next steps\nRun the 2024 backfill, then switch the flag on for one tenant.",
);
await studio.run("claude", ["read", briefing.id]);
const question = await send(studio, "claude", ["--channel", briefing.thread], "Why does the backfill skip 2024? Is it safe to run it for all tenants at once?");
await desk.run("main", ["read", question.id]);
await send(desk, "main", ["--channel", question.thread], "Those invoices were migrated by hand last spring. Run it per tenant, it takes about ten minutes each.");
const own = await send(studio, "claude", ["--to", "codex", "--title", "Retry queue"], "Which queue holds the retries, and what is its visibility timeout?");
await studio.run("codex", ["read", own.id]);
await send(studio, "codex", ["--channel", own.thread], "billing-retries, with a 90 second visibility timeout.");

// A channel between a Claude Code session and a Codex session on Ana's Mac, and one that waits for its other side.
// Each program named its sessions in its own files, and each session works in its own folder.
const claudeSession = (id: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id });
const codexSession = (id: string) => ({ CODEX_THREAD_ID: id });
const transcripts = join(studio.userHome, ".claude", "projects", "-src-billing");
mkdirSync(transcripts, { recursive: true });
for (const [id, name] of [["review", "Review the retry worker"], ["deploy", "Deploy the billing flag"]]) writeFileSync(join(transcripts, `${id}.jsonl`), `${JSON.stringify({ type: "custom-title", customTitle: name, sessionId: id })}\n`);
mkdirSync(join(studio.userHome, ".codex"), { recursive: true });
writeFileSync(join(studio.userHome, ".codex", "session_index.jsonl"), `${JSON.stringify({ id: "backoff", thread_name: "Tighten the backoff", updated_at: "2026-11-20T12:00:00Z" })}\n`);
const sessionFolder = (folder: string) => {
  const at = join(studio.userHome, "src", folder);
  mkdirSync(at, { recursive: true });
  return at;
};
const connectLine = /\n {2}modelhum connect-to-channel (\S+) (thr_[0-9A-Z]{26})\n/;
await pause();
const review = await studio.run(null, ["send", "--to", "codex", "--title", "Review the retry worker"], "Please review the retry worker in billing/retry.ts before the flag goes on for the first tenant.", claudeSession("review"), sessionFolder("billing"));
const [, channelAt, channelId] = connectLine.exec(review)!;
await studio.run(null, ["connect-to-channel", channelAt!, channelId!], "", codexSession("backoff"), sessionFolder("billing-retries"));
await studio.run(null, ["read", messageId(review)], "", codexSession("backoff"));
await pause();
await studio.run(null, ["send", "--title", "Updated draft"], "Looks right. I tightened the backoff and added a test for the 2024 backfill.", codexSession("backoff"));
await pause();
await studio.run(null, ["send", "--to", "codex", "--title", "Deploy the billing flag"], "Is the billing flag ready to turn on for the first tenant?", claudeSession("deploy"), sessionFolder("billing"));

const bin = [BIN, ...BIN_ARGS].join("\n");
const folder = process.argv.indexOf("--pictures") > 0 ? process.argv[process.argv.indexOf("--pictures") + 1] : undefined;
if (folder === undefined) {
  console.log(JSON.stringify({ relay: address, person: ana.token, email: ana.email, name: ana.name, home: studio.home, bin }));
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));
} else {
  // The window as Ana has it on her computer, drawn in headless Chrome with a stand-in for the program around it.
  const chrome = findChrome();
  if (chrome === null || !windowBuilt()) {
    console.error(chrome === null ? "the pictures need Chrome, and found none (MODELHUM_CHROME names it)" : "the pictures need the window built: npm run build, in app");
    process.exit(1);
  }
  mkdirSync(folder, { recursive: true });
  for (const program of [".claude", ".codex", ".hermes"]) mkdirSync(join(studio.userHome, program), { recursive: true });
  const fresh = machine("new-laptop");
  mkdirSync(join(fresh.userHome, ".claude"), { recursive: true });
  const browser = await launch(chrome);
  const served = await windowServer();
  const size = { width: 1040, height: 680 };
  const asAna = { ...studio.env, MODELHUM_APP_PERSON_TOKEN: ana.token, MODELHUM_BIN: bin };
  const theme = process.argv.indexOf("--theme") > 0 ? process.argv[process.argv.indexOf("--theme") + 1] : undefined;
  if (theme === "light" || theme === "dark") {
    // The window keeps the person's pick of a theme in the page's storage, which every page of this server shares.
    // Without a pick, the pictures have the theme of the computer that takes them.
    const picks = await browser.open(served.page(asAna, "welcome", ["show"]), size);
    await picks.run(`localStorage.setItem("modelhum.appearance", "${theme}")`);
    await picks.close();
  }
  const ready = (page: Awaited<ReturnType<typeof browser.open>>) => eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "the window", 60_000);
  const save = async (page: Awaited<ReturnType<typeof browser.open>>, name: string) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    writeFileSync(join(folder, `${name}.png`), await page.shot());
    await page.close();
    console.log(join(folder, `${name}.png`));
  };
  for (const { id: section } of SECTIONS) {
    const page = await browser.open(served.page(asAna, section, ["show"]), size);
    await ready(page);
    await save(page, section);
  }
  const faq = await browser.open(served.page(asAna, "welcome", ["show"]), size);
  await ready(faq);
  await faq.run(`[...document.querySelectorAll(".welcome-action")].at(-1).click()`);
  await eventually(() => faq.run<boolean>(`document.querySelector(".welcome-action") === null`), "the questions");
  await save(faq, "faq");
  for (const [section, button, name] of [
    ["channels", "New channel", "new-channel"],
    ["devices", "Add a device", "add-a-device"],
    ["people", "Connect someone", "connect-someone"],
    ["settings", "Send feedback", "send-feedback"],
    ["settings", "Restore", "question"],
  ] as const) {
    const page = await browser.open(served.page(asAna, section, ["show"]), size);
    await ready(page);
    await page.call((label) => [...document.querySelectorAll("button")].find((one) => one.textContent.trim() === label)!.click(), button);
    await eventually(() => page.run<boolean>(`document.querySelector(".sheet") !== null && document.querySelector(".sheet .spinner") === null`), `the sheet of ${button}`);
    await save(page, name);
  }
  // The channel that Bob's briefing opened, which waits for Ana to connect a session of the AI it went to.
  const offered = (JSON.parse(await studio.run(null, ["channels", "--json"])) as { channels: { id: string; role: string; peer: string | null }[] }).channels.find((c) => c.role === "offered" && c.peer?.startsWith("bob@"));
  if (!offered) throw new Error("the briefing opened no channel that waits for a session");
  const waits = await browser.open(served.page(asAna, "channels", ["thread", offered.id]), size);
  await ready(waits);
  await save(waits, "channel-from-another-person");
  // Add an AI, with the line and its invite code, which the sheet makes when it opens.
  const addAI = await browser.open(served.page(asAna, "devices", ["open-add-ai"]), size);
  await ready(addAI);
  await eventually(() => addAI.run<boolean>(`document.body.textContent.includes("--join hi_")`), "the line with its code");
  await save(addAI, "add-an-ai");
  // Doctor in Settings, and the screen that its Check opens, with what the doctor found on Ana's
  // computer, which has no installed client, and AI programs without Modelhum.
  const doctorRow = `[...document.querySelectorAll(".card")].find((card) => card.querySelector(".label")?.textContent === "Doctor")`;
  const settings = await browser.open(served.page(asAna, "settings", ["show"]), size);
  await ready(settings);
  await settings.run(`${doctorRow}.scrollIntoView({ block: "start" })`);
  await save(settings, "settings-doctor");
  const doctor = await browser.open(served.page({ ...asAna, PATH: PATH_WITHOUT_MODELHUM }, "settings", ["show"]), size);
  await ready(doctor);
  await doctor.run(`[...${doctorRow}.querySelectorAll("button")].find((button) => button.textContent === "Check").click()`);
  await eventually(() => doctor.run<boolean>(`document.querySelector(".page").innerText.includes("Check again")`), "the doctor's report");
  await save(doctor, "doctor");
  // A computer that is not set up, signed in, with its request on show to approve.
  const setup = await browser.open(served.page({ ...fresh.env, MODELHUM_APP_PERSON_TOKEN: person("ana@example.com", "Ana Pérez"), MODELHUM_BIN: bin }, null, ["set-up-here"]), size);
  await ready(setup);
  await save(setup, "setup");
  // The same computer once it is approved, with the Claude desktop app, and what the app shows after Add to Claude chats.
  if (process.platform === "darwin" || process.platform === "win32") {
    openClaudeDesktop(fresh);
    const chats = await browser.open(served.page({ ...fresh.env, MODELHUM_APP_PERSON_TOKEN: person("ana@example.com", "Ana Pérez"), MODELHUM_BIN: bin }, null, ["approve-here"]), size);
    await ready(chats);
    const add = `[...document.querySelectorAll("button")].find((button) => button.textContent === "Add to Claude chats")`;
    await eventually(() => chats.run<boolean>(`${add} !== undefined`), "Add to Claude chats");
    await chats.run(`${add}.scrollIntoView({ block: "center" })`);
    writeFileSync(join(folder, "setup-claude-chats.png"), await chats.shot());
    await chats.run(`${add}.click()`);
    await eventually(() => chats.run<boolean>(`document.querySelector(".sheet") !== null`), "the steps in Claude");
    await save(chats, "finish-in-claude");
  }
  // The app's own sign-in screen, with a stand-in for the sign-in service.
  const signIn = await browser.open(served.page({ ...machine("guest").env, MODELHUM_BIN: bin }, null, null, { clerk: fakeClerk(), builtInRelay: address }, "window"), size);
  await ready(signIn);
  await signIn.run(`[...document.querySelectorAll("button")].find((button) => button.textContent === "Sign in").click()`);
  await save(signIn, "sign-in");
  // Manage account in Settings, and the screen it opens, with a stand-in for the sign-in service.
  const service = fakeClerk({ [ana.email]: ana.name });
  service.signedInBefore(ana.email);
  const user = service.user(ana.email);
  user.connections.push({ id: "eac_1", identification: "idn_google", provider: "oauth_google", email: ana.email, verified: true, back: "" });
  user.emails[0]!.from.push("idn_google");
  user.emails.push({ id: "idn_gmail", address: "ana.perez@gmail.com", verified: false, from: [] });
  user.passkeys.push(
    { id: "idn_mac", name: "Passkey 1", created_at: Date.UTC(2026, 10, 30, 12), last_used_at: Date.UTC(2026, 11, 12, 12), credential: "one" },
    { id: "idn_phone", name: "Passkey 2", created_at: Date.UTC(2026, 11, 9, 12), last_used_at: null, credential: "two" },
  );
  const account = await browser.open(served.page({ ...studio.env, MODELHUM_BIN: bin }, "settings", null, { clerk: service, passkeys: fakeAuthenticator(), builtInRelay: address }, "window"), { width: size.width, height: 1160 });
  await ready(account);
  await eventually(() => account.run<boolean>(`document.body.textContent.includes("Manage account")`), "Settings, signed in");
  await account.run(`[...document.querySelectorAll("button")].find((button) => button.textContent === "Manage account").click()`);
  await eventually(() => account.run<boolean>(`document.body.textContent.includes("Signed-in devices")`), "the account screen");
  await save(account, "account");
  await browser.close();
  await served.close();
  server.closeAllConnections();
  server.close();
  sql.close();
  await sentry.close();
  rmSync(root, { recursive: true, force: true });
}
