// The person's account at Clerk, as the app's Account screen changes it (app/src/signin.ts),
// against the stand-in for Clerk's Frontend API (fakeClerk in app-backend.ts). Each test checks
// what the person gets back and what reached Clerk. No relay is needed: the account is Clerk's.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canRemove, ClerkProblem, ConfirmFirst, ClerkSignIn } from "../app/src/signin.ts";
import { fakeClerk, standIn } from "./app-backend.ts";
import { FLAVOR } from "../client/src/flavor.ts";

const CALLBACK = `${FLAVOR.identifier}://callback`;

/** The app's Clerk client for a person who signed in before, and the stand-in for Clerk behind it. */
async function signedIn(email = "ada@acme.test", name = "Ada Byron") {
  const home = mkdtempSync(join(tmpdir(), "modelhum-account-"));
  const env = { HOME: home, MODELHUM_HOME: join(home, ".modelhum"), MODELHUM_OPEN_FILE: join(home, "opened") };
  const service = fakeClerk({ [email]: name });
  service.signedInBefore(email);
  const clerk = new ClerkSignIn(standIn(env, { mode: "window", section: null, action: null }, { clerk: service }), "pk_test");
  await clerk.load();
  assert.equal(clerk.signedIn, true);
  const opened = () => readFileSync(env.MODELHUM_OPEN_FILE, "utf8").trim().split("\n").at(-1);
  return { clerk, service, email, opened };
}

/** What the app sent to Clerk about the account since `from`: each route and its form. */
const sentSince = (service: ReturnType<typeof fakeClerk>, from: number) => service.sent.slice(from).map(({ route, form }) => [route, form]);

const rejectsWith = (promise: Promise<unknown>, code: string) => assert.rejects(promise, (problem) => problem instanceof ClerkProblem && problem.code === code);

test("account: the app reads the name, and changes only the parts of it that the Clerk application has", async () => {
  const { clerk, service } = await signedIn();
  assert.deepEqual(clerk.accountOffer(), { firstName: true, lastName: true, emails: true, password: true, emailCode: true });
  const account = await clerk.account();
  assert.deepEqual([account.firstName, account.lastName, account.hasPassword], ["Ada", "Byron", false]);
  assert.deepEqual(account.emails.map((email) => [email.address, email.verified, email.primary]), [["ada@acme.test", true, true]]);

  const from = service.sent.length;
  await clerk.rename({ first: "Augusta", last: "King" });
  assert.deepEqual(sentSince(service, from), [["PATCH /me", { first_name: "Augusta", last_name: "King" }]]);
  const renamed = await clerk.account();
  assert.deepEqual([renamed.firstName, renamed.lastName], ["Augusta", "King"]);

  // A Clerk application without last names: the screen offers the first name only.
  service.attributes.last_name = { enabled: false };
  await clerk.load();
  assert.equal(clerk.accountOffer().lastName, false);
});

test("account: an added email is verified with a code, can become the primary one, and can be removed", async () => {
  const { clerk, service } = await signedIn();
  let from = service.sent.length;
  const id = await clerk.addEmail("ada@work.test");
  assert.deepEqual(sentSince(service, from), [
    ["POST /me/email_addresses", { email_address: "ada@work.test" }],
    ["POST /me/email_addresses/idn_ID/prepare_verification", { strategy: "email_code" }],
  ]);
  assert.deepEqual((await clerk.account()).emails.map((email) => [email.address, email.verified]), [["ada@acme.test", true], ["ada@work.test", false]]);
  await rejectsWith(clerk.addEmail("ada@work.test"), "form_identifier_exists");

  await rejectsWith(clerk.verifyEmail(id, "000000"), "form_code_incorrect");
  await clerk.verifyEmail(id, service.CODE);
  assert.equal((await clerk.account()).emails.find((email) => email.id === id)?.verified, true);

  from = service.sent.length;
  await clerk.makePrimary(id);
  assert.deepEqual(sentSince(service, from), [["PATCH /me", { primary_email_address_id: id }]]);
  const account = await clerk.account();
  assert.deepEqual(account.emails.filter((email) => email.primary).map((email) => email.address), ["ada@work.test"]);

  const old = account.emails.find((email) => email.address === "ada@acme.test")!;
  await rejectsWith(clerk.removeEmail(id), "identification_deletion_failed");
  await clerk.removeEmail(old.id);
  assert.deepEqual((await clerk.account()).emails.map((email) => email.address), ["ada@work.test"]);
});

test("account: another account connects on the service's page and comes back to the app, and the last way to sign in cannot be removed", async () => {
  const { clerk, service, email, opened } = await signedIn();
  let connected = 0;
  clerk.connected = () => connected++;
  const from = service.sent.length;
  await clerk.connect("github");
  assert.deepEqual(sentSince(service, from), [["POST /me/external_accounts", { strategy: "oauth_github", redirect_url: CALLBACK }]]);
  assert.match(opened()!, /^https:\/\/accounts\.service\.test\/connect\?account=eac_\d+&back=/);
  // The person comes back before the service is done: nothing is connected.
  assert.equal(await clerk.callback(CALLBACK), false);

  await clerk.connect("github");
  service.finishConnecting();
  assert.equal(await clerk.callback("https://evil.example/callback"), false, "only the app's own address finishes it");
  assert.equal(await clerk.callback(`${CALLBACK}?state=x`), true);
  assert.equal(connected, 1);
  let account = await clerk.account();
  const github = account.connections.find((connection) => connection.verified)!;
  assert.deepEqual([github.provider, github.service, github.label], ["github", "GitHub", "ada@github.test"]);
  assert.equal(canRemove(account, clerk.accountOffer(), github), true, "the email signs in with a code");
  const unfinished = account.connections.find((connection) => !connection.verified)!;
  assert.equal(canRemove(account, clerk.accountOffer(), unfinished), true, "an unfinished connection is no way to sign in");

  // A service that refuses: the person sees why.
  await clerk.connect("google");
  service.finishConnecting({ code: "oauth_account_already_connected", message: "Another account is already connected for this particular provider (Google)" });
  await rejectsWith(clerk.callback(CALLBACK), "oauth_account_already_connected");

  // When the only email came with GitHub, the GitHub account is the last way to sign in.
  const user = service.user(email);
  user.emails[0]!.from.push(github.identification);
  const githubNow = async () => {
    account = await clerk.account();
    return canRemove(account, clerk.accountOffer(), account.connections.find((connection) => connection.id === github.id)!);
  };
  assert.equal(await githubNow(), false);
  // An email of its own signs in, with a password where codes are off.
  user.password = "correct horse";
  service.attributes.email_address = { enabled: true, first_factors: ["password"], verifications: ["email_code"] };
  await clerk.load();
  assert.equal(await githubNow(), false, "the only email came with GitHub");
  user.emails.push({ id: "idn_own", address: "ada@own.test", verified: true, from: [] });
  assert.equal(await githubNow(), true);
  user.password = null;
  assert.equal(await githubNow(), false, "no code and no password");

  await clerk.removeConnection(github.id);
  assert.equal((await clerk.account()).connections.some((connection) => connection.id === github.id), false);
});

test("account: a password is set without a current one, and changed only with it", async () => {
  const { clerk, service } = await signedIn();
  let from = service.sent.length;
  await clerk.setPassword("first password", null);
  assert.deepEqual(sentSince(service, from), [["POST /me/change_password", { new_password: "first password" }]]);
  assert.equal((await clerk.account()).hasPassword, true);
  await rejectsWith(clerk.setPassword("second password", "wrong"), "form_password_incorrect");
  await rejectsWith(clerk.setPassword("short", "first password"), "form_password_length_too_short");
  from = service.sent.length;
  await clerk.setPassword("second password", "first password");
  assert.deepEqual(sentSince(service, from), [["POST /me/change_password", { new_password: "second password", current_password: "first password" }]]);
});

test("account: the devices where the person is signed in list this app first, and another one signs out", async () => {
  const { clerk, service } = await signedIn();
  const devices = await clerk.devices();
  assert.deepEqual(devices.map((device) => [device.here, device.name, device.place]), [[true, "Unknown device", ""], [false, "Chrome 143.0.0.0 on Macintosh", "Lisbon, PT"]]);
  await assert.rejects(clerk.signOutDevice(devices[0]!.id), /sign-in of this app/);
  const from = service.sent.length;
  await clerk.signOutDevice(devices[1]!.id);
  assert.deepEqual(sentSince(service, from), [["POST /me/sessions/sess_ID/revoke", {}]]);
  assert.deepEqual((await clerk.devices()).map((device) => device.here), [true]);
  assert.equal(clerk.signedIn, true);
});

test("account: a change that Clerk wants confirmed asks for a code by email, and goes through after it", async () => {
  const { clerk, service, email } = await signedIn();
  service.asksToConfirm = true;
  assert.ok((await clerk.addEmail("ada@work.test").catch((problem: unknown) => problem)) instanceof ConfirmFirst);
  assert.equal(await clerk.startConfirm(), email);
  await rejectsWith(clerk.confirm("000000"), "form_code_incorrect");
  await clerk.confirm(service.CODE);
  await clerk.addEmail("ada@work.test");
  assert.deepEqual((await clerk.account()).emails.map((one) => one.address), ["ada@acme.test", "ada@work.test"]);
  assert.deepEqual(service.asked.filter((asked) => asked.includes("/verify")).map((asked) => asked.replace(/sess_\d+/, "sess_N")), [
    "POST /client/sessions/sess_N/verify",
    "POST /client/sessions/sess_N/verify/prepare_first_factor",
    "POST /client/sessions/sess_N/verify/attempt_first_factor",
    "POST /client/sessions/sess_N/verify/attempt_first_factor",
  ]);
});
