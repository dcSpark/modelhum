// Where the window starts. It finds the program around it, starts the model, and draws.
//
//   in the app           the Rust side, through Tauri
//   in a browser, ?backend=<run>
//                        a test's stand-in, for a picture of the window (bridge.ts)
//
// A run with --do does one action, has what the app then knows printed, and ends. A run for a
// picture does its action, if it has one, and leaves what the app then knows where the test
// that takes the picture reads it. Every run says on the page when it has started, so that a
// picture is taken of a window that is ready.

import { createRoot } from "react-dom/client";
import { followAppearance } from "./appearance.ts";
import type { Backend } from "./backend.ts";
import { bridgeBackend } from "./bridge.ts";
import { AppModel } from "./model.ts";
import { ending, perform, seen } from "./perform.ts";
import { watchForProblems } from "./problems.ts";
import { tauriBackend } from "./tauri.ts";
import { ModelProvider } from "./ui.tsx";
import { Root } from "./views.tsx";
import "./theme.css";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    /** What a run for a picture ended with: the action's exit code, and what the app then knows. */
    __modelhum?: { code: number; err: string; seen: Record<string, unknown> };
  }
}

function backend(): Backend {
  if (window.__TAURI_INTERNALS__ !== undefined) return tauriBackend;
  const run = new URLSearchParams(location.search).get("backend");
  if (run === null) throw new Error("This page is the Modelhum app's window. It is opened by the app.");
  return bridgeBackend(run);
}

/** Starts the window. A function of its own, because an older web view does not wait at the top of a file. */
async function start(): Promise<void> {
  followAppearance();
  const around = backend();
  watchForProblems(around);
  // Known before the first drawing, because only macOS draws the window's buttons over the content.
  document.documentElement.dataset.platform = (await around.launch()).platform;
  const model = new AppModel(around);
  createRoot(document.getElementById("root")!).render(
    <ModelProvider value={model}>
      <Root />
    </ModelProvider>,
  );

  await model.start();
  const { mode, action } = model.launch;
  if (mode === "do" || mode === "picture") {
    const done = action ? await perform(model, action[0] ?? "", action.slice(1)) : { code: 0, err: "" };
    if (mode === "do") {
      const { code, out, err } = ending(model, done);
      await around.finish(code, out, err);
    } else {
      window.__modelhum = { ...done, seen: seen(model) };
    }
  }
  document.documentElement.dataset.ready = "1";
}

void start();
