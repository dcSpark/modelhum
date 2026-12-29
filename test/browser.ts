import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signedIn } from "./fake-clerk.ts";
import { sleep, until } from "./harness.ts";

export function findChrome(): string | null {
  if (process.env.MODELHUM_CHROME) return process.env.MODELHUM_CHROME;
  const candidates =
    process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : process.platform === "win32"
        ? [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter((folder) => folder !== undefined).map((folder) => join(folder, "Google", "Chrome", "Application", "chrome.exe"))
        : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return candidates.find((file) => existsSync(file)) ?? null;
}

export async function eventually<T>(check: () => Promise<T>, what: string, timeoutMs = 10_000): Promise<T> {
  for (const deadline = Date.now() + timeoutMs; ; await sleep(50)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
  }
}

export const shown = (selector: string) => `(() => { const node = document.querySelector(${JSON.stringify(selector)}); return node !== null && !node.hidden && node.offsetParent !== null; })()`;
export const text = (selector: string) => `document.querySelector(${JSON.stringify(selector)}).textContent`;

export interface Page {
  run<T>(expression: string): Promise<T>;
  call<A extends unknown[], T>(fn: (...args: A) => T, ...args: A): Promise<T>;
  picture(name: string): Promise<void>;
  /** A picture of what the page shows now, as a PNG. */
  shot(): Promise<Buffer>;
  close(): Promise<void>;
  problems: string[];
}

export interface Browser {
  /** Opens a page. With a size, the page is that large, as a window of that size would be, and its pictures are twice as fine. */
  open(url: string, size?: { width: number; height: number }): Promise<Page>;
  close(): Promise<void>;
}

export async function launch(program: string): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), "modelhum-chrome-"));
  const quiet = ["--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-extensions", "--disable-default-apps", "--no-first-run", "--no-default-browser-check"];
  // Linux runners often cannot give Chrome its sandbox. The pages and scripts it loads here are the tests' own.
  const sandbox = process.platform === "linux" ? ["--no-sandbox"] : [];
  // Chrome keeps the key to its saved cookies in the system's keychain. Under a test's HOME there
  // is none, and macOS asks the person on their screen to make one.
  const keychain = ["--use-mock-keychain", "--password-store=basic"];
  // Chrome hides a page when another one opens, and gives a hidden page little processor time, so a test with two pages could take minutes on a busy machine.
  // https://github.com/GoogleChrome/chrome-launcher/blob/main/docs/chrome-flags-for-tools.md
  const hidden = ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"];
  const child = spawn(program, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, ...quiet, ...hidden, ...keychain, ...sandbox, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  child.stderr!.setEncoding("utf8").on("data", (d) => (said += d));
  const address = await until(() => /DevTools listening on (ws:\/\/\S+)/.exec(said)?.[1], "Chrome's DevTools address", 30_000);
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  type Message = { id?: number; method?: string; sessionId?: string; params?: Record<string, any>; result?: Record<string, any>; error?: { message: string } };
  let next = 1;
  const waits = new Map<number, { answer(message: Message): void; limit: NodeJS.Timeout }>();
  const events: ((message: Message) => void)[] = [];
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as Message;
    if (message.id !== undefined) waits.get(message.id)?.answer(message);
    else for (const listen of events) listen(message);
  };
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<Record<string, any>>((resolve, reject) => {
      const id = next++;
      const limit = setTimeout(() => reject(new Error(`${method}: Chrome gave no answer in 60 seconds`)), 60_000);
      const answer = (message: Message) => {
        clearTimeout(limit);
        waits.delete(id);
        if (message.error) reject(new Error(`${method}: ${message.error.message}`));
        else resolve(message.result ?? {});
      };
      waits.set(id, { answer, limit });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  return {
    async open(url: string, size?: { width: number; height: number }): Promise<Page> {
      const { targetId } = await send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      const problems: string[] = [];
      events.push((message) => {
        if (message.sessionId !== sessionId) return;
        const p = message.params ?? {};
        if (message.method === "Runtime.exceptionThrown") problems.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
        if (message.method === "Runtime.consoleAPICalled" && p.type === "error") problems.push(p.args.map((a: { value?: unknown; description?: string }) => a.value ?? a.description).join(" "));
        if (message.method === "Log.entryAdded" && p.entry.level === "error") problems.push(`${p.entry.text}${p.entry.url ? ` (${p.entry.url})` : ""}`);
      });
      for (const domain of ["Runtime", "Log", "Page"]) await send(`${domain}.enable`, {}, sessionId);
      if (size) await send("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 2, mobile: false }, sessionId);
      await send("Page.navigate", { url }, sessionId);
      // Chrome draws no hidden page, and on Linux a picture of one can wait for minutes.
      const capture = async (params: object) => {
        await send("Page.bringToFront", {}, sessionId);
        const { data } = await send("Page.captureScreenshot", { format: "png", ...params }, sessionId);
        return Buffer.from(data as string, "base64");
      };
      return {
        problems,
        async run<T>(expression: string): Promise<T> {
          const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
          if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
          return result!.value as T;
        },
        async call<A extends unknown[], T>(fn: (...args: A) => T, ...args: A): Promise<T> {
          const { result: page } = await send("Runtime.evaluate", { expression: "globalThis" }, sessionId);
          try {
            const { result, exceptionDetails } = await send("Runtime.callFunctionOn", {
              objectId: page.objectId, functionDeclaration: fn.toString(), arguments: args.map((value) => ({ value })),
              awaitPromise: true, returnByValue: true,
            }, sessionId);
            if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
            return result!.value as T;
          } finally {
            await send("Runtime.releaseObject", { objectId: page.objectId }, sessionId);
          }
        },
        async picture(name: string) {
          if (!process.env.MODELHUM_SCREENSHOTS) return;
          mkdirSync(process.env.MODELHUM_SCREENSHOTS, { recursive: true });
          const { cssContentSize: size } = await send("Page.getLayoutMetrics", {}, sessionId);
          const clip = { x: 0, y: 0, width: size!.width, height: size!.height, scale: 1 };
          writeFileSync(join(process.env.MODELHUM_SCREENSHOTS, `${name}.png`), await capture({ captureBeyondViewport: true, clip }));
        },
        shot: () => capture({}),
        async close() {
          await send("Target.closeTarget", { targetId });
        },
      };
    },
    async close() {
      socket.close();
      for (const { limit } of waits.values()) clearTimeout(limit);
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await gone;
      // Chrome's helpers can still be writing to the profile for a moment after it ends.
      rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}

// Clerk's script on the relay's page, and the sign-in page that Clerk hosts, at another address. A
// cookie says that the person signed in there: a browser sends a cookie to each port of a host.
const STAND_IN = `(() => {
  const at = new URL(document.currentScript.src).origin;
  const tabs = new BroadcastChannel("stand-in");
  let signInPage = "";
  const clerk = {
    user: null,
    session: null,
    async load() {
      signInPage = await (await fetch(at + "/sign-in-page")).text();
      if (!document.cookie.includes("stand-in-signed-in")) return;
      clerk.user = { id: "user_stand_in", primaryEmailAddress: { emailAddress: await (await fetch(at + "/email")).text() } };
      clerk.session = { getToken: async () => (await fetch(at + "/token")).text() };
    },
    addListener(listener) {
      tabs.addEventListener("message", () => {
        clerk.user = null;
        clerk.session = null;
        listener();
      });
    },
    buildSignInUrl() { return signInPage + "#/?redirect_url=" + encodeURIComponent(location.href); },
    async redirectToSignIn() { location.assign(clerk.buildSignInUrl()); },
    async signOut() {
      document.cookie = "stand-in-signed-in=; path=/; max-age=0";
      clerk.user = null;
      clerk.session = null;
      tabs.postMessage("signed out");
    },
  };
  window.Clerk = clerk;
})();`;

const SIGN_IN_PAGE = `<!doctype html><link rel="icon" href="data:,"><button id="stand-in-sign-in">Sign in</button><script>
document.querySelector("button").addEventListener("click", () => {
  document.cookie = "stand-in-signed-in=yes; path=/";
  location.assign(new URLSearchParams(location.hash.slice(3)).get("redirect_url"));
});
</script>`;

/** Signs the person in from the relay's page, which sends them to Clerk's sign-in page and gets them back. */
export async function signIn(page: Page): Promise<void> {
  for (const [button, what] of [["#sign-in", "the button that signs in"], ["#stand-in-sign-in", "Clerk's sign-in page"]] as const) {
    await eventually(() => page.run<boolean>(shown(button)).catch(() => false), what);
    await page.run(`document.querySelector("${button}").click()`);
  }
}

/** Without its settings, Clerk's script still starts, and takes the page that it is on for the sign-in page. */
export async function standInClerk(port = 0, { settings = true } = {}): Promise<{ url: string; as(email: string, name: string): void; close(): Promise<void> }> {
  let person = { email: "", name: "" };
  const server = createServer((request, response) => {
    const headers = { "access-control-allow-origin": "*", "cache-control": "no-store" };
    if (request.url === "/npm/@clerk/clerk-js@6/dist/clerk.browser.js") return response.writeHead(200, { ...headers, "content-type": "text/javascript" }).end(STAND_IN);
    if (request.url === "/sign-in") return response.writeHead(200, { ...headers, "content-type": "text/html" }).end(SIGN_IN_PAGE);
    if (request.url === "/sign-in-page") return response.writeHead(200, { ...headers, "content-type": "text/plain" }).end(settings ? `${url}/sign-in` : "");
    if (request.url === "/email") return response.writeHead(200, { ...headers, "content-type": "text/plain" }).end(person.email);
    if (request.url === "/token") return response.writeHead(200, { ...headers, "content-type": "text/plain" }).end(signedIn(Date.now, person.email, { iss: url, name: person.name }));
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    as: (email, name) => void (person = { email, name }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
