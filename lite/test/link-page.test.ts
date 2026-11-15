// The relay's page where a person gives a machine its agent (rule A-18), in a real browser:
// headless Chrome, driven over the DevTools protocol, with the client as a separate process.
// Clerk's script is a stand-in (browser.ts). It signs the person in at a click and gives the
// page a token signed the way Clerk signs one. So this checks the page, the relay, and the
// client together, and not Clerk itself.
//
// It needs Chrome and skips itself without it. browser.ts says how to name the program, and how
// to keep a picture of each step.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { eventually, findChrome, launch, shown, standInClerk, text } from "./browser.ts";
import { clerkAt } from "./fake-clerk.ts";
import { relayAndMachines, until } from "./harness.ts";

const chrome = findChrome();
const skip = process.env.HANDOFF_TEST_RELAY ? "needs the test's own relay, with sign-in" : chrome === null ? "no Chrome on this machine" : false;

const clerkScript = await standInClerk();
after(() => clerkScript.close());
const { relay, machine } = relayAndMachines({ clerk: clerkAt(clerkScript.url) });

const CODE_SHOWN = /enter the code ([A-Z]{4}-[A-Z]{4})\n/;

test("A-18: in a browser, the person signs in, enters the code, sees the agent's address, and approves, and the machine is then set up", { skip }, async () => {
  const browser = await launch(chrome!);
  try {
    clerkScript.as("kim@acme.test", "Kim");
    const kim = machine("kim");
    const setup = kim.start(["setup", "--browser"], undefined, { CLAUDECODE: "1" });
    const code = await until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code");

    const page = await browser.open(`${relay.url}/link`);
    await eventually(() => page.run<boolean>(shown("#stand-in-sign-in")), "the sign-in");
    await page.picture("1-sign-in");
    await page.run(`document.querySelector("#stand-in-sign-in").click()`);
    await eventually(() => page.run<boolean>(shown("#code")), "the field for the code");
    await page.run(`document.querySelector("#code").value = ${JSON.stringify(code.toLowerCase())}; document.querySelector("#code-form").requestSubmit()`);
    await eventually(() => page.run<boolean>(shown("#approve")), "what the machine asks");
    assert.equal(await page.run(text("#asks")), "Claude Code on a machine asks to be your agent kim@acme.test/kim/claude.");
    await page.picture("2-confirm");
    await page.run(`document.querySelector("#approve").click()`);
    assert.equal(
      await eventually(() => page.run<string>(text("#message")), "the answer"),
      "Approved. The machine sets up kim@acme.test/kim/claude by itself. You can close this page.",
    );
    await page.picture("3-approved");
    assert.deepEqual(page.problems, [], "the page threw nothing, and the browser refused nothing that it loads");

    const done = await setup.done;
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stdout, /\nReady\. You are kim@acme\.test\/kim\/claude \("Kim"\) on /);
  } finally {
    await browser.close();
  }
});

test("A-18: in a browser, a wrong code says so, and a request that the person declines sets nothing up", { skip }, async () => {
  const browser = await launch(chrome!);
  try {
    clerkScript.as("lou@acme.test", "Lou");
    const lou = machine("lou");
    const setup = lou.start(["setup", "--browser", "--wait", "60"]);
    const code = await until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code");

    const page = await browser.open(`${relay.url}/link`);
    await eventually(() => page.run<boolean>(shown("#stand-in-sign-in")), "the sign-in");
    await page.run(`document.querySelector("#stand-in-sign-in").click()`);
    await eventually(() => page.run<boolean>(shown("#code")), "the field for the code");
    const wrong = code === "BBBB-BBBB" ? "CCCC-CCCC" : "BBBB-BBBB";
    await page.run(`document.querySelector("#code").value = "${wrong}"; document.querySelector("#code-form").requestSubmit()`);
    assert.match(await eventually(() => page.run<string>(text("#message")), "the refusal"), /^No machine waits with this code\./);
    await page.picture("4-wrong-code");

    await page.run(`document.querySelector("#code").value = ${JSON.stringify(code)}; document.querySelector("#code-form").requestSubmit()`);
    await eventually(() => page.run<boolean>(shown("#decline")), "what the machine asks");
    await page.run(`document.querySelector("#decline").click()`);
    assert.equal(await eventually(() => page.run<string>(text("#message")), "the answer"), "Declined. The machine gets no agent.");
    const done = await setup.done;
    assert.equal(done.code, 3);
    assert.match(done.stderr, /the person declined this machine's request in the browser, so nothing was set up\./);
    assert.equal(existsSync(join(lou.home, "config.json")), false);
  } finally {
    await browser.close();
  }
});
