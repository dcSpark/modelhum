// What the window asks of the program around it. In the app that is the Rust side
// (src-tauri), reached through tauri.ts. The tests stand in for it: test/app-backend.ts runs the
// same model in Node, and serves this interface to a page in headless Chrome through bridge.ts.
//
// The window itself only draws. Running the modelhum client, asking the relay, keeping the
// person's sign-in, the tray, notifications and files are all behind this.

export type Platform = "macos" | "windows" | "linux";

/** How the app was started. */
export interface Launch {
  /** The app's version, which the build puts in. "dev" for a build from the source. */
  version: string;
  /** The relay the app was built for. The person's sign-in is used only there. */
  builtInRelay: string;
  platform: Platform;
  /**
   * window: opened by a person. background: started at login, in the tray only. do: one action
   * for a test, with what the app then knows printed. picture: drawn for a picture, in a browser
   * without a window.
   */
  mode: "window" | "background" | "do" | "picture";
  /** The section to open on, from --section. */
  section: string | null;
  /** The action after --do, and its values. */
  action: string[] | null;
  /** MODELHUM_RELAY, which stands in for the relay this computer uses. */
  relay: string | null;
  /** MODELHUM_APP_PERSON_TOKEN: a token given from outside, which is how the tests stand in for a signed-in person. */
  personToken: string | null;
  /**
   * Whether the feedback form has an address to send to: the one that the build put in, or a
   * local ingest that MODELHUM_SENTRY_DSN names. A run with --do takes only a local ingest.
   */
  canSendFeedback: boolean;
  /** Whether this system can use a passkey in this app: Windows, and a macOS build that Apple lets use Clerk's domain. */
  canUsePasskeys: boolean;
}

export interface Output {
  code: number;
  out: string;
  err: string;
  /** False when there was no client to run. */
  launched: boolean;
}

export interface HttpAnswer {
  status: number;
  body: string;
}

/** The dot before a channel in the tray's menu, for how it stands, as Channels marks it. */
export type TrayDot = "active" | "waiting" | "idle";

/** A row of the tray's menu. One with an id is a button, whose click comes back as a "menu" event. One without only informs. */
export interface TrayRow {
  id: string | null;
  text: string;
  dot?: TrayDot;
}

/**
 * What the tray shows. `title` is the number next to the icon, which macOS has room for, or "".
 * `tooltip` says the same in words, for the systems that show no title. `groups` are the menu's
 * groups between Open Modelhum and its own actions, each after a separator: who is signed in, and
 * what waits for the person. `app` are the rows above Quit Modelhum: the version and the update.
 * `atLogin` ticks Open at Login.
 */
export interface Tray {
  title: string;
  tooltip: string;
  groups: TrayRow[][];
  app: TrayRow[];
  atLogin: boolean;
}

/** Something that reaches the window from outside it. */
export type AppEvent =
  /** A notification was clicked, or the app was asked for a section. */
  | { kind: "show"; section: string }
  /** What the client keeps on this computer changed. */
  | { kind: "changed" }
  /** The window came to the front. */
  | { kind: "focused" }
  /** A row of the tray's menu was clicked, by its id. */
  | { kind: "menu"; id: string }
  /** A sign-in service came back to the app, with the address it came back on. */
  | { kind: "callback"; url: string };

/**
 * A problem in the window that nothing there caught: an error, also one in drawing, which React
 * passes to the window's `error` event, or a promise that failed with nothing waiting for it.
 */
export interface WindowProblem {
  kind: "error" | "rejection";
  name: string;
  message: string;
  stack: string;
}

export interface Backend {
  launch(): Promise<Launch>;
  /** Runs the modelhum client on this computer. With onlyFiles, a service is written or removed and not started or stopped. */
  client(args: string[], options?: { input?: string; onlyFiles?: boolean }): Promise<Output>;
  /** A request to the relay. */
  http(request: { method: string; url: string; headers: Record<string, string>; body?: string }): Promise<HttpAnswer>;
  /**
   * A request to Clerk's Frontend API, as a native app makes it. The program around the window
   * adds the token that says which client this is, and keeps the one that comes back, in the
   * system's keychain. The window never holds it.
   */
  clerk(request: { publishableKey: string; method: string; path: string; query?: Record<string, string>; form?: Record<string, string> }): Promise<HttpAnswer>;
  /**
   * Has the system sign with a passkey ("get") or make one ("create"), in its own dialog.
   * `options` is the request as Clerk wrote it, and the answer is the credential as Clerk reads
   * it. Null when the person closed the dialog.
   */
  passkey(request: { publishableKey: string; ceremony: "get" | "create"; options: string }): Promise<string | null>;
  /** Forgets the token that says which client this is, when the person signs out. */
  clerkForget(publishableKey: string): Promise<void>;
  /** Where Google or GitHub sends the browser back to: an address on this computer that the program listens at, or null when it cannot listen. */
  signInReturn(): Promise<string | null>;
  /** Opens an address in the person's browser. Under test it is written to MODELHUM_OPEN_FILE instead. */
  open(url: string): Promise<void>;
  /** Shows a file in the system's file manager. */
  reveal(path: string): Promise<void>;
  /** Writes a line to app.log. */
  log(line: string): Promise<void>;
  /** Writes the problem to app.log, and sends it to Sentry when the app has an address and analytics is on. */
  report(problem: WindowProblem): Promise<void>;
  /**
   * Sends what the person wrote in the feedback form to Modelhum's makers through Sentry, also with
   * analytics off: the message as typed, the reply address unless it is empty, the app's version
   * and the operating system. When it is not sent, fails with what the person can do.
   */
  sendFeedback(feedback: { message: string; email: string }): Promise<void>;
  /** Writes app-state.json: what the app last knew. */
  saveState(state: Record<string, unknown>): Promise<void>;
  /** Sets what the tray shows. */
  tray(shows: Tray): Promise<void>;
  /** Has the system ask the person whether Modelhum may show notifications, if it has not asked yet. */
  askForNotices(): Promise<void>;
  /** Whether the person switched Modelhum's notifications off in the system's settings. */
  noticesOff(): Promise<boolean>;
  /** Opens the system's settings where Modelhum's notifications are switched on and off. */
  openNoticeSettings(): Promise<void>;
  /**
   * Shows a notification of the app's own, such as for a computer that asks to join, whose click
   * opens the window on `section`. Under test it is written to MODELHUM_NOTIFY_LOG instead. Says
   * whether it was handed over, or left out because the person switched Modelhum's notifications
   * off, which is theirs to decide.
   */
  notify(text: string, section: string): Promise<boolean>;
  /** The ids that a notification of the app's own told the person about, kept in Modelhum's folder, so that each is told once. */
  told(): Promise<string[]>;
  keepTold(ids: string[]): Promise<void>;
  /** A custom self-hosted relay URL saved by the app, or null when using the built-in default relay. */
  savedRelay(): Promise<string | null>;
  saveRelay(relay: string | null): Promise<void>;
  /** Modelhum is set to open at login, and macOS keeps it from doing so until the person allows it in Login Items. Elsewhere false. */
  loginItemOff(): Promise<boolean>;
  /** Opens Login Items in System Settings, on macOS. */
  openLoginItems(): Promise<void>;
  /** After an update: starts the app that was installed, and ends this one. */
  reopen(): Promise<void>;
  /** Ends a run that did one action: prints `out` and `err`, and exits with `code`. */
  finish(code: number, out: string, err: string): Promise<void>;
  /** Hears what reaches the window from outside it. */
  listen(heard: (event: AppEvent) => void): void;
}
