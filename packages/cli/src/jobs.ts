import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  approvalChallenge,
  checkApproval,
  enrollChallenge,
  generateDeviceKeys,
  newApprovedAction,
  newId,
  parseEmail,
  passkeyIdFromRawId,
  parsePasskeyPublicKey,
  randomBytes,
  rawIdFromPasskeyId,
  sealEnvelope,
  sendFields,
  sha256Hex,
  signBoxKey,
  signEnvelope,
  signPasskey,
  toB64,
  toB64Url,
  fromB64,
  TEN_MINUTES,
  type AccountId,
  type Approval,
  type ApprovalAction,
  type ApprovedAction,
  type AuthVerifyResponse,
  type Email,
  type MessageId,
  type Payload,
  type PeerKeys,
  type RequestId,
  type SubmitMessageResponse,
} from "@handoff/protocol";
import { audit, ensureHome, keyBackend, newStoreKey, path, readConfig, withLock, writeConfig, writeKeys, writeStore } from "./home.ts";
import { emptyStore, moveOutbound, type OutboundMessage } from "./model.ts";
import { pageParts, servePage, type PageSpec, type PostHandler } from "./pages.ts";
import { scanHidden, scanSecrets } from "./scan.ts";
import { Exit, EXIT, keysAreSound, pin, relay, relayClient, safety, session, syncContacts, withStore, type Session } from "./core.ts";

export type Job =
  | { kind: "signin"; email: Email; relayUrl: string }
  | { kind: "send"; draft: string }
  | { kind: "contact_request"; email: Email; invite: boolean }
  | { kind: "contact_accept"; request: RequestId }
  | { kind: "open"; message: MessageId };

export interface JobState {
  state: "starting" | "open" | "done" | "refused" | "failed" | "expired";
  detail?: string;
  pid?: number;
}

const jobFile = (id: string) => path("jobs", `${id}.json`);
const stateFile = (id: string) => path("jobs", `${id}.state.json`);

export function jobState(id: string): JobState | null {
  if (!existsSync(stateFile(id))) return null;
  const st = JSON.parse(readFileSync(stateFile(id), "utf8")) as JobState;
  if ((st.state === "open" || st.state === "starting") && st.pid && !alive(st.pid)) return { state: "expired" };
  return st;
}

function setState(id: string, st: JobState) {
  writeFileSync(stateFile(id), JSON.stringify({ ...st, pid: process.pid }), { mode: 0o600 });
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// One approval page at a time (a convenience lock, not a security control).
export function pendingApproval(): string | null {
  const f = path("approval.current");
  if (!existsSync(f)) return null;
  const id = readFileSync(f, "utf8").trim();
  const st = jobState(id);
  return st && (st.state === "open" || st.state === "starting") ? id : null;
}

export function cancelApproval(): boolean {
  const id = pendingApproval();
  if (!id) return false;
  const st = jobState(id);
  if (st?.pid) {
    try {
      process.kill(st.pid, "SIGTERM");
    } catch {}
  }
  setStateExternal(id, { state: "refused", detail: "cancelled" });
  rmSync(path("approval.current"), { force: true });
  return true;
}

function setStateExternal(id: string, st: JobState) {
  writeFileSync(stateFile(id), JSON.stringify(st), { mode: 0o600 });
}

// Starts the detached page process and waits until its page is open or it has failed.
export async function startJob(job: Job, id: string = newId("drf").replace("drf_", "job_")): Promise<{ id: string; state: JobState }> {
  ensureHome();
  const approval = job.kind !== "signin" && job.kind !== "open";
  if (approval) {
    const busy = withLock("approval", () => {
      const current = pendingApproval();
      if (current) return current;
      writeFileSync(path("approval.current"), id, { mode: 0o600 });
      return null;
    });
    if (busy) throw new Exit(EXIT.person, "approval_pending: another approval page is open. Approve or refuse it, or run handoff cancel");
  }
  writeFileSync(jobFile(id), JSON.stringify({ ...job, startedBy: `handoff ${process.argv.slice(2).join(" ")}`, startedAt: new Date().toISOString() }), { mode: 0o600 });
  setStateExternal(id, { state: "starting" });
  const child = spawn(process.execPath, [process.argv[1]!, "_page", id], { detached: true, stdio: "ignore" });
  child.unref();
  const deadline = Date.now() + 20_000;
  for (;;) {
    const st = JSON.parse(readFileSync(stateFile(id), "utf8")) as JobState;
    if (st.state !== "starting") return { id, state: st };
    if (Date.now() > deadline) return { id, state: { state: "failed", detail: "the page did not start" } };
    await new Promise((r) => setTimeout(r, 50));
  }
}

function openBrowser(url: string) {
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  spawn(cmd, [url], { detached: true, stdio: "ignore" }).unref();
}

const credentialData = (s: Session) => ({ credentialId: toB64Url(rawIdFromPasskeyId(s.config.passkey.id)) });

// The approval the person's passkey gives must pass the same checks the relay and recipient run.
function checkOwn(s: Session, approved: ApprovedAction, body: unknown): Approval {
  const b = body as { authenticatorData?: string; clientDataJSON?: string; signature?: string };
  const approval: Approval = {
    kind: "person",
    action: approved.action,
    device: approved.device,
    nonce: approved.nonce,
    issuedAt: approved.issuedAt,
    passkey: s.config.passkey.id,
    authenticatorData: String(b.authenticatorData ?? ""),
    clientDataJSON: String(b.clientDataJSON ?? ""),
    signature: String(b.signature ?? ""),
  };
  const reason = checkApproval(approval, {
    action: approved.action,
    account: s.config.account,
    fields: approved.fields,
    passkeys: [{ id: s.config.passkey.id, publicKey: s.config.passkey.publicKey }],
    now: new Date(),
    maxAgeMs: TEN_MINUTES,
  });
  if (reason) throw new Error(`approval refused (${reason})`);
  audit("approve", approved.action, sha256Hex(approvalChallenge(approved)).slice(0, 16));
  return approval;
}

function approvalPage(s: Session, action: ApprovalAction, fields: object, title: string, body: string, onApproved: (a: Approval) => Promise<string>): { spec: PageSpec; onPost: PostHandler } {
  const approved = newApprovedAction(action, s.config.account, s.config.device, fields);
  const warnings = keyBackend() === "file" ? pageParts.warn("Your device keys are in a file, not the system keychain. Any program running as you can read them.") : "";
  return {
    spec: {
      kind: "approve",
      title,
      body: `${warnings}${pageParts.meta("Action", action, "action")}${body}${pageParts.meta("Started by", `${started.by} at ${started.at}`)}<p><button id="approve" class="primary">Approve with passkey</button><button id="refuse">Refuse</button></p>`,
      data: { challenge: toB64Url(approvalChallenge(approved)), ...credentialData(s) },
    },
    onPost: async (p, b) => {
      if (p === "/refuse") return { status: "refused", final: true };
      if (p !== "/assertion") throw new Error("unknown action");
      const approval = checkOwn(s, approved, b);
      return { status: await onApproved(approval), final: true };
    },
  };
}

function signinPage(job: Extract<Job, { kind: "signin" }>): { spec: PageSpec; onPost: PostHandler } {
  const keys = generateDeviceKeys();
  const storeKey = newStoreKey();
  const device = { name: `${process.env.USER ?? "dev"}'s ${process.platform} machine`.slice(0, 64), signKey: toB64(keys.signPublic), boxKey: toB64(keys.boxPublic), boxKeySig: toB64(signBoxKey(keys.boxPublic, keys.signSecret)) };
  const api = relayClient(job.relayUrl);
  return {
    spec: {
      kind: "signin",
      title: "Sign in to Handoff",
      body: `<p>Type the 6-digit code from the email we sent to <b id="email">${pageParts.esc(job.email)}</b>, then create your passkey.</p><p><input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" size="8"> <button id="submit" class="primary">Continue</button></p>`,
      data: { challenge: toB64Url(enrollChallenge({ email: job.email, device })), userId: toB64Url(randomBytes(16)), email: job.email },
    },
    onPost: async (p, b) => {
      if (p !== "/enroll") throw new Error("unknown action");
      const r = b as { code?: string; rawId?: string; spki?: string; alg?: number; authenticatorData?: string; clientDataJSON?: string };
      const id = passkeyIdFromRawId(String(r.rawId));
      const publicKey = parsePasskeyPublicKey({ spki: r.spki, alg: r.alg });
      const res = await api.call<AuthVerifyResponse & { error?: string }>("POST", "/v1/auth/verify", {
        email: job.email,
        code: String(r.code ?? ""),
        device,
        passkey: { id, publicKey, deviceSig: toB64(signPasskey(id, publicKey, keys.signSecret)) },
        creation: { authenticatorData: String(r.authenticatorData), clientDataJSON: String(r.clientDataJSON) },
      });
      if (res.status !== 200) return { status: res.body.error === "bad_code" ? "error: that code is wrong or expired" : `error: ${res.body.error}` };
      withLock("store", () => {
        writeKeys(keys, storeKey);
        writeStore(storeKey, emptyStore());
        writeConfig({ relayUrl: job.relayUrl, email: job.email, account: res.body.account, device: res.body.device, passkey: { id, publicKey } });
      });
      return { status: "done", final: true };
    },
  };
}

async function sendPage(s: Session, draftId: string): Promise<{ spec: PageSpec; onPost: PostHandler }> {
  await syncContacts(s);
  // MVP-MSG-2: the draft is read once, here, and these exact bytes are scanned, shown, and sealed.
  const { draft, contact } = withStore(s, (data) => {
    const draft = data.drafts.find((d) => d.id === draftId);
    if (!draft) throw new Exit(EXIT.usage, `no draft ${draftId}`);
    if (data.outbound.some((o) => o.draft === draftId && o.state !== "key_changed")) throw new Exit(EXIT.refused, `already_sent: ${draftId}`);
    const contact = data.contacts.find((c) => c.email === draft.to && c.state !== "removed");
    if (!contact) throw new Exit(EXIT.refused, `not_a_contact: ${draft.to}`);
    return { draft: structuredClone(draft), contact: structuredClone(contact) };
  });
  if (contact.state === "key_changed") throw new Exit(EXIT.person, `key_changed: ${contact.email} has new keys. Run handoff contacts trust ${contact.email}`);
  const text = [draft.title ?? "", draft.body].join("\n");
  if (scanHidden(text).length > 0) throw new Exit(EXIT.refused, "the draft has hidden characters");
  const secrets = scanSecrets(draft.body).map((f) => `${f.rule}:${f.line}`);
  const unapproved = secrets.filter((f) => !draft.allow.includes(f));
  if (unapproved.length > 0) throw new Exit(EXIT.refused, `the draft has secret findings: ${unapproved.join(", ")}`);
  const now = new Date().toISOString();
  const thread = newId("thr");
  const payload: Payload =
    draft.kind === "briefing"
      ? { pv: 1, kind: "briefing", title: draft.title ?? "", body: draft.body, fromEmail: s.config.email, toEmail: draft.to, sentAt: now, overrides: secrets.length ? secrets : undefined }
      : draft.kind === "question"
        ? { pv: 1, kind: "question", body: draft.body, about: draft.re, fromEmail: s.config.email, toEmail: draft.to, sentAt: now }
        : { pv: 1, kind: "answer", body: draft.body, answers: draft.re!, fromEmail: s.config.email, toEmail: draft.to, sentAt: now };
  const head = { v: 1 as const, id: newId("msg"), thread, from: { account: s.config.account, device: s.config.device }, to: contact.account, createdAt: now };
  const sealed = sealEnvelope(head, payload, contact.devices.map((d) => ({ id: d.id, boxKey: fromB64(d.boxKey) })), draft.kind === "answer" ? draft.re : undefined);
  const shown = draft.kind === "briefing" ? `${draft.title ?? ""}\n\n${draft.body}` : draft.body;
  const verified = contact.verifiedAt ? `verified on ${contact.verifiedAt.slice(0, 10)}` : "not verified";
  const body =
    pageParts.meta("To", `${contact.email} (${verified}, safety number ${safety(s, contact)})`, "recipient") +
    pageParts.meta("Kind", draft.kind) +
    pageParts.meta("Size", `${Buffer.byteLength(shown, "utf8")} bytes, SHA-256 ${sha256Hex(shown).slice(0, 16)}`) +
    pageParts.meta("Scan", secrets.length ? `overrides you are approving: ${secrets.join(", ")}` : "clean", "findings") +
    pageParts.pre("content", shown);
  return approvalPage(s, "send", sendFields(sealed), `Send this ${draft.kind} to ${contact.email}?`, body, async (approval) => {
    const envelope = signEnvelope(sealed, approval, s.keys.signSecret);
    const record: OutboundMessage = { draft: draft.id, message: envelope.id, thread, to: draft.to, kind: draft.kind, replaces: null, envelope, state: "sending", attempts: 0, createdAt: now, updatedAt: now };
    withStore(s, (data) => {
      data.outbound.push(record);
    });
    if (secrets.length) audit("override", envelope.id, secrets.join(","));
    const state = await deliver(s, envelope.id);
    return state === "failed" ? "error: the relay could not be reached; handoff status will retry" : "done";
  });
}

// MVP-MSG-6: every attempt posts the exact bytes written before the first one.
export async function deliver(s: Session, message: MessageId, tries = 3): Promise<string> {
  for (let i = 0; i < tries; i++) {
    const o = withStore(s, (data) => {
      const o = data.outbound.find((x) => x.message === message)!;
      o.attempts++;
      return structuredClone(o);
    });
    if (o.state !== "sending" && o.state !== "failed") return o.state;
    try {
      const res = await s.api.call<SubmitMessageResponse & { error?: string; devices?: PeerKeys["devices"] }>("POST", "/v1/messages", { envelope: o.envelope });
      const next = res.status === 202 ? res.body.state : res.body.error === "devices_changed" ? "key_changed" : "rejected";
      withStore(s, (data) => {
        const i = data.outbound.findIndex((x) => x.message === message);
        data.outbound[i] = moveOutbound(data.outbound[i]!, next, res.status === 202 ? undefined : res.body.error);
        if (next === "key_changed") {
          const c = data.contacts.find((x) => x.email === o.to);
          if (c && res.body.devices) {
            c.state = "key_changed";
            c.newDevices = res.body.devices;
          }
        }
      });
      if (next === "queued") audit("send", message, `to ${o.to}`);
      return next;
    } catch {
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
  return "sending";
}

async function contactRequestPage(s: Session, job: Extract<Job, { kind: "contact_request" }>) {
  const body =
    pageParts.meta("Request to connect with", job.email, "recipient") +
    pageParts.pre("content", `Contact request to ${job.email}.\nOnce they accept, your agents can send each other handoffs that each of you approves.`) +
    (job.invite ? pageParts.meta("Invitation", `I'd like to send you handoffs from my coding agent. Set up Handoff from https://handoff.example/setup and accept my request from ${s.config.email}.`, "invitation") : "");
  return approvalPage(s, "contact_request", { email: job.email }, `Connect with ${job.email}?`, body, async (approval) => {
    await relay(s.api.ok("POST", "/v1/contact-requests", { email: job.email, approval }));
    withStore(s, (data) => {
      if (!data.myRequests.some((r) => r.email === job.email)) data.myRequests.push({ email: job.email, createdAt: new Date().toISOString() });
    });
    audit("contact", job.email, "request sent");
    return "done";
  });
}

async function contactAcceptPage(s: Session, job: Extract<Job, { kind: "contact_accept" }>) {
  const { incoming } = await relay(s.api.ok<{ incoming: { id: RequestId; from: PeerKeys; approval: Approval }[] }>("GET", "/v1/contact-requests"));
  const r = incoming.find((i) => i.id === job.request);
  if (!r) throw new Exit(EXIT.usage, `no pending request ${job.request}`);
  const genuine =
    keysAreSound(r.from) &&
    checkApproval(r.approval, {
      action: "contact_request",
      account: r.from.account,
      fields: { email: s.config.email },
      passkeys: r.from.passkeys.map((p) => ({ id: p.id, publicKey: p.publicKey })),
      now: new Date(),
      maxAgeMs: 30 * 24 * 60 * 60 * 1000,
    }) === null;
  if (!genuine) {
    audit("reject", job.request, "request does not verify");
    throw new Exit(EXIT.refused, "this request does not verify against the requester's keys");
  }
  const peer = { ...r.from, state: "trusted" as const, newDevices: [], newPasskeys: [], pinnedAt: "", verifiedAt: null };
  const body = pageParts.meta("From", r.from.email, "recipient") + pageParts.pre("content", `Accept the contact request from ${r.from.email}.\nSafety number: ${safety(s, peer)}`);
  return approvalPage(s, "contact_accept", { request: job.request, requester: r.from.account }, `Accept ${r.from.email}?`, body, async (approval) => {
    await relay(s.api.ok("POST", `/v1/contact-requests/${job.request}/accept`, { approval }));
    withStore(s, (data) => pin(data, r.from));
    return "done";
  });
}

async function openPage(s: Session, message: MessageId) {
  const m = withStore(s, (data) => structuredClone(data.inbound.find((x) => x.id === message)));
  if (!m) throw new Exit(EXIT.usage, `no message ${message}`);
  if (!m.payload) throw new Exit(EXIT.person, `message ${message} is ${m.state} and cannot be shown yet`);
  const shown = m.payload.kind === "briefing" ? `${m.payload.title}\n\n${m.payload.body}` : m.payload.body;
  const rules = m.state === "held" ? m.findings.map((f) => `${f.rule} (line ${f.line})`).join(", ") : "";
  const body = pageParts.meta("From", m.fromEmail) + (rules ? pageParts.meta("Held because of", rules, "rules") : "") + pageParts.pre("content", shown);
  if (m.state !== "held") {
    const onPost: PostHandler = async () => ({ status: "error: nothing to do" });
    return { spec: { kind: "open" as const, title: `Handoff from ${m.fromEmail}`, body, data: {} }, onPost };
  }
  const page = approvalPage(s, "release", { message, hash: m.hash }, `Handoff from ${m.fromEmail}`, body, async () => {
    withStore(s, (data) => {
      const x = data.inbound.find((i) => i.id === message)!;
      Object.assign(x, { state: "readable" });
      delete (x as { findings?: unknown }).findings;
    });
    audit("release", message, rules);
    return "released";
  });
  page.spec.kind = "open";
  page.spec.body = page.spec.body.replace(/<p><button id="approve"[\s\S]*<\/p>/, '<p><button id="release" class="primary">Release to my agent with passkey</button></p>');
  return page;
}

// The detached page process: `handoff _page <job-id>`.
const started = { by: "unknown", at: "" };

export async function runPageProcess(id: string) {
  const job = JSON.parse(readFileSync(jobFile(id), "utf8")) as Job & { startedBy: string; startedAt: string };
  started.by = job.startedBy;
  started.at = job.startedAt;
  setState(id, { state: "starting" });
  try {
    const page =
      job.kind === "signin"
        ? signinPage(job)
        : job.kind === "send"
          ? await sendPage(session(), job.draft)
          : job.kind === "contact_request"
            ? await contactRequestPage(session(), job)
            : job.kind === "contact_accept"
              ? await contactAcceptPage(session(), job)
              : await openPage(session(), job.message);
    let outcome: JobState = { state: "expired" };
    const { url, finished } = await servePage(
      page.spec,
      async (p, b) => {
        const out = await page.onPost(p, b);
        if (out.final) outcome = out.status === "refused" ? { state: "refused" } : out.status.startsWith("error") ? { state: "failed", detail: out.status } : { state: "done", detail: out.status };
        if (out.final) setState(id, outcome);
        return out;
      },
      TEN_MINUTES,
    );
    setState(id, { state: "open" });
    openBrowser(url);
    process.on("SIGTERM", () => process.exit(0));
    await finished;
    if (jobState(id)?.state === "open") setState(id, outcome);
  } catch (e) {
    setState(id, { state: e instanceof Exit && e.code === EXIT.person ? "refused" : "failed", detail: (e as Error).message });
  } finally {
    withLock("approval", () => {
      if (existsSync(path("approval.current")) && readFileSync(path("approval.current"), "utf8").trim() === id) rmSync(path("approval.current"), { force: true });
    });
    rmSync(jobFile(id), { force: true });
  }
}

