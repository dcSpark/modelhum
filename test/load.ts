import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { KEY_BYTES, keyHash, LIMITS, SEALED_BYTES } from "../relay/src/core.ts";

export type Mode = "healthz" | "unknown-token" | "send" | "cycle";

export interface LoadOptions {
  relay: string;
  mode: Mode;
  ratesPerSecond: number[];
  seconds: number;
  textBytes?: number;
  joinCode?: string;
  maxInflight?: number;
  relayWithPeople?: boolean;
  /** Who a message goes to: the sender's own agent, or the agent of another account that is a contact. */
  between?: "self" | "contacts";
  report?: (step: Step) => void;
  /** Gets the accounts that were made, each with the token of its agent, before the first step. */
  made?: (accounts: { email: string; address: string; token: string }[]) => void;
}

export interface Step {
  rate: number;
  sent: number;
  skipped: number;
  ok: number;
  failed: number;
  okPerSecondWhileSending: number;
  p50: number | null;
  p90: number | null;
  p99: number | null;
  max: number | null;
  drainSeconds: number;
  clientStallMs: number;
  /** Requests that Cloudflare refused before it processed them, and that were sent again once. */
  sentAgain: number;
  statuses: Record<string, number>;
  firstUnexpectedAnswers: Record<string, string>;
}

interface Answer {
  status: number;
  ms: number;
  text: string;
}

type Call = (method: string, path: string, headers: Record<string, string>, body: string | null) => Promise<Answer>;

interface Account {
  headers: Record<string, string>;
  email: string;
  address: string;
  box: string;
  left: number;
  reader?: Account;
}

const PROTOCOL = { "modelhum-protocol": "5" };
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const ulid = (): string => Array.from(randomBytes(26), (b) => CROCKFORD[b & 31]).join("");
export const b64 = (bytes: number): string => randomBytes(bytes).toString("base64url");
const at = (): string => `${new Date().toISOString().slice(0, 19)}Z`;

export function messageBody(from: string, to: string, toBox: string, text: string, re: string | null = null, thread = `thr_${ulid()}`): { id: string; thread: string; json: string } {
  const id = `msg_${ulid()}`;
  const json = JSON.stringify({
    sealed: { v: 4, nonce: b64(SEALED_BYTES.nonce), text, keyTo: b64(SEALED_BYTES.key), keyFrom: b64(SEALED_BYTES.key), signature: b64(SEALED_BYTES.signature) },
    envelope: { id, thread, from, to, toBox: keyHash(toBox), re, at: at() },
  });
  return { id, thread, json };
}

export function keysBody(): { box: string; json: string } {
  const keys = { sign: b64(KEY_BYTES.sign), box: b64(KEY_BYTES.box) };
  return { box: keys.box, json: JSON.stringify({ keys, statement: { at: at(), signature: b64(SEALED_BYTES.signature) } }) };
}

let refusedStreams = 0;
const REQUEST_TIMEOUT_MS = 30_000;
const SENDS_PER_ACCOUNT = LIMITS.perDay.messages;

function client(base: URL): { call: Call; close: () => void } {
  if (base.protocol !== "https:") {
    const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity, maxFreeSockets: 8192 });
    const call: Call = (method, path, headers, body) =>
      new Promise((resolve) => {
        const started = performance.now();
        const finish = (status: number, text: string) => resolve({ status, ms: performance.now() - started, text });
        const request = http.request(
          {
            hostname: base.hostname, port: base.port, path, method, agent, timeout: REQUEST_TIMEOUT_MS,
            headers: { ...headers, ...(body === null ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(body) }) },
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () => finish(response.statusCode ?? 0, Buffer.concat(chunks).toString("utf8")));
            response.on("error", (e: NodeJS.ErrnoException) => finish(0, e.code ?? e.message));
          },
        );
        request.on("timeout", () => request.destroy(new Error("timeout")));
        request.on("error", (e: NodeJS.ErrnoException) => finish(0, e.code ?? e.message));
        request.end(body ?? undefined);
      });
    return { call, close: () => agent.destroy() };
  }

  const SESSIONS = 32;
  // HTTP/2 starts a connection and each of its streams with a receive window of 65,535 bytes.
  // SETTINGS changes the window of new streams only. The connection's window grows only by WINDOW_UPDATE (RFC 9113, section 6.9.2).
  const RECEIVE_WINDOW = 64 * 1024 * 1024;
  interface Session {
    link: http2.ClientHttp2Session;
    open: number;
    gone: boolean;
  }
  const sessions: Session[] = [];
  const pick = (): Session => {
    let best: Session | null = null;
    for (const s of sessions) if (!s.gone && !s.link.closed && !s.link.destroyed && (best === null || s.open < best.open)) best = s;
    if (best !== null && (best.open < (best.link.remoteSettings.maxConcurrentStreams ?? 100) || sessions.length >= SESSIONS)) return best;
    const link = http2.connect(base.origin, { settings: { initialWindowSize: RECEIVE_WINDOW } });
    link.on("connect", () => link.setLocalWindowSize(RECEIVE_WINDOW));
    const made: Session = { link, open: 0, gone: false };
    const drop = () => {
      made.gone = true;
      const index = sessions.indexOf(made);
      if (index >= 0) sessions.splice(index, 1);
    };
    made.link.on("error", drop);
    made.link.on("goaway", drop);
    made.link.on("close", drop);
    sessions.push(made);
    return made;
  };
  // RFC 9113, section 8.7: a stream that the server refused with REFUSED_STREAM was not
  // processed, so it may be sent again. Cloudflare refuses streams while it closes a connection.
  const once = (method: string, path: string, headers: Record<string, string>, body: string | null, timeoutMs: number): Promise<Answer & { refused?: true }> =>
    new Promise((resolve) => {
      const started = performance.now();
      const session = pick();
      session.open++;
      let settled = false;
      const finish = (status: number, text: string) => {
        if (settled) return;
        settled = true;
        session.open--;
        resolve({ status, ms: performance.now() - started, text });
      };
      let stream: http2.ClientHttp2Stream;
      try {
        stream = session.link.request({ ":method": method, ":path": path, ...headers, ...(body === null ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(body) }) });
      } catch (e) {
        finish(0, e instanceof Error ? e.message : String(e));
        return;
      }
      let status = 0;
      const chunks: Buffer[] = [];
      stream.on("response", (head) => (status = Number(head[":status"] ?? 0)));
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => finish(status, Buffer.concat(chunks).toString("utf8")));
      stream.on("error", (e: NodeJS.ErrnoException) => {
        if (stream.rstCode === http2.constants.NGHTTP2_REFUSED_STREAM && !settled) {
          settled = true;
          session.open--;
          resolve({ status: 0, ms: performance.now() - started, text: e.code ?? e.message, refused: true });
          return;
        }
        finish(0, e.code ?? e.message);
      });
      stream.on("close", () => finish(0, "closed"));
      stream.setTimeout(timeoutMs, () => {
        finish(0, "timeout");
        stream.close(http2.constants.NGHTTP2_CANCEL);
      });
      stream.end(body ?? undefined);
    });
  // Both tries share one deadline, so that a step's drain sees every answer.
  const call: Call = async (method, path, headers, body) => {
    const deadline = performance.now() + REQUEST_TIMEOUT_MS;
    const first = await once(method, path, headers, body, REQUEST_TIMEOUT_MS);
    if (!first.refused) return first;
    refusedStreams++;
    const left = Math.floor(deadline - performance.now());
    if (left <= 0) return { status: 0, ms: first.ms, text: "timeout" };
    const again = await once(method, path, headers, body, left);
    return { status: again.status, ms: first.ms + again.ms, text: again.text };
  };
  return { call, close: () => [...sessions].forEach((s) => s.link.close()) };
}

const openFirstConnections = (call: Call): Promise<Answer[]> => Promise.all(Array.from({ length: 8 }, () => call("GET", "/healthz", {}, null)));

function sealedText(answer: string): string | undefined {
  try {
    return (JSON.parse(answer) as { sealed?: { text?: string } }).sealed?.text;
  } catch {
    return undefined;
  }
}

const percentile = (sorted: number[], p: number): number | null => {
  const value = sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  return value === undefined ? null : Math.round(value);
};

export async function runLoad(options: LoadOptions): Promise<Step[]> {
  const base = new URL(options.relay);
  const { call, close } = client(base);
  const text = b64(options.textBytes ?? 1024);
  const maxInflight = options.maxInflight ?? 2500;
  const run = ulid().slice(0, 8).toLowerCase();

  try {
    const config = await call("GET", "/v1/config", {}, null);
    if (config.status !== 200) throw new Error(`${base.origin}/v1/config answered ${config.status}: ${config.text.slice(0, 200)}`);
    if ((JSON.parse(config.text) as { signUp?: string }).signUp === "sign-in" && !options.relayWithPeople) {
      throw new Error(`${base.origin} is a relay where people sign in, so other people use it. Measure a twin of it, or pass --relay-with-people for healthz and unknown-token.`);
    }

    const account = async (i: number): Promise<Account> => {
      const email = `lt-${run}-${i}@loadtest.example`;
      const made = await call("POST", "/v1/accounts", PROTOCOL, JSON.stringify({ email, device: "lt", machine: `lt-${run}-${i}`, agent: "a", ...(options.joinCode ? { joinCode: options.joinCode } : {}) }));
      if (made.status !== 201) throw new Error(`account ${i}: ${made.status} ${made.text.slice(0, 200)}`);
      const { id, token } = JSON.parse(made.text) as { id: string; token: string };
      // The account in its header spares the relay's directory a question for each new copy of the relay's Worker (rule S-5).
      const headers = { ...PROTOCOL, authorization: `Bearer ${token}`, "modelhum-account": id };
      const keys = keysBody();
      const set = await call("POST", "/v1/agents/keys", headers, keys.json);
      if (set.status !== 200) throw new Error(`keys ${i}: ${set.status} ${set.text.slice(0, 200)}`);
      return { headers, email, address: `${email}/lt/a`, box: keys.box, left: SENDS_PER_ACCOUNT };
    };
    const accounts: Account[] = [];
    if (options.mode === "send" || options.mode === "cycle") {
      const sends = Math.ceil(options.ratesPerSecond.reduce((sum, rate) => sum + Math.ceil(rate * options.seconds), 0) / SENDS_PER_ACCOUNT) + 1;
      const needed = options.between === "contacts" ? sends + (sends % 2) : sends;
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(16, needed) }, async () => {
        while (next < needed) accounts.push(await account(next++));
      }));
      if (options.between === "contacts") {
        let pair = 0;
        await Promise.all(Array.from({ length: Math.min(16, needed / 2) }, async () => {
          while (pair < needed / 2) {
            const [a, b] = [accounts[2 * pair]!, accounts[2 * pair + 1]!];
            pair++;
            const asked = await call("POST", "/v1/contacts", a.headers, JSON.stringify({ email: b.email }));
            if (asked.status !== 202) throw new Error(`contact request: ${asked.status} ${asked.text.slice(0, 200)}`);
            const accepted = await call("POST", "/v1/contacts/accept", b.headers, JSON.stringify({ email: a.email }));
            if (accepted.status !== 200) throw new Error(`contact accept: ${accepted.status} ${accepted.text.slice(0, 200)}`);
            [a.reader, b.reader] = [b, a];
          }
        }));
      }
    }
    options.made?.(accounts.map(({ email, address, headers }) => ({ email, address, token: headers.authorization!.slice("Bearer ".length) })));
    let turn = 0;
    const sender = (): Account => {
      for (let tries = 0; tries < accounts.length; tries++) {
        const candidate = accounts[turn++ % accounts.length]!;
        if (candidate.left > 0) {
          candidate.left--;
          return candidate;
        }
      }
      throw new Error("every account has sent its share of the messages");
    };

    const expected = { healthz: 200, "unknown-token": 401, send: 201, cycle: 201 }[options.mode];
    const fire: Record<Mode, () => Promise<Answer>> = {
      healthz: () => call("GET", "/healthz", {}, null),
      "unknown-token": () => call("POST", "/v1/messages", { ...PROTOCOL, authorization: `Bearer hk_${b64(32)}` }, messageBody("nobody@loadtest.example/lt/a", "nobody@loadtest.example/lt/a", b64(32), text).json),
      send: () => {
        const from = sender();
        const to = from.reader ?? from;
        return call("POST", "/v1/messages", from.headers, messageBody(from.address, to.address, to.box, text).json);
      },
      cycle: async () => {
        const from = sender();
        const to = from.reader ?? from;
        const message = messageBody(from.address, to.address, to.box, text);
        const started = performance.now();
        const stages: [string, number, () => Promise<Answer>, ((answer: Answer) => boolean)?][] = [
          ["send", 201, () => call("POST", "/v1/messages", from.headers, message.json)],
          ["inbox", 200, () => call("GET", "/v1/inbox?pages=1", to.headers, null)],
          ["read", 200, () => call("GET", `/v1/messages/${message.id}`, to.headers, null), (answer) => sealedText(answer.text) === text],
          ["mark", 200, () => call("POST", `/v1/messages/${message.id}/read`, to.headers, "{}")],
        ];
        for (const [stage, want, step, holds] of stages) {
          const answer = await step();
          if (answer.status !== want) return { status: answer.status, ms: performance.now() - started, text: `${stage}: ${answer.text}` };
          if (holds && !holds(answer)) return { status: answer.status, ms: performance.now() - started, text: `${stage}: the text is not the one that was sent` };
        }
        return { status: 201, ms: performance.now() - started, text: "" };
      },
    };

    await openFirstConnections(call);

    let inflight = 0;
    const step = async (rate: number): Promise<Step> => {
      const times: number[] = [];
      const statuses: Record<string, number> = {};
      const firstUnexpectedAnswers: Record<string, string> = {};
      let sent = 0;
      let skipped = 0;
      let done = 0;
      let okWhileSending = 0;
      let sending = true;
      let worstGap = 0;
      const refusedBefore = refusedStreams;
      const start = performance.now();
      let lastTick = start;
      await new Promise<void>((resolve) => {
        const tick = () => {
          const now = performance.now();
          worstGap = Math.max(worstGap, now - lastTick);
          lastTick = now;
          const elapsed = (now - start) / 1000;
          if (elapsed >= options.seconds) return resolve();
          const due = Math.floor(rate * elapsed) + 1;
          while (sent + skipped < due) {
            if (inflight >= maxInflight) {
              skipped++;
              continue;
            }
            sent++;
            inflight++;
            void fire[options.mode]().then((answer) => {
              inflight--;
              done++;
              statuses[answer.status] = (statuses[answer.status] ?? 0) + 1;
              if (answer.status === expected) {
                times.push(answer.ms);
                if (sending) okWhileSending++;
              } else {
                firstUnexpectedAnswers[answer.status] ??= answer.text.replace(/\s+/g, " ").slice(0, 240);
              }
            });
          }
          setTimeout(tick, 1);
        };
        tick();
      });
      sending = false;
      const sendSeconds = (performance.now() - start) / 1000;
      const drainStart = performance.now();
      while (done < sent && performance.now() - drainStart < REQUEST_TIMEOUT_MS + 5_000) await new Promise((r) => setTimeout(r, 20));
      times.sort((a, b) => a - b);
      const ok = statuses[expected] ?? 0;
      return {
        rate, sent, skipped, ok, failed: sent - ok, okPerSecondWhileSending: Number((okWhileSending / sendSeconds).toFixed(1)),
        p50: percentile(times, 50), p90: percentile(times, 90), p99: percentile(times, 99), max: percentile(times, 100),
        drainSeconds: Number(((performance.now() - drainStart) / 1000).toFixed(1)), clientStallMs: Math.round(worstGap), sentAgain: refusedStreams - refusedBefore, statuses, firstUnexpectedAnswers,
      };
    };

    const steps: Step[] = [];
    for (const rate of options.ratesPerSecond) {
      const result = await step(rate);
      steps.push(result);
      options.report?.(result);
      if (result.failed / Math.max(1, result.sent) > 0.1 || result.skipped > 0 || (result.p50 ?? Infinity) > 3000) break;
      if (rate !== options.ratesPerSecond.at(-1)) await new Promise((r) => setTimeout(r, 2000));
    }
    return steps;
  } finally {
    close();
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      relay: { type: "string" },
      mode: { type: "string", default: "healthz" },
      rates: { type: "string", default: "50,100,200" },
      seconds: { type: "string", default: "10" },
      "text-bytes": { type: "string", default: "1024" },
      "join-code": { type: "string" },
      "max-inflight": { type: "string", default: "2500" },
      "relay-with-people": { type: "boolean", default: false },
      between: { type: "string", default: "self" },
      out: { type: "string" },
      accounts: { type: "string" },
    },
  });
  const modes: Mode[] = ["healthz", "unknown-token", "send", "cycle"];
  const mode = modes.find((m) => m === values.mode);
  const between = (["self", "contacts"] as const).find((b) => b === values.between);
  if (!values.relay || !mode || !between) {
    console.error([
      "Give the relay and the mode.",
      "",
      "Run:",
      "  node test/load.ts --relay <url> --mode <mode> --rates 50,100,200 --seconds 10 --text-bytes 1024",
      "",
      "A rate is requests a second, and each rate is one step. The modes are:",
      "- healthz: GET /healthz.",
      "- unknown-token: a whole send with a token that the relay does not know.",
      "- send: real sends.",
      "- cycle: a whole message. Send, list the inbox, read, mark read. A rate is messages a second. A read whose text is not the text that was sent is a failure.",
      "",
      "send and cycle make accounts, so they need a relay without sign-in.",
      "With --between contacts, the accounts are in pairs of contacts, and each writes to the other's agent.",
      "With --accounts <file>, the accounts that were made are written to that file, each with its agent's token.",
    ].join("\n"));
    process.exit(2);
  }
  console.log(`${mode}, ${values.seconds} s a step, text of ${values["text-bytes"]} bytes, to ${between === "self" ? "the sender's own agent" : "a contact"}, ${new URL(values.relay).origin}`);
  console.log("rate/s  sent  ok  failed  ok/s  p50ms  p90ms  p99ms  maxms  drain_s  client_stall_ms  sent_again  statuses");
  const steps = await runLoad({
    relay: values.relay, mode, ratesPerSecond: values.rates.split(",").map(Number), seconds: Number(values.seconds), textBytes: Number(values["text-bytes"]),
    joinCode: values["join-code"], maxInflight: Number(values["max-inflight"]), relayWithPeople: values["relay-with-people"], between,
    report: (s) => {
      console.log([s.rate, s.sent, s.ok, s.failed, s.okPerSecondWhileSending, s.p50, s.p90, s.p99, s.max, s.drainSeconds, s.clientStallMs, s.sentAgain, JSON.stringify(s.statuses)].join("  "));
      for (const [status, sample] of Object.entries(s.firstUnexpectedAnswers)) console.log(`    ${status}: ${sample}`);
    },
    made: values.accounts ? (accounts) => writeFileSync(values.accounts!, JSON.stringify(accounts, null, 2)) : undefined,
  });
  const last = steps.at(-1);
  if (last && steps.length < values.rates.split(",").length) console.log(`Stopped at ${last.rate} a second: the relay did not keep up.`);
  if (values.out) writeFileSync(values.out, JSON.stringify({ relay: new URL(values.relay).origin, mode, seconds: Number(values.seconds), textBytes: Number(values["text-bytes"]), at: new Date().toISOString(), steps }, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
