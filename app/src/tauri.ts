// The program around the window, in the app: the Rust side (src-tauri), asked through Tauri.
// Each method here is one command there, with the same name in snake case.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AppEvent, Backend } from "./backend.ts";

export const tauriBackend: Backend = {
  launch: () => invoke("launch"),
  client: (args, options = {}) => invoke("client", { args, input: options.input ?? null, onlyFiles: options.onlyFiles ?? false }),
  http: (request) => invoke("http", { request }),
  clerk: (request) => invoke("clerk", { request }),
  passkey: (request) => invoke("passkey", { request }),
  clerkForget: (publishableKey) => invoke("clerk_forget", { publishableKey }),
  signInReturn: () => invoke("sign_in_return"),
  open: (url) => invoke("open", { url }),
  reveal: (path) => invoke("reveal", { path }),
  log: (line) => invoke("log", { line }),
  report: (problem) => invoke("report", { problem }),
  sendFeedback: ({ message, email }) => invoke("send_feedback", { message, email }),
  saveState: (state) => invoke("save_state", { state }),
  tray: (shows) => invoke("tray", { shows }),
  askForNotices: () => invoke("ask_for_notices"),
  noticesOff: () => invoke("notices_off"),
  notify: (text, section) => invoke("notify", { text, section }),
  told: () => invoke("told"),
  keepTold: (ids) => invoke("keep_told", { ids }),
  savedRelay: () => invoke("saved_relay"),
  saveRelay: (relay) => invoke("save_relay", { relay }),
  openNoticeSettings: () => invoke("open_notice_settings"),
  loginItemOff: () => invoke("login_item_off"),
  openLoginItems: () => invoke("open_login_items"),
  reopen: () => invoke("reopen"),
  finish: (code, out, err) => invoke("finish", { code, out, err }),
  listen: (heard) =>
    void listen<AppEvent>("modelhum", (event) => heard(event.payload)).then(async () => {
      // What arrived before the window listened, as a click on a notification that opened the app.
      for (const event of await invoke<AppEvent[]>("listening")) heard(event);
    }),
};
