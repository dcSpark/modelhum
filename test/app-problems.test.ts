import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { Backend, WindowProblem } from "../app/src/backend.ts";
import { watchForProblems } from "../app/src/problems.ts";
import { windowBuilt, windowServer, type WindowServer } from "./app-backend.ts";
import { eventually, findChrome, launch, type Browser } from "./browser.ts";
import { BIN, BIN_ARGS, relayAndMachines } from "./harness.ts";

const chrome = findChrome();
const skip = process.env.MODELHUM_TEST_RELAY ? "needs the tests' own relay" : chrome === null ? "no Chrome on this machine" : !windowBuilt() ? "the window is not built: (cd app && npm ci && npm run build)" : false;

let browser: Promise<Browser> | null = null;
let served: Promise<WindowServer> | null = null;
after(async () => {
  try {
    await (await browser)?.close();
  } finally {
    await (await served)?.close();
  }
});

const { machine } = relayAndMachines();
/** Finds the model behind the window from React's root, and opens Settings with a list of hooks that is not a list. */
const BREAK_SETTINGS = `(() => {
  const root = document.getElementById("root");
  let fiber = root[Object.keys(root).find((key) => key.startsWith("__reactContainer$"))];
  while (fiber && typeof fiber.memoizedProps?.value?.set !== "function") fiber = fiber.child;
  fiber.memoizedProps.value.set({ onboarding: false, section: "settings", status: { menu: { atLogin: false }, hooks: "not a list" } });
})()`;

test("a throw, a promise that nothing waits for, and an error in drawing reach the app with their name, message and stack", { skip }, async (t) => {
  const problems: WindowProblem[] = [];
  browser ??= launch(chrome!);
  served ??= windowServer();
  const env = machine("ana").env({ MODELHUM_BIN: [BIN, ...BIN_ARGS].join("\n") });
  const page = await (await browser).open((await served).page(env, "settings", null, { problems }), { width: 1040, height: 680 });
  await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "the window", 60_000);

  await page.run(`setTimeout(() => { throw new TypeError("could not read /Users/ana/plan.md for ana@acme.test"); }, 0)`);
  await eventually(async () => problems.length === 1, "the throw");
  await page.run(`void Promise.reject(new RangeError("no channel for ana@acme.test"))`);
  await eventually(async () => problems.length === 2, "the promise");
  await page.run(BREAK_SETTINGS);
  await eventually(async () => problems.length === 3, "the error in drawing");
  await page.close();

  const [thrown, rejected, drawing] = problems;
  assert.deepEqual({ ...thrown!, stack: "" }, { kind: "error", name: "TypeError", message: "could not read /Users/ana/plan.md for ana@acme.test", stack: "" });
  assert.match(thrown!.stack, /^TypeError: could not read \/Users\/ana\/plan\.md for ana@acme\.test\n {4}at /);
  assert.deepEqual({ ...rejected!, stack: "" }, { kind: "rejection", name: "RangeError", message: "no channel for ana@acme.test", stack: "" });
  assert.match(rejected!.stack, /^RangeError: no channel for ana@acme\.test\n {4}at /);
  assert.equal(drawing!.kind, "error");
  assert.equal(drawing!.name, "TypeError");
  assert.match(drawing!.stack, /\n {4}at Settings \(http:\/\/127\.0\.0\.1:\d+\/index-[a-z0-9]+\.js:\d+:\d+\)/, "a frame names the view that failed");
  t.diagnostic(`an error in drawing, as headless Chrome writes its stack:\n${drawing!.stack}`);
});

test("a problem whose value is not an Error reaches the app as text, and one that cannot become text is left out", async () => {
  const reported: WindowProblem[] = [];
  const target = new EventTarget();
  watchForProblems({ report: async (problem: WindowProblem) => void reported.push(problem) } as unknown as Backend, target as unknown as Window);
  const event = (type: string, fields: Record<string, unknown>) => Object.assign(new Event(type), fields);
  target.dispatchEvent(event("unhandledrejection", { reason: "the relay said no" }));
  target.dispatchEvent(event("error", { error: null, message: "Script error." }));
  target.dispatchEvent(event("unhandledrejection", { reason: { toString: () => assert.fail("not text") } }));
  assert.deepEqual(reported, [
    { kind: "rejection", name: "string", message: "the relay said no", stack: "" },
    { kind: "error", name: "string", message: "Script error.", stack: "" },
  ]);
});
