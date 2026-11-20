// What starts the Handoff app at login on Windows, which the other tests can only run on Windows.

import assert from "node:assert/strict";
import { test } from "node:test";
import { isWatcherCommandLine } from "../client/src/notices.ts";
import { windowsAppLine } from "../client/src/startup.ts";

test("the app's Run key line carries a HANDOFF_HOME of this shell, which the person's own environment may not have", () => {
  const app = ["C:\\Users\\Ana\\.handoff\\Handoff.exe", "--background"];
  assert.equal(windowsAppLine(app, undefined), "C:\\Users\\Ana\\.handoff\\Handoff.exe --background");
  assert.equal(
    windowsAppLine(["C:\\Program Files\\Handoff\\Handoff.exe", "--background"], "D:\\Handoff home"),
    'conhost.exe --headless cmd.exe /d /s /c "set "HANDOFF_HOME=D:\\Handoff home" && start "" "C:\\Program Files\\Handoff\\Handoff.exe" --background"',
  );
});

test("the watcher that is ended on Windows is one by its command line, as a pid that a stopped watcher left can be another program's by now", () => {
  assert.equal(isWatcherCommandLine('"C:\\Users\\Ana\\.handoff\\bin\\handoff.exe" watch'), true);
  assert.equal(isWatcherCommandLine("node C:\\src\\handoff\\client\\src\\handoff.ts watch"), true);
  assert.equal(isWatcherCommandLine('"C:\\Users\\Ana\\.handoff\\bin\\handoff.exe" watch install'), true);
  for (const other of ['"C:\\Windows\\notepad.exe"', '"C:\\Users\\Ana\\.handoff\\bin\\handoff.exe" inbox', "C:\\watch\\clock.exe", ""]) {
    assert.equal(isWatcherCommandLine(other), false, other);
  }
});
