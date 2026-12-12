// Passkeys in the app. The sign-in service and the system's passkey dialog are stand-ins
// (app-backend.ts), so this checks the app's own steps, and neither Clerk nor a real
// authenticator. What the Rust side does with a request is in the tests of src-tauri/src/passkey.rs.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { AppModel } from "../app/src/model.ts";
import { fakeAuthenticator, fakeClerk, standIn, windowBuilt, windowServer, type Instead, type WindowServer } from "./app-backend.ts";
import { eventually, findChrome, launch, type Browser, type Page } from "./browser.ts";
import { clerk } from "./fake-clerk.ts";
import { BIN, BIN_ARGS, relayAndMachines, until } from "./harness.ts";

const skip = process.env.MODELHUM_TEST_RELAY ? "needs the tests' own relay, with sign-in" : false;
const chrome = findChrome();
const onlyWithPictures = skip || (chrome === null ? "no Chrome on this machine" : !windowBuilt() ? "the window is not built: (cd app && npm ci && npm run build)" : false);

const { relay, machine } = relayAndMachines({ clerk });

/** A test's computer, on which the app runs the client of this checkout. */
const computer = () => ({ MODELHUM_BIN: [BIN, ...BIN_ARGS].join("\n"), MODELHUM_SERVICE_DRY_RUN: "1" });
const environment = (name: string) => machine(name).env(computer());

async function started(name: string, instead: Instead): Promise<AppModel> {
  const model = new AppModel(standIn(environment(name), { mode: "window", section: null, action: null }, { builtInRelay: relay.url, ...instead }));
  await model.start();
  return model;
}

test("passkeys: a signed-in person adds one, and then signs in with it", { skip }, async () => {
  const service = fakeClerk();
  const passkeys = fakeAuthenticator();
  service.startSession("pia@acme.test");
  const model = await started("pia", { clerk: service, passkeys });
  try {
    assert.deepEqual([model.state.signedIn, model.clerk!.offersPasskey(), model.launch.canUsePasskeys], [true, true, true]);
    assert.equal(await model.clerk!.addPasskey(), true);
    assert.equal(service.unfinished, 0);
    await model.signOut();
    assert.equal(model.state.signedIn, false);

    const before = service.asked.length;
    assert.equal(await model.clerk!.withPasskey(), true);
    await eventually(async () => model.state.signedIn && model.state.email === "pia@acme.test", "the person who signed in with the passkey");
    assert.deepEqual(
      service.asked.slice(before, before + 3).map((asked) => asked.replace(/_\d+/g, "_ID")),
      ["POST /client/sign_ins", "POST /client/sign_ins/sia_ID/attempt_first_factor", "POST /client/sessions/sess_ID/touch"],
    );
    assert.deepEqual(passkeys.asked, ["create", "get"]);
  } finally {
    model.stop();
  }
});

test("passkeys: a person who closes the dialog is where they were, and Clerk keeps no unfinished passkey", { skip }, async () => {
  const service = fakeClerk();
  const passkeys = fakeAuthenticator();
  passkeys.closes = true;
  service.startSession("quin@acme.test");
  const model = await started("quin", { clerk: service, passkeys });
  try {
    assert.equal(await model.clerk!.addPasskey(), false);
    assert.equal(service.unfinished, 0);

    service.reverify = true;
    await assert.rejects(model.clerk!.addPasskey(), { message: "Sign out, sign in again, and then add the passkey." });

    await model.signOut();
    assert.equal(await model.clerk!.withPasskey(), false);
    assert.deepEqual([model.state.signedIn, model.state.problem], [false, null]);
    assert.ok(!service.asked.some((asked) => asked.endsWith("/attempt_first_factor")));
  } finally {
    model.stop();
  }
});

let browser: Browser | null = null;
let served: WindowServer | null = null;
after(async () => {
  await browser?.close();
  await served?.close();
});

/** A computer that is set up, so that the app opens on Settings and not on its first steps. */
async function setUpMachine(name: string, email: string) {
  const who = machine(name);
  mkdirSync(join(who.userHome, ".claude"), { recursive: true });
  const env = who.env(computer());
  const service = fakeClerk();
  const model = new AppModel(standIn(env, { mode: "window", section: null, action: null }, { builtInRelay: relay.url, clerk: service }));
  try {
    await model.start();
    await model.setUpHere();
    assert.equal(await model.clerk!.verify(await model.clerk!.sendCode(email), service.CODE), true);
    await until(() => model.state.approval !== null, "this computer's request");
    await model.answerHere(true);
    assert.equal(model.state.problem, null);
  } finally {
    model.stop();
  }
  return env;
}

async function window(env: ReturnType<typeof environment>, instead: Instead): Promise<Page> {
  browser ??= await launch(chrome!);
  served ??= await windowServer();
  const page = await browser.open(served.page(env, "settings", null, { builtInRelay: relay.url, ...instead }, "window"), { width: 1040, height: 680 });
  await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "the window", 60_000);
  return page;
}

const buttons = (page: Page, within: string) => page.run<string[]>(`[...document.querySelectorAll(${JSON.stringify(`${within} button`)})].map((button) => button.textContent)`);
async function press(page: Page, label: string): Promise<void> {
  const at = (await buttons(page, "body")).indexOf(label);
  assert.notEqual(at, -1, `no "${label}" button`);
  await page.run(`document.querySelectorAll("body button")[${at}].click()`);
}

test("passkeys: the window offers them only on a system that has them", { skip: onlyWithPictures }, async () => {
  const rio = await setUpMachine("rio", "rio@acme.test");
  const service = fakeClerk();
  service.startSession("rio@acme.test");
  const page = await window(rio, { clerk: service, passkeys: fakeAuthenticator() });
  await eventually(async () => (await buttons(page, "body")).includes("Add a passkey"), "the button in Settings");
  await press(page, "Add a passkey");
  await eventually(() => page.run<boolean>(`document.body.textContent.includes("Passkey added.")`), "the passkey");
  await page.picture("passkey-added");
  await press(page, "Sign out");
  await eventually(async () => (await buttons(page, "body")).includes("Sign in"), "the signed-out app");
  await press(page, "Sign in");
  await eventually(async () => (await buttons(page, ".sign-in")).includes("Sign in with a passkey"), "the sign-in screen");
  await page.picture("passkey-sign-in");
  await press(page, "Sign in with a passkey");
  await eventually(async () => (await buttons(page, "body")).includes("Sign out"), "the person signed in");
  assert.deepEqual(page.problems, []);
  await page.close();

  // The same computer and service, on a system without passkeys.
  const plain = await window(rio, { clerk: service });
  await eventually(async () => (await buttons(plain, "body")).includes("Sign out"), "the signed-in app");
  assert.ok(!(await buttons(plain, "body")).includes("Add a passkey"));
  await press(plain, "Sign out");
  await eventually(async () => (await buttons(plain, "body")).includes("Sign in"), "the signed-out app");
  await press(plain, "Sign in");
  await eventually(async () => (await buttons(plain, ".sign-in")).includes("Email me a code"), "the sign-in screen");
  assert.ok(!(await buttons(plain, ".sign-in")).includes("Sign in with a passkey"));
  await plain.close();
});
