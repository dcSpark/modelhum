// What starts the Handoff app at login on Windows, which the other tests can only run on Windows.

import assert from "node:assert/strict";
import { test } from "node:test";
import { windowsAppLine } from "../client/src/startup.ts";

test("the app's Run key line carries a HANDOFF_HOME of this shell, which the person's own environment may not have", () => {
  const app = ["C:\\Users\\Ana\\.handoff\\Handoff.exe", "--background"];
  assert.equal(windowsAppLine(app, undefined), "C:\\Users\\Ana\\.handoff\\Handoff.exe --background");
  assert.equal(
    windowsAppLine(["C:\\Program Files\\Handoff\\Handoff.exe", "--background"], "D:\\Handoff home"),
    'conhost.exe --headless cmd.exe /d /s /c "set "HANDOFF_HOME=D:\\Handoff home" && start "" "C:\\Program Files\\Handoff\\Handoff.exe" --background"',
  );
});
