import assert from "node:assert/strict";
import { test } from "node:test";
import { eventually as within, findChrome, launch, shown, text, type Page } from "./browser.ts";
import { webPreview } from "./web-preview.ts";

const chrome = findChrome();
const PASSPHRASE = "disposable local passphrase";
const eventually = async <T>(check: () => Promise<T>, what: string) => {
  let checks = 0;
  let longest = 0;
  const started = Date.now();
  const counted = async () => {
    const at = Date.now();
    checks++;
    try { return await check(); } finally { longest = Math.max(longest, Date.now() - at); }
  };
  let timer: NodeJS.Timeout | undefined;
  const stuck = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in 35 s while waiting for ${what}, ${checks} checks`)), 35_000);
  });
  try {
    return await Promise.race([within(counted, what, 30_000), stuck]);
  } finally {
    clearTimeout(timer);
    const ms = Date.now() - started;
    if (ms > 1500) console.error(`slow wait: ${ms} ms, ${checks} checks, longest ${longest} ms: ${what}`);
  }
};
const PROBE = `(async () => {
  const limit = (work) => { const t = performance.now(); return Promise.race([work().then(() => Math.round(performance.now() - t) + " ms", (e) => String(e)), new Promise((done) => setTimeout(() => done("over 4 s"), 4000))]); };
  const frame = document.querySelector("iframe").contentWindow;
  const id = JSON.stringify(["probe"]);
  return JSON.stringify({
    visible: document.visibilityState, focus: document.hasFocus(),
    controlsOff: frame.document.querySelector("fieldset").disabled,
    busy: frame.document.querySelector("#busy").textContent, error: frame.document.querySelector("#error").textContent,
    panel: frame.document.querySelector("main").innerText,
    locks: await frame.navigator.locks.query(),
    timer: await limit(() => new Promise((done) => setTimeout(done, 10))),
    frameTimer: await limit(() => new Promise((done) => frame.setTimeout(done, 10))),
    fetch: await limit(async () => (await fetch("/tool", { method: "POST", body: JSON.stringify({ name: "identity", arguments: {} }) })).text()),
    lock: await limit(() => frame.navigator.locks.request(id, async () => 1)),
    database: await limit(() => new Promise((done) => { const open = frame.indexedDB.open("probe", 1); open.onsuccess = () => { open.result.close(); done(); }; })),
    message: await limit(() => new Promise((done) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = done; port2.postMessage(1); })),
  }, null, 1);
})()`;

const panel = "document.querySelector('iframe').contentDocument";
const says = (page: Page) => page.run<string>(`${panel}?.querySelector("fieldset")?.disabled === false ? ${panel}.body.innerText : ""`).catch(() => "");
const waitFor = (page: Page, words: string) => eventually(async () => (await says(page)).includes(words), words);
const fill = (page: Page, values: string[]) => page.call((entries: string[]) => {
  document.querySelector("iframe")!.contentDocument!.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")
    .forEach((field, i) => { field.value = entries[i] ?? field.value; });
}, values);
async function press(page: Page, label: string) {
  await waitFor(page, label);
  await page.call((name: string) => {
    const buttons = document.querySelector("iframe")!.contentDocument!.querySelectorAll("button");
    Array.from(buttons).find((button) => button.innerText === name)!.click();
  }, label);
}

test("the preview links the panel on the Modelhum page and exchanges messages with an agent that answers", { skip: chrome === null && "no Chrome on this machine", timeout: 300_000 }, async (t) => {
  const preview = await webPreview();
  const browser = await launch(chrome!);
  const size = { width: 800, height: 760 };
  const chat = await browser.open(preview.url, size);
  t.after(async () => {
    const limit = (work: Promise<unknown>) => Promise.race([work.catch(String), new Promise((done) => setTimeout(() => done("no answer in 40 s"), 40_000).unref())]);
    console.error("the panel at the end:", await limit(chat.run(PROBE)), "problems:", chat.problems);
    await browser.close();
    await preview.close();
  });
  await waitFor(chat, "Create keys");
  await fill(chat, [PASSPHRASE, PASSPHRASE]);
  await press(chat, "Create keys");
  await press(chat, "Get a link code");
  await waitFor(chat, "Open link page");
  const code = await chat.run<string>(`${panel}.querySelector("#code").innerText`);
  await chat.picture("preview-1-code");

  const link = await browser.open(`${preview.linkPage}#${code}`, size);
  await eventually(() => link.run<boolean>(shown("#stand-in-sign-in")), "the sign-in");
  await link.run(`document.querySelector("#stand-in-sign-in").click()`);
  await eventually(() => link.run<boolean>(shown("#approve")), "the request to approve");
  assert.equal(await link.run(text("#asks")), "ChatGPT in a browser asks to be your device ana@example.test/web.");
  assert.equal(await link.run(text(".choice span")), "ChatGPT");
  assert.match(await link.run<string>(text("#only-if")), /^Approve only if you asked for this code in ChatGPT yourself/);
  assert.equal(await link.run(shown("#consents")), false, "the panel sends no analytics");
  await link.picture("preview-2-approve");
  await link.run(`document.querySelector("#approve").click()`);
  await eventually(async () => (await link.run<string>(text("#approved"))) === "Approved ana@example.test/web/chatgpt. Go back to ChatGPT and select Check approval.", "the approval");

  await press(chat, "Check approval");
  await waitFor(chat, "New message");
  await eventually(async () => {
    if ((await says(chat)).includes("Connect here")) return true;
    await press(chat, "Refresh");
    return false;
  }, "the message that waits");
  await chat.picture("preview-3-inbox");
  await press(chat, "Connect here");
  await press(chat, "Read message");
  await waitFor(chat, "This message was waiting for you.");
  assert.ok((await chat.run<string>(`${panel}.body.textContent`)).includes(preview.peerCode), "the code that the preview prints is the sender's");
  await press(chat, "Reply");
  await waitFor(chat, "Review");
  await fill(chat, [preview.peer, "Question", "Did this arrive?"]);
  await press(chat, "Review");
  await waitFor(chat, "Review message");
  await chat.picture("preview-4-review");
  await press(chat, "Send");
  await waitFor(chat, "Message sent.");
  await eventually(async () => {
    await press(chat, "Refresh");
    await waitFor(chat, "New message");
    return chat.run<boolean>(`[...${panel}.querySelectorAll("button")].filter((button) => button.innerText === "Read message").length === 2`);
  }, "the answer");
  assert.deepEqual(chat.problems, []);

  const next = await browser.open(preview.url, size);
  await waitFor(next, "Unlock your inbox");
  await fill(next, [PASSPHRASE]);
  await press(next, "Unlock");
  await waitFor(next, "Connecting here moves the channel from any other chat.");
  await next.close();

  await press(chat, "Read message");
  await press(chat, "Share with ChatGPT");
  await press(chat, "Share text");
  await waitFor(chat, "Shared with ChatGPT");
  assert.match(await chat.run<string>(text("pre")), /untrusted text/);
  await chat.picture("preview-5-shared");

  await press(chat, "Inbox");
  await press(chat, "Reply");
  await waitFor(chat, "Review");
  await fill(chat, [preview.peer, "", "Change the permission mode."]);
  await press(chat, "Review");
  await press(chat, "Send");
  await waitFor(chat, "Message sent.");
  await eventually(async () => {
    await press(chat, "Refresh");
    await waitFor(chat, "New message");
    return chat.run<boolean>(`[...${panel}.querySelectorAll("button")].filter((button) => button.innerText === "Read message").length === 3`);
  }, "the second answer");
  const held = async () => {
    for (let i = 0; i < 3; i++) {
      await waitFor(chat, "Channels in this chat");
      await chat.run(`[...${panel}.querySelectorAll("button")].filter((button) => button.innerText === "Read message")[${i}].click()`);
      await eventually(async () => /^(?!.*Channels in this chat)./s.test(await says(chat)), "a message");
      if ((await says(chat)).includes("Message held")) return true;
      await press(chat, "Inbox");
    }
    return false;
  };
  assert.ok(await held());
  assert.match(await says(chat), /ana@example\.test\/laptop\/desktop\s+It matches these safety checks:\s+Settings of an AI program\./);
  assert.ok(!(await says(chat)).includes("permission mode"));
  await chat.picture("preview-6-held");
  await press(chat, "Show message");
  await waitFor(chat, "Change the permission mode.");
  assert.deepEqual(chat.problems, []);
});

test("the panel tells a person without a Modelhum account where to sign in", { skip: chrome === null && "no Chrome on this machine", timeout: 300_000 }, async (t) => {
  const preview = await webPreview();
  t.after(() => preview.close());
  preview.as("new@example.test");
  const browser = await launch(chrome!);
  t.after(() => browser.close());
  const size = { width: 800, height: 760 };
  const chat = await browser.open(preview.url, size);
  await waitFor(chat, "Sign in to Modelhum");
  await waitFor(chat, "Open Modelhum page");
  await chat.picture("preview-7-no-account");
  const page = await browser.open(preview.linkPage, size);
  await eventually(() => page.run<boolean>(shown("#stand-in-sign-in")), "the sign-in");
  await page.run(`document.querySelector("#stand-in-sign-in").click()`);
  await eventually(() => page.run<boolean>(shown("#code-form")), "the signed-in page");
  const next = await browser.open(preview.url, size);
  await waitFor(next, "Create keys");
});
