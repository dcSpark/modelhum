// What starts the Modelhum app at login on Windows, which the other tests can only run on Windows.

import assert from "node:assert/strict";
import { test } from "node:test";
import { isWatcherCommandLine } from "../client/src/notices.ts";
import { windowsAppLine } from "../client/src/startup.ts";

test("the app's Run key line carries a MODELHUM_HOME of this shell, which the person's own environment may not have", () => {
  const app = ["C:\\Users\\Ana\\.modelhum\\Modelhum.exe", "--background"];
  assert.equal(windowsAppLine(app, undefined), "C:\\Users\\Ana\\.modelhum\\Modelhum.exe --background");
  assert.equal(
    windowsAppLine(["C:\\Program Files\\Modelhum\\Modelhum.exe", "--background"], "D:\\Modelhum home"),
    'conhost.exe --headless cmd.exe /d /s /c "set "MODELHUM_HOME=D:\\Modelhum home" && start "" "C:\\Program Files\\Modelhum\\Modelhum.exe" --background"',
  );
});

test("the watcher that is ended on Windows is one by its command line, as a pid that a stopped watcher left can be another program's by now", () => {
  assert.equal(isWatcherCommandLine('"C:\\Users\\Ana\\.modelhum\\bin\\modelhum.exe" watch'), true);
  assert.equal(isWatcherCommandLine("node C:\\src\\modelhum\\client\\src\\modelhum.ts watch"), true);
  assert.equal(isWatcherCommandLine('"C:\\Users\\Ana\\.modelhum\\bin\\modelhum.exe" watch install'), true);
  for (const other of ['"C:\\Windows\\notepad.exe"', '"C:\\Users\\Ana\\.modelhum\\bin\\modelhum.exe" inbox', "C:\\watch\\clock.exe", ""]) {
    assert.equal(isWatcherCommandLine(other), false, other);
  }
});
