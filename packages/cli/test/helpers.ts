import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromB64, responseKeyId, toB64Url } from "@handoff/protocol";
import { SoftAuthenticator } from "@handoff/protocol/testing";
import { openDb } from "../../relay/src/db.ts";
import { createRelay } from "../../relay/src/relay.ts";
import type { Mail } from "../../relay/src/mail.ts";

const CLI = new URL("../src/main.ts", import.meta.url).pathname;
const DEV_KEY = JSON.parse(readFileSync(new URL("../../relay/dev-relay-key.json", import.meta.url), "utf8")) as { publicKey: string; secretKey: string };

export async function startDevRelay() {
  const db = openDb(":memory:");
  const mail: Mail[] = [];
  const publicKey = fromB64(DEV_KEY.publicKey);
  const { server } = createRelay({ db, key: { id: responseKeyId(publicKey), publicKey, secretKey: fromB64(DEV_KEY.secretKey) }, mail: (m) => mail.push(m), maxWaitMs: 1000 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, db, mail, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

export type Relay = Awaited<ReturnType<typeof startDevRelay>>;

export interface Result {
  code: number;
  out: string;
}

// A simulated machine: its own HOME, and an `open`/`xdg-open` on PATH that records page URLs.
export class Machine {
  readonly home: string;
  readonly queue: string;
  readonly auth = new SoftAuthenticator();
  private seen = 0;
  private readonly relay: Relay;
  readonly email: string;

  constructor(relay: Relay, email: string) {
    this.relay = relay;
    this.email = email;
    this.home = mkdtempSync(join(tmpdir(), "handoff-"));
    const bin = join(this.home, "bin");
    mkdirSync(bin);
    this.queue = join(this.home, "open-queue");
    for (const name of ["open", "xdg-open"]) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "$1" >> "${this.queue}"\n`);
      chmodSync(join(bin, name), 0o755);
    }
  }

  run(args: string[], input?: string): Promise<Result> {
    return new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [CLI, ...args],
        { env: { PATH: `${join(this.home, "bin")}:${process.env.PATH}`, HOME: this.home, HANDOFF_RELAY_URL: this.relay.url }, timeout: 30_000 },
        (err, stdout, stderr) => resolve({ code: err ? ((err as { code?: number }).code ?? 99) : 0, out: stdout + stderr }),
      );
      if (input !== undefined) child.stdin!.end(input);
    });
  }

  async nextPage(timeoutMs = 10_000): Promise<{ url: string; html: string; data: Record<string, string>; kind: string }> {
    const start = Date.now();
    for (;;) {
      const lines = existsSync(this.queue) ? readFileSync(this.queue, "utf8").trim().split("\n").filter(Boolean) : [];
      if (lines.length > this.seen) {
        const url = lines[this.seen++]!;
        const html = await (await fetch(url)).text();
        const data = JSON.parse(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)![1]!) as Record<string, string>;
        const kind = /data-handoff-page="(\w+)"/.exec(html)![1]!;
        return { url, html, data, kind };
      }
      if (Date.now() - start > timeoutMs) throw new Error(`no page opened for ${this.email}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  private post(url: string, path: string, body: unknown, origin = new URL(url).origin) {
    return fetch(new URL(path, url), { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<{ status: string }>);
  }

  async signin(): Promise<string> {
    const page = await this.nextPage();
    if (page.kind !== "signin") throw new Error(`expected signin, got ${page.kind}`);
    const code = [...this.relay.mail].reverse().find((m) => m.to === this.email && m.code)!.code!;
    const origin = new URL(page.url).origin;
    const c = this.auth.create(Buffer.from(page.data.challenge!, "base64url"), { origin });
    const res = await this.post(page.url, "/enroll", { code, rawId: this.auth.id.slice(3), spki: this.auth.publicKey.spki, alg: -7, ...c });
    return res.status;
  }

  async approve(opts: { expectKind?: string; mustContain?: string[]; decision?: "approve" | "refuse" } = {}): Promise<{ status: string; html: string }> {
    const page = await this.nextPage();
    if (page.kind !== (opts.expectKind ?? "approve")) throw new Error(`expected ${opts.expectKind ?? "approve"}, got ${page.kind}`);
    for (const s of opts.mustContain ?? []) if (!page.html.includes(s)) throw new Error(`page lacks ${s}`);
    if (opts.decision === "refuse") return { status: (await this.post(page.url, "/refuse", {})).status, html: page.html };
    const origin = new URL(page.url).origin;
    const assertion = this.auth.get(Buffer.from(page.data.challenge!, "base64url"), { origin });
    if (page.data.credentialId !== toB64Url(Buffer.from(this.auth.id.slice(3), "base64url"))) throw new Error("page asks for another credential");
    return { status: (await this.post(page.url, "/assertion", assertion)).status, html: page.html };
  }

  async setup(): Promise<void> {
    const first = await this.run(["setup", "--email", this.email, "--agree-install"]);
    if (first.code !== 4) throw new Error(`setup: ${first.out}`);
    const status = await this.signin();
    if (status !== "done") throw new Error(`signin: ${status}`);
    const again = await this.run(["setup"]);
    if (again.code !== 0) throw new Error(`setup again: ${again.out}`);
  }

  keyFile() {
    return JSON.parse(readFileSync(join(this.home, ".handoff/keys.json"), "utf8")) as Record<string, string>;
  }
}

export async function connect(a: Machine, b: Machine) {
  const req = await a.run(["contacts", "add", b.email]);
  if (req.code !== 4) throw new Error(`contacts add: ${req.out}`);
  if ((await a.approve()).status !== "done") throw new Error("request approval failed");
  const list = await b.run(["contacts", "requests"]);
  const id = /incoming (req_[0-9A-Z]{26})/.exec(list.out)![1]!;
  const acc = await b.run(["contacts", "accept", id]);
  if (acc.code !== 4) throw new Error(`accept: ${acc.out}`);
  if ((await b.approve()).status !== "done") throw new Error("accept approval failed");
  await a.run(["contacts"]);
}

export async function sendBriefing(a: Machine, to: Machine, title: string, body: string) {
  const d = await a.run(["draft", "--to", to.email, "--kind", "briefing", "--title", title, "--file", "-"], body);
  const draft = /(drf_[0-9A-Z]{26})/.exec(d.out)?.[1];
  if (!draft) return { draft: undefined, out: d.out, code: d.code };
  const s = await a.run(["send", draft]);
  if (s.code !== 4) throw new Error(`send: ${s.out}`);
  const page = await a.approve({ mustContain: [to.email] });
  const st = await a.run(["status", draft]);
  return { draft, out: st.out, code: st.code, page };
}
