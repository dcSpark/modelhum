import type { Backend, WindowProblem } from "./backend.ts";

/** The problem as the program around the window takes it, or null for a value that cannot be turned into text. */
function described(kind: WindowProblem["kind"], thrown: unknown): WindowProblem | null {
  try {
    if (thrown instanceof Error) return { kind, name: String(thrown.name), message: String(thrown.message), stack: String(thrown.stack ?? "") };
    return { kind, name: typeof thrown, message: String(thrown), stack: "" };
  } catch {
    return null;
  }
}

/**
 * Passes each problem that nothing in the window caught to the program around it. React 19 passes
 * an error in drawing to the window's `error` event when the root has no onUncaughtError:
 * https://react.dev/reference/react-dom/client/createRoot#parameters
 */
export function watchForProblems(backend: Backend, target: Window = window): void {
  const report = (kind: WindowProblem["kind"], thrown: unknown) => {
    const found = described(kind, thrown);
    if (found) void backend.report(found).catch(() => {});
  };
  target.addEventListener("error", (event) => report("error", event.error ?? event.message));
  target.addEventListener("unhandledrejection", (event) => report("rejection", event.reason));
}
