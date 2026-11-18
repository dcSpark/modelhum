import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { INVISIBLE } from "./scan.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Every invisible or bidirectional control character shows as a visible escape (MVP-ID-5).
export const visible = (s: string) => s.replace(new RegExp(INVISIBLE.source, "gu"), (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`);

const STYLE = `body{font:15px/1.45 system-ui,sans-serif;max-width:820px;margin:32px auto;padding:0 16px;color:#1d1d1f;background:#fff}
pre{white-space:pre-wrap;word-break:break-word;background:#f5f5f7;border:1px solid #d2d2d7;border-radius:8px;padding:12px;font:13px/1.5 ui-monospace,monospace}
.meta{color:#555;font-size:13px}.warn{background:#fff4e5;border:1px solid #f5a623;border-radius:8px;padding:8px 12px}
button{font-size:15px;padding:8px 18px;margin-right:8px;border-radius:8px;border:1px solid #888;background:#fff;cursor:pointer}
button.primary{background:#0a66c2;color:#fff;border-color:#0a66c2}#status{margin-top:12px;font-weight:600}`;

const HELPERS = `const D=JSON.parse(document.getElementById("data").textContent);
const b64u=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"===".slice((s.length+3)%4)),c=>c.charCodeAt(0));
const enc=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");
const status=t=>{document.getElementById("status").textContent=t};
const lock=on=>document.querySelectorAll("button").forEach(b=>b.disabled=on);
async function post(p,body){const r=await fetch(p,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});const j=await r.json();status(j.status);return j}`;

const SIGNIN_SCRIPT = `${HELPERS}
document.getElementById("submit").onclick=async()=>{lock(true);status("creating your passkey");try{
const code=document.getElementById("code").value.trim();
const c=await navigator.credentials.create({publicKey:{challenge:b64u(D.challenge),rp:{id:"localhost",name:"Handoff"},user:{id:b64u(D.userId),name:D.email,displayName:D.email},pubKeyCredParams:[{type:"public-key",alg:-7},{type:"public-key",alg:-8}],authenticatorSelection:{userVerification:"required",residentKey:"preferred"},attestation:"none",timeout:120000}});
const j=await post("/enroll",{code,rawId:enc(c.rawId),spki:enc(c.response.getPublicKey()),alg:c.response.getPublicKeyAlgorithm(),authenticatorData:enc(c.response.getAuthenticatorData()),clientDataJSON:enc(c.response.clientDataJSON)});
if(j.status!=="done")lock(false)}catch(e){status("error: "+e.message);lock(false)}};`;

const APPROVE_SCRIPT = `${HELPERS}
async function assert(path){lock(true);status("waiting for your passkey");try{
const c=await navigator.credentials.get({publicKey:{challenge:b64u(D.challenge),rpId:"localhost",allowCredentials:[{type:"public-key",id:b64u(D.credentialId)}],userVerification:"required",timeout:120000}});
await post(path,{authenticatorData:enc(c.response.authenticatorData),clientDataJSON:enc(c.response.clientDataJSON),signature:enc(c.response.signature)})}catch(e){status("error: "+e.message);lock(false)}}
const a=document.getElementById("approve");if(a)a.onclick=()=>assert("/assertion");
const r=document.getElementById("refuse");if(r)r.onclick=async()=>{lock(true);await post("/refuse",{})};
const rel=document.getElementById("release");if(rel)rel.onclick=()=>assert("/assertion");
if(document.body.dataset.handoffPage==="open")status("done");`;

const hash = (s: string) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;

function html(kind: string, title: string, body: string, script: string, data: object): string {
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head>
<body data-handoff-page="${kind}"><h1>${esc(title)}</h1>${body}<div id="status"></div>
<script type="application/json" id="data">${json}</script><script>${script}</script></body></html>`;
}

const csp = (script: string) =>
  `default-src 'none'; script-src ${hash(script)}; style-src ${hash(STYLE)}; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`;

export interface PageSpec {
  kind: "signin" | "approve" | "open";
  title: string;
  body: string;
  data: object;
}

export const pageParts = {
  esc,
  meta: (label: string, value: string, id?: string) => `<p class="meta">${esc(label)}: <span${id ? ` id="${id}"` : ""}>${esc(value)}</span></p>`,
  pre: (id: string, text: string) => `<pre id="${id}">${esc(visible(text))}</pre>`,
  warn: (text: string) => `<p class="warn">${esc(text)}</p>`,
};

export type PostHandler = (path: string, body: unknown) => Promise<{ status: string; final?: boolean }>;

// Serves one page on 127.0.0.1 at a random port. It answers only requests whose Host is its
// own localhost origin, and POSTs only from that origin, so other sites cannot drive it.
export async function servePage(spec: PageSpec, onPost: PostHandler, lifetimeMs: number): Promise<{ url: string; finished: Promise<void> }> {
  const script = spec.kind === "signin" ? SIGNIN_SCRIPT : APPROVE_SCRIPT;
  const page = html(spec.kind, spec.title, spec.body, script, spec.data);
  let finish!: () => void;
  const finished = new Promise<void>((r) => (finish = r));
  let busy = false;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const port = (server.address() as AddressInfo).port;
    const send = (code: number, type: string, body: string, extra: Record<string, string> = {}) => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", ...extra });
      res.end(body);
    };
    if (req.headers.host !== `localhost:${port}`) return send(421, "text/plain", "wrong host");
    if (req.method === "GET" && req.url === "/") return send(200, "text/html; charset=utf-8", page, { "content-security-policy": csp(script) });
    if (req.method !== "POST") return send(404, "text/plain", "not found");
    if (req.headers.origin !== `http://localhost:${port}` || !String(req.headers["content-type"]).startsWith("application/json")) {
      return send(403, "application/json", JSON.stringify({ status: "error: wrong origin" }));
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body: unknown = null;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return send(400, "application/json", JSON.stringify({ status: "error: bad request" }));
    }
    if (busy) return send(409, "application/json", JSON.stringify({ status: "error: busy" }));
    busy = true;
    try {
      const out = await onPost(req.url ?? "", body);
      send(200, "application/json", JSON.stringify({ status: out.status }));
      if (out.final) setTimeout(finish, 1500);
    } catch (e) {
      send(200, "application/json", JSON.stringify({ status: `error: ${(e as Error).message}` }));
    } finally {
      busy = false;
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const timer = setTimeout(finish, lifetimeMs);
  finished.then(() => {
    clearTimeout(timer);
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://localhost:${(server.address() as AddressInfo).port}/`, finished };
}
