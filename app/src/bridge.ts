// The program around the window, when the window is a page in a browser: a stand-in that a test
// serves next to the page (test/app-backend.ts). This is how a picture of the window is taken in
// headless Chrome, without the app. The app itself never uses it: there, tauri.ts is what the
// window asks.

import type { Backend } from "./backend.ts";

/** The stand-in for the run that the page's address names with ?backend=. */
export function bridgeBackend(run: string): Backend {
  const ask =
    (what: string) =>
    async (...args: unknown[]): Promise<never> => {
      const answer = await fetch(`/backend/${run}/${what}`, { method: "POST", body: JSON.stringify(args) });
      if (!answer.ok) throw new Error(await answer.text());
      return (await answer.json()) as never;
    };
  return {
    launch: ask("launch"),
    client: ask("client"),
    http: ask("http"),
    clerk: ask("clerk"),
    passkey: ask("passkey"),
    clerkForget: ask("clerkForget"),
    signInReturn: ask("signInReturn"),
    open: ask("open"),
    reveal: ask("reveal"),
    log: ask("log"),
    report: ask("report"),
    sendFeedback: ask("sendFeedback"),
    saveState: ask("saveState"),
    tray: ask("tray"),
    askForNotices: ask("askForNotices"),
    noticesOff: ask("noticesOff"),
    notify: ask("notify"),
    told: ask("told"),
    keepTold: ask("keepTold"),
    savedRelay: ask("savedRelay"),
    saveRelay: ask("saveRelay"),
    openNoticeSettings: ask("openNoticeSettings"),
    loginItemOff: ask("loginItemOff"),
    openLoginItems: ask("openLoginItems"),
    reopen: ask("reopen"),
    finish: ask("finish"),
    // Nothing reaches a page from outside it.
    listen: () => {},
  };
}
