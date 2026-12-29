import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { eventually, findChrome, launch, shown, signIn, standInClerk, text } from "./browser.ts";
import { clerkAt } from "./fake-clerk.ts";
import { relayAndMachines, sleep, until } from "./harness.ts";

const chrome = findChrome();
const skip = process.env.MODELHUM_TEST_RELAY ? "needs the test's own relay, with sign-in" : chrome === null ? "no Chrome on this machine" : false;

const clerkScript = await standInClerk();
const clerkWithoutSettings = await standInClerk(0, { settings: false });
after(() => Promise.all([clerkScript.close(), clerkWithoutSettings.close()]));
const { relay, machine } = relayAndMachines({ clerk: clerkAt(clerkScript.url), installScript: "#!/bin/sh\n" });
// Nothing answers at this address, as when a network blocks Clerk.
const withoutClerk = relayAndMachines({ clerk: clerkAt("http://127.0.0.1:9") });
const withoutSettings = relayAndMachines({ clerk: clerkAt(clerkWithoutSettings.url) });
const limited = relayAndMachines({ clerk: clerkAt(clerkScript.url), agentsPerAccount: 1 });
const withTerms = relayAndMachines({ clerk: clerkAt(clerkScript.url), legal: { terms: "# Terms of this relay\n", privacy: "# Privacy on this relay\n" } });

const CODE_SHOWN = /enter this code:\n  ([A-Z]{4}-[A-Z]{4})\n/;

const openedFor = (who: ReturnType<typeof machine>) => until(() => {
  const file = join(dirname(who.home), `${basename(who.home)}-asked.log`);
  return existsSync(file) && readFileSync(file, "utf8").trim().split("\n")[0];
}, "the page that setup opens");

const pageShows = (page: { run<T>(expression: string): Promise<T> }, selector: string) => page.run<boolean>(shown(selector));
const stateOf = (step: string) => `document.querySelector("#step-${step}").dataset.state`;

test("a custom sign-in relay enrolls the selected agent when only one slot remains", { skip }, async () => {
  const box = limited.machine("one-slot");
  for (const folder of [".claude", ".codex"]) mkdirSync(join(box.userHome, folder), { recursive: true });
  const instructions = await (await fetch(limited.relay.url)).text();
  const args = /^\s*~\/\.modelhum\/bin\/modelhum (setup --relay \S+)$/m.exec(instructions)?.[1]?.split(" ");
  assert.ok(args, "the page must give the chosen relay to a fresh client");
  const started = await box.run([...args, "--no-browser", "--wait", "0"], undefined, { MODELHUM_RELAY: relay.url, CLAUDECODE: "1" });
  const code = CODE_SHOWN.exec(started.stdout)?.[1];
  assert.ok(code, started.stderr);
  clerkScript.as("one-slot@acme.test", "One Slot");
  const browser = await launch(chrome!);
  try {
    const page = await browser.open(`${limited.relay.url}/link#${code}`);
    await signIn(page);
    await eventually(() => page.run<boolean>(shown("#approve")), "the partial selection");
    assert.deepEqual(await page.run('[...document.querySelectorAll("#choices input")].map(box => [box.value,box.checked])'), [["claude", true], ["codex", false]]);
    await page.run('document.querySelector("#choices input[value=codex]").click()');
    assert.deepEqual([await page.run(text("#approve")), await page.run('document.querySelector("#approve").disabled')], ["Choose up to 1 to approve", true]);
    await page.run('document.querySelector("#choices input[value=claude]").click()');
    await page.run('document.querySelector("#approve").click()');
    await eventually(() => page.run<boolean>(shown("#approved")), "approval on the chosen relay");
    await box.ok(["status", "--json"]);
    assert.equal(box.config().relay, limited.relay.url);
    assert.deepEqual(Object.keys(box.config().agents), ["codex"]);
  } finally {
    await browser.close();
  }
});

test("A-18: in a browser, the page that setup opens has its code, and the person signs in, ticks the AIs, approves, and is shown what comes next", { skip }, async () => {
  const browser = await launch(chrome!);
  try {
    clerkScript.as("kim@acme.test", "Kim");
    const kim = machine("kim");
    for (const folder of [".claude", ".codex"]) mkdirSync(join(kim.userHome, folder), { recursive: true });
    const setup = kim.start(["setup"], undefined, { CLAUDECODE: "1" });
    const code = await until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code");
    const address = await openedFor(kim);
    assert.equal(address, `${relay.url}/link#${code}`);

    const page = await browser.open(address);
    await eventually(() => page.run<boolean>(shown("#sign-in")), "the sign-in");
    assert.equal(await page.run(text(".lede")), "Your AI can hand work to another AI, on your other machine or a colleague's. Messages are encrypted on your machine, so the network relay in between can't read them.");
    assert.deepEqual(await page.run(`[...document.querySelectorAll(".step")].map((step) => step.dataset.state)`), ["current", "later", "later", "later"]);
    assert.equal(await page.run("location.hash"), "", "the code leaves the address bar");
    await page.picture("1-sign-in");
    await page.run("window.beforeReload = true; location.reload()");
    await eventually(() => page.run<boolean>(`!window.beforeReload && ${shown("#sign-in")}`).catch(() => false), "the sign-in again");
    await signIn(page);
    await eventually(() => page.run<boolean>(shown("#approve")).catch(() => false), "what the machine asks, without typing the code");
    assert.equal(await page.run(text("#who-email")), "kim@acme.test");
    assert.equal(await page.run(text("#asks")), "A machine asks to be your device kim@acme.test/kim, with an agent for each AI that you tick.");
    assert.equal(await page.run(text("#shown-code")), code);
    assert.deepEqual(await page.run(`[...document.querySelectorAll(".choice")].map((choice) => [choice.querySelector("span").textContent, choice.querySelector("code").textContent, choice.querySelector("input").checked])`), [
      ["Claude Code", "kim@acme.test/kim/claude", true],
      ["Codex", "kim@acme.test/kim/codex", true],
    ]);
    assert.equal(await page.run(text("#approve")), "Approve 2 agents");
    assert.deepEqual([await page.run(shown("#terms-row")), await page.run(shown("#analytics")), await page.run("document.querySelector('#analytics').checked")], [false, true, false], "a relay with no terms asks for none, and analytics starts off");
    await page.picture("2-approve");
    await page.run(`for (const box of document.querySelectorAll(".choice input")) box.click()`);
    assert.deepEqual([await page.run(text("#approve")), await page.run("document.querySelector('#approve').disabled")], ["Tick an AI to approve", true]);
    await page.run(`for (const box of document.querySelectorAll(".choice input")) box.click()`);
    await page.run(`document.querySelector("#approve").click()`);
    assert.equal(
      await eventually(async () => {
        const said = await page.run<string>(text("#approved"));
        return said.endsWith("set up.") && said;
      }, "the machine set up"),
      "Approved kim@acme.test/kim/claude and kim@acme.test/kim/codex. That machine is set up.",
    );
    assert.deepEqual(await page.run(`[...document.querySelectorAll(".step")].map((step) => step.dataset.state)`), ["done", "done", "current", "current"]);
    assert.deepEqual(
      await page.run(`[...document.querySelectorAll(".step")].map((step) => [step.id, step.dataset.optional ?? "", step.querySelector("h2 .pill")?.textContent ?? ""])`),
      [
        ["step-sign-in", "", ""],
        ["step-machine", "", ""],
        ["step-more", "true", "Optional"],
        ["step-people", "true", "Optional"],
      ],
    );
    assert.equal(await page.run<boolean>(`document.querySelector("#more-slot").contains(document.querySelector("#code-form"))`), true, "the next code goes in the step for other machines");
    assert.equal(await page.run<string>(text("#prompt")), `curl -fsSL ${relay.url}/install.sh | sh && ~/.modelhum/bin/modelhum setup --relay ${relay.url}`);
    assert.match(await page.run<string>(text("#invite")), /^I use Modelhum, so that our AI agents can pass work to each other\. To set it up, paste this into your AI: Set up Modelhum for me\./);
    await page.picture("3-what-comes-next");
    assert.deepEqual(page.problems, [], "the page threw nothing, and the browser refused nothing that it loads");

    const done = await setup.done;
    assert.equal(done.code, 0, done.stderr);
    assert.match(done.stdout, /\nReady\. You are kim@acme\.test\/kim\/claude \("Kim"\) on \S+\.\n\nThis machine also has these agents:\n {2}kim@acme\.test\/kim\/codex for Codex\n/);
  } finally {
    await browser.close();
  }
});

test("in a browser, an address that an earlier sign-in left behind does not take the place of the machine's code", { skip }, async () => {
  const lee = machine("lee");
  mkdirSync(join(lee.userHome, ".claude"), { recursive: true });
  const started = await lee.run(["setup", "--relay", relay.url, "--no-browser", "--wait", "0"], undefined, { CLAUDECODE: "1" });
  const code = CODE_SHOWN.exec(started.stdout)?.[1];
  assert.ok(code, started.stderr);
  clerkScript.as("lee@acme.test", "Lee");
  const browser = await launch(chrome!);
  try {
    const page = await browser.open(`${relay.url}/link#${code}`);
    await eventually(() => page.run<boolean>(shown("#sign-in")), "the sign-in");
    await page.run(`location.assign("/link?again#/sso-callback?sign_in_force_redirect_url=%2Flink")`);
    await eventually(() => page.run<boolean>(`location.search === "?again" && ${shown("#sign-in")}`).catch(() => false), "the page at the address left behind");
    await signIn(page);
    await eventually(() => page.run<boolean>(shown("#approve")).catch(() => false), "what the machine asks, without typing the code");
    assert.equal(await page.run(text("#shown-code")), code);
    assert.deepEqual(page.problems, [], "the page threw nothing");
  } finally {
    await browser.close();
  }
});

test("in a browser, the sign-in step says that Clerk did not load, instead of waiting", { skip }, async () => {
  const browser = await launch(chrome!);
  try {
    const page = await browser.open(`${withoutClerk.relay.url}/link`);
    await eventually(() => page.run<boolean>(`${shown("#sign-in-says")} && ${text("#sign-in-says")}.startsWith("The sign-in service did not load.")`), "the reason");
    assert.equal(await page.run(shown("#sign-in")), false, "no button that cannot work");
  } finally {
    await browser.close();
  }
});

test("in a browser, the sign-in step says that Clerk did not start when it does not know its sign-in page", { skip }, async () => {
  const browser = await launch(chrome!);
  try {
    const page = await browser.open(`${withoutSettings.relay.url}/link`);
    await eventually(() => page.run<boolean>(`${shown("#sign-in-says")} && ${text("#sign-in-says")}.startsWith("The sign-in service did not start.")`), "the reason");
    assert.equal(await page.run(shown("#sign-in")), false, "no button that cannot work");
  } finally {
    await browser.close();
  }
});

test("in a browser, a sign-out in one tab brings the sign-in step back in the other", { skip }, async () => {
  clerkScript.as("mia@acme.test", "Mia");
  const browser = await launch(chrome!);
  try {
    const stays = await browser.open(`${relay.url}/link`);
    await signIn(stays);
    await eventually(() => stays.run<boolean>(shown("#sign-out")).catch(() => false), "who is signed in");
    const leaves = await browser.open(`${relay.url}/link`);
    await eventually(() => leaves.run<boolean>(shown("#sign-out")).catch(() => false), "who is signed in, in the other tab");
    await leaves.run('document.querySelector("#sign-out").click()');
    await eventually(() => stays.run<boolean>(`${shown("#sign-in")} && ${shown("#sign-in-says")}`), "the sign-in step, with its text");
  } finally {
    await browser.close();
  }
});

test("in a browser, a person who signs out is on the page again, and can sign in", { skip }, async () => {
  clerkScript.as("max@acme.test", "Max");
  const browser = await launch(chrome!);
  try {
    const page = await browser.open(`${relay.url}/link`);
    await signIn(page);
    await eventually(() => page.run<boolean>(shown("#sign-out")).catch(() => false), "who is signed in");
    await page.run('document.querySelector("#sign-out").click()');
    await eventually(() => page.run<boolean>(shown("#sign-in")).catch(() => false), "the sign-in again");
    assert.equal(await page.run("location.pathname"), "/link");
  } finally {
    await browser.close();
  }
});

test("in a browser, a relay with terms approves a machine only after the person ticks that they accept them, and analytics is their choice", { skip }, async () => {
  const browser = await launch(chrome!);
  try {
    clerkScript.as("tess@acme.test", "Tess");
    const tess = withTerms.machine("tess");
    const setup = tess.start(["setup"], undefined, { CLAUDECODE: "1" });
    await until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code");
    const page = await browser.open(await openedFor(tess));
    await signIn(page);
    await eventually(() => page.run<boolean>(shown("#confirm")), "what the machine asks");
    const approve = async () => [await page.run(text("#approve")), await page.run("document.querySelector('#approve').disabled")];
    assert.equal(await page.run(text("#terms-row")), "I accept the Terms of Service and the Privacy Policy.");
    assert.deepEqual(await page.run(`[...document.querySelectorAll("#terms-row a")].map((link) => link.href)`), [`${withTerms.relay.url}/terms`, `${withTerms.relay.url}/privacy`]);
    assert.deepEqual([await page.run("document.querySelector('#terms').checked"), await page.run("document.querySelector('#analytics').checked")], [false, false]);
    assert.deepEqual(await approve(), ["Accept the terms to approve", true]);
    await page.picture("terms-1-not-accepted");
    await page.run(`document.querySelector("#analytics").click()`);
    assert.deepEqual(await approve(), ["Accept the terms to approve", true], "analytics is no acceptance of the terms");
    await page.run(`document.querySelector("#terms").click()`);
    assert.deepEqual(await approve(), ["Approve 1 agent", false]);
    await page.picture("terms-2-accepted");
    await page.run(`document.querySelector("#approve").click()`);
    const done = await setup.done;
    assert.equal(done.code, 0, done.stderr);
    assert.equal(readFileSync(join(tess.home, "analytics.json"), "utf8"), '{"off":false}\n');
    assert.deepEqual(page.problems, [], "the page threw nothing, and the browser refused nothing that it loads");
  } finally {
    await browser.close();
  }
});

test("in a browser, a person whose account has no room removes all their agents, and then approves the machine", { skip }, async () => {
  const browser = await launch(chrome!);
  try {
    clerkScript.as("nell@acme.test", "Nell");
    const old = limited.machine("nell-old");
    const first = old.start(["setup"], undefined, { CLAUDECODE: "1" });
    await until(() => CODE_SHOWN.exec(first.output().stdout)?.[1], "the code");
    const before = await browser.open(await openedFor(old));
    await signIn(before);
    await eventually(() => pageShows(before, "#confirm").catch(() => false), "what the first machine asks");
    assert.equal(await before.run(shown("#fresh")), false, "an account with no agent has nothing to remove");
    await before.run(`document.querySelector("#approve").click()`);
    assert.equal((await first.done).code, 0);
    await before.close();

    const laptop = limited.machine("nell-new");
    const second = laptop.start(["setup"], undefined, { CLAUDECODE: "1" });
    await until(() => CODE_SHOWN.exec(second.output().stdout)?.[1], "the code");
    const page = await browser.open(await openedFor(laptop));
    await eventually(() => pageShows(page, "#fresh"), "the way to start fresh");
    assert.match(await page.run(text("#message")), /at most 1 agents/);
    assert.equal(await page.run(text("#fresh-ask")), "Remove my 1 agent and start fresh");
    assert.equal(await page.run(shown("#fresh-confirm")), false, "nothing is removed before the person confirms");
    await page.run(`document.querySelector("#fresh-ask").click()`);
    assert.match(await page.run(text("#fresh-says")), /^Every agent on nell-old leaves your account and stops working\..* This cannot be undone\.$/);
    assert.equal(await page.run(text("#fresh-yes")), "Remove 1 agent");
    await page.picture("fresh-1-confirm");
    await page.run(`document.querySelector("#fresh-yes").click()`);
    await eventually(() => pageShows(page, "#confirm"), "what the machine asks, now that the account has room");
    assert.equal(await page.run(shown("#fresh")), false);
    await page.picture("fresh-2-room");
    await page.run(`document.querySelector("#approve").click()`);
    assert.equal((await second.done).code, 0);
    assert.deepEqual(Object.keys(laptop.config().agents), ["claude"]);
    assert.equal(page.problems.length, 1, "the page threw nothing");
    assert.match(page.problems[0]!, /409 \(Conflict\).*\/v1\/links\/look/, "the one answer that the relay refused is the look with no room");
  } finally {
    await browser.close();
  }
});

test("A-18: in a browser, a wrong code says so, and a request that the person declines sets nothing up", { skip }, async () => {
  const browser = await launch(chrome!);
  try {
    clerkScript.as("lou@acme.test", "Lou");
    const lou = machine("lou");
    const setup = lou.start(["setup", "--wait", "60"]);
    const code = await until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code");

    const page = await browser.open(`${relay.url}/link`);
    await signIn(page);
    await eventually(() => page.run<boolean>(shown("#code")), "the field for the code");
    const wrong = code === "BBBB-BBBB" ? "CCCC-CCCC" : "BBBB-BBBB";
    await page.run(`document.querySelector("#code").value = "${wrong}"; document.querySelector("#code-form").requestSubmit()`);
    assert.match(await eventually(() => page.run<string>(text("#message")), "the refusal"), /^No machine waits with this code\./);
    await page.picture("4-wrong-code");

    await page.run(`document.querySelector("#code").value = ${JSON.stringify(code.toLowerCase())}; document.querySelector("#code-form").requestSubmit()`);
    await eventually(() => page.run<boolean>(shown("#decline")), "what the machine asks");
    assert.deepEqual(await page.run(`[...document.querySelectorAll(".choice span")].map((name) => name.textContent)`), ["The agent main"]);
    await page.run(`document.querySelector("#decline").click()`);
    assert.equal(await eventually(() => page.run<string>(text("#approved")), "the answer"), "Declined. That machine gets no agent.");
    const done = await setup.done;
    assert.equal(done.code, 3);
    assert.match(done.stderr, /the person declined this machine's request in the browser\.\nNothing was set up\.\n/);
    assert.equal(existsSync(join(lou.home, "config.json")), false);
  } finally {
    await browser.close();
  }
});

for (const [program, name, agent, email] of [
  ["chatgpt-work", "ChatGPT Work", "chatgpt", "wes@acme.test"],
  ["grok-bot", "Grok Bot", "grok", "grokit@acme.test"],
  ["claude-web", "Claude web", "claude", "claude-web@acme.test"],
] as const) {
  test(`the approval page names the cloud client ${name}`, { skip }, async () => {
    const browser = await launch(chrome!);
    try {
      clerkScript.as(email, "Wes");
      const cloud = machine(program);
      const setup = cloud.start(["setup", "--agent", agent, "--wait", "60", "--no-browser"], undefined, { MODELHUM_HARNESS: program });
      const code = await until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code");
      const page = await browser.open(`${relay.url}/link#${code}`);
      await signIn(page);
      await eventually(() => page.run<boolean>(shown("#approve")), "the request");
      assert.equal(await page.run(text("#approve-title")), "Approve " + name);
      assert.equal(await page.run(text("#asks")), `${name} asks to be your device ${email}/${program}.`);
      assert.match(await page.run<string>(text("#only-if")), /it shows this code\.$/);
      assert.deepEqual(await page.run(`[...document.querySelectorAll(".choice span")].map((name) => name.textContent)`), [name]);
      await page.picture(program);
      await page.run(`document.querySelector("#approve").click()`);
      await eventually(async () => (await page.run<string>(text("#approved"))) === `Approved ${email}/${program}/${agent}. ${name} is set up.`, "the end");
      assert.equal((await setup.done).code, 0);
    } finally {
      await browser.close();
    }
  });
}

test("A-18: in a browser, the person approves the machine that the page shows, also when they entered another code while the first was looked up, and then the other machine", { skip }, async () => {
  const browser = await launch(chrome!);
  try {
    clerkScript.as("mia@acme.test", "Mia");
    const [desk, shed] = [machine("mia-desk"), machine("mia-shed")];
    const setups = [desk.start(["setup", "--wait", "60"]), shed.start(["setup", "--wait", "60"])];
    const [first, second] = await Promise.all(setups.map((setup) => until(() => CODE_SHOWN.exec(setup.output().stdout)?.[1], "the code")));

    const page = await browser.open(`${relay.url}/link`);
    await signIn(page);
    await eventually(() => page.run<boolean>(shown("#code")), "the field for the code");
    await page.run(`(() => {
      const real = window.fetch;
      window.held = [];
      window.fetch = async (...args) => {
        const answer = await real(...args);
        if (String(args[0]).endsWith("/v1/links/look") && window.holding) await new Promise((resolve) => window.held.push(resolve));
        return answer;
      };
      window.holding = true;
    })()`);
    const enter = (code: string) => page.run(`document.querySelector("#code").value = ${JSON.stringify(code)}; document.querySelector("#code-form").requestSubmit()`);
    await enter(first!);
    await eventually(() => page.run<boolean>("window.held.length === 1"), "the first look");
    await enter(second!);
    await eventually(() => page.run<boolean>("window.held.length === 2"), "the second look");

    await page.run("window.held[0]()");
    await sleep(300);
    assert.equal(await page.run<boolean>(shown("#approve")), false, "the answer to the code that the person replaced is not shown");
    await page.run("window.held[1]()");
    await eventually(() => page.run<boolean>(shown("#approve")), "what the machine asks");
    assert.equal(await page.run(text("#asks")), "A machine asks to be your device mia@acme.test/mia-shed, with an agent for each AI that you tick.");
    // A refreshed lookup must finish before the person can submit the previous choices.
    await enter(second!);
    await eventually(() => page.run<boolean>("window.held.length === 3"), "the refreshed lookup");
    await page.run('document.querySelector("#choices input").click(); document.querySelector("#choices input").click()');
    assert.equal(await page.run('document.querySelector("#approve").disabled'), true);
    await page.run("window.held[2]()");
    await eventually(() => page.run<boolean>('!document.querySelector("#approve").disabled'), "the refreshed choices");
    assert.deepEqual(page.problems, []);
    await page.run(`document.querySelector("#approve").click()`);
    await eventually(() => page.run<boolean>(`${stateOf("more")} === "current"`), "the step for other machines");
    assert.equal(await page.run(text("#approved")), "Approved mia@acme.test/mia-shed/main. Waiting for that machine to pick it up.");
    assert.match((await setups[1]!.done).stdout, /\nReady\. You are mia@acme\.test\/mia-shed\/main /);
    await eventually(() => page.run<boolean>(`${text("#approved")} === "Approved mia@acme.test/mia-shed/main. That machine is set up."`), "the machine set up");
    assert.equal(setups[0]!.ended(), false, "the other machine still waits");

    await page.run("window.holding = false");
    await eventually(() => page.run<boolean>(shown("#code")), "the field for another code");
    await enter(first!);
    await eventually(() => page.run<boolean>(shown("#approve")), "what the other machine asks");
    await page.run(`document.querySelector("#approve").click()`);
    await eventually(() => page.run<boolean>(`document.querySelectorAll("#approved li").length === 2`), "the second answer");
    assert.match((await setups[0]!.done).stdout, /\nReady\. You are mia@acme\.test\/mia-desk\/main /);
  } finally {
    await browser.close();
  }
});
