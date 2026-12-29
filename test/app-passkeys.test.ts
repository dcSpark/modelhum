// Passkeys in the app. The sign-in service and the system's passkey dialog are stand-ins
// (app-backend.ts), so this checks the app's own steps, and neither Clerk nor a real
// authenticator. What the Rust side does with a request is in the tests of src-tauri/src/passkey.rs.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { AppModel } from "../app/src/model.ts";
import { ConfirmFirst } from "../app/src/signin.ts";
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

/** Signs in with an emailed code. Only a sign-in that finishes makes the account on the relay. */
async function signIn(model: AppModel, service: ReturnType<typeof fakeClerk>, email: string): Promise<void> {
  assert.equal(await model.clerk!.verify(await model.clerk!.sendCode(email), service.CODE), true);
  await until(() => model.state.email === email, "the person's account");
}

test("passkeys: a signed-in person adds one, signs in with it, and removes it", { skip }, async () => {
  const service = fakeClerk();
  const passkeys = fakeAuthenticator();
  const model = await started("pia", { clerk: service, passkeys });
  const listed = async () => (await model.clerk!.account()).passkeys;
  try {
    await signIn(model, service, "pia@acme.test");
    assert.deepEqual([model.state.signedIn, model.clerk!.offersPasskey(), model.launch.canUsePasskeys], [true, true, true]);
    assert.deepEqual(await listed(), []);
    assert.equal(await model.clerk!.addPasskey(), true);
    assert.equal(service.unfinished, 0);
    assert.deepEqual((await listed()).map((one) => [one.name, one.lastUsedAt]), [["Passkey 1", null]]);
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

    const [used] = await listed();
    assert.notEqual(used!.lastUsedAt, null);
    await model.clerk!.removePasskey(used!.id);
    assert.deepEqual(await listed(), []);
    await model.signOut();
    await assert.rejects(model.clerk!.withPasskey(), { message: "No account has that passkey." });
  } finally {
    model.stop();
  }
});

test("passkeys: Clerk keeps no unfinished passkey, and asks to confirm before it adds one", { skip }, async () => {
  const service = fakeClerk();
  const passkeys = fakeAuthenticator();
  const model = await started("quin", { clerk: service, passkeys });
  const count = async () => (await model.clerk!.account()).passkeys.length;
  try {
    await signIn(model, service, "quin@acme.test");
    passkeys.closes = true;
    assert.equal(await model.clerk!.addPasskey(), false);
    assert.deepEqual([service.unfinished, await count()], [0, 0]);

    passkeys.closes = false;
    passkeys.stale = true;
    await assert.rejects(model.clerk!.addPasskey(), { message: "That passkey was not accepted." });
    assert.deepEqual([service.unfinished, await count()], [0, 0]);

    passkeys.stale = false;
    service.asksToConfirm = true;
    await assert.rejects(model.clerk!.addPasskey(), ConfirmFirst);
    await model.clerk!.startConfirm();
    await model.clerk!.confirm(service.CODE);
    assert.equal(await model.clerk!.addPasskey(), true);
    assert.equal(await count(), 1);

    passkeys.closes = true;
    await model.signOut();
    assert.equal(await model.clerk!.withPasskey(), false);
    assert.deepEqual([model.state.signedIn, model.state.problem], [false, null]);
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
async function press(page: Page, label: string, within = "body"): Promise<void> {
  const at = (await buttons(page, within)).indexOf(label);
  assert.notEqual(at, -1, `no "${label}" button in ${within}`);
  await page.run(`document.querySelectorAll(${JSON.stringify(`${within} button`)})[${at}].click()`);
}

/** Sign out in Settings asks first. */
async function signOut(page: Page): Promise<void> {
  await press(page, "Sign out");
  await eventually(async () => (await buttons(page, "[role=alertdialog]")).includes("Sign out"), "the question before the sign-out");
  await press(page, "Sign out", "[role=alertdialog]");
  await eventually(async () => (await buttons(page, "body")).includes("Sign in"), "the signed-out app");
}

const card = `[...document.querySelectorAll(".card")].find((card) => card.querySelector(".label")?.textContent === "Passkeys")`;
const passkeyNames = (page: Page) => page.run<string[]>(`[...(${card})?.querySelectorAll(".row .column > .cut:first-child") ?? []].map((name) => name.textContent)`);

async function openAccount(page: Page): Promise<void> {
  await eventually(async () => (await buttons(page, "body")).includes("Manage account"), "the signed-in app");
  await press(page, "Manage account");
  await eventually(() => page.run<boolean>(`document.body.textContent.includes("Signed-in devices")`), "the account screen");
}

test("passkeys: the Account screen lists, adds and removes them, only on a system that has them", { skip: onlyWithPictures }, async () => {
  const rio = await setUpMachine("rio", "rio@acme.test");
  const signedIn = () => {
    const service = fakeClerk();
    service.startSession("rio@acme.test");
    return service;
  };

  // A system without passkeys, first: the sign-out further down takes the computer off the account.
  const plain = await window(rio, { clerk: signedIn() });
  await openAccount(plain);
  assert.equal(await plain.run<boolean>(`Boolean(${card})`), false);
  await plain.close();
  const plainSignIn = await window(rio, { clerk: fakeClerk() });
  await eventually(async () => (await buttons(plainSignIn, "body")).includes("Sign in"), "the signed-out app");
  await press(plainSignIn, "Sign in");
  await eventually(async () => (await buttons(plainSignIn, ".sign-in")).includes("Email me a code"), "the sign-in screen");
  assert.ok(!(await buttons(plainSignIn, ".sign-in")).includes("Sign in with a passkey"));
  await plainSignIn.close();

  const service = signedIn();
  const page = await window(rio, { clerk: service, passkeys: fakeAuthenticator() });
  await openAccount(page);
  assert.deepEqual(await passkeyNames(page), []);
  await press(page, "Add a passkey");
  await eventually(async () => (await passkeyNames(page)).length === 1, "the first passkey");

  service.asksToConfirm = true;
  await press(page, "Add a passkey");
  await eventually(() => page.run<boolean>(`document.body.textContent.includes("Confirm that it is you")`), "the question for a code");
  await page.run(`(() => {
    const field = document.querySelector('input[aria-label="Code"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(service.CODE)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await eventually(async () => page.run<boolean>(`[...document.querySelectorAll("button")].some((button) => button.textContent === "Confirm" && !button.disabled)`), "the typed code");
  await press(page, "Confirm");
  await eventually(async () => (await passkeyNames(page)).length === 2, "the passkey added after the code");
  assert.deepEqual(await passkeyNames(page), ["Passkey 1", "Passkey 2"]);
  await page.picture("passkeys");

  await page.run(`(${card}).querySelector('button[aria-label="More"]').click()`);
  await eventually(async () => (await buttons(page, "[role=menu]")).includes("Remove…"), "the menu of the first passkey");
  await press(page, "Remove…", "[role=menu]");
  await eventually(async () => (await buttons(page, "[role=alertdialog]")).includes("Remove"), "the question before the removal");
  await press(page, "Remove", "[role=alertdialog]");
  await eventually(async () => (await passkeyNames(page)).length === 1, "the removal");
  assert.deepEqual(await passkeyNames(page), ["Passkey 2"]);

  await press(page, "Settings");
  await eventually(async () => (await buttons(page, "body")).includes("Sign out"), "Settings");
  await signOut(page);
  await press(page, "Sign in");
  await eventually(async () => (await buttons(page, ".sign-in")).includes("Sign in with a passkey"), "the sign-in screen");
  await page.picture("passkey-sign-in");
  await press(page, "Sign in with a passkey");
  // Signed in again, the computer asks to come back to the account.
  await eventually(async () => (await buttons(page, "body")).includes("Decline"), "the person signed in", 60_000);
  assert.deepEqual(page.problems, []);
  await page.close();
});
