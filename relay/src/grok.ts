import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { admitBatch, defaultLimit, type WakeBucket } from "./wake-bucket.ts";
import { grokKey, grokUrl } from "./callback.ts";
import { HttpError, json, readJson, type AccountId, type OwnAgent, type RelayOptions, type Sql } from "./core.ts";

interface Routine {
  url: string;
  key: string;
}

interface Saved {
  agent: string;
  sealed: string;
  failed: number;
}

function routine(value: Record<string, unknown>): Routine {
  const url = grokUrl(value.url);
  if (!url || !grokKey(value.key)) throw new HttpError(400, "invalid_grok_webhook");
  return { url: url.href, key: value.key };
}

function seal(key: Buffer, binding: string, hook: Routine): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(binding));
  const body = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(hook))), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

function open(key: Buffer, binding: string, sealed: string): Routine {
  const bytes = Buffer.from(sealed, "base64url");
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(binding));
  cipher.setAuthTag(bytes.subarray(12, 28));
  const body = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
  return routine(JSON.parse(body.toString()));
}

type Options = Pick<RelayOptions, "grokStorageKey" | "grokFetch" | "waitUntil">;

export function grokRoutines(sql: Sql, { grokStorageKey, grokFetch = fetch, waitUntil }: Options) {
  const key = grokStorageKey && /^[0-9a-f]{64}$/i.test(grokStorageKey) ? Buffer.from(grokStorageKey, "hex") : null;
  sql.run(`CREATE TABLE IF NOT EXISTS grok_routines (
    owner TEXT NOT NULL, agent TEXT NOT NULL, sealed TEXT NOT NULL, failed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner, agent))`);
  const binding = (owner: AccountId, agent: OwnAgent) =>
    JSON.stringify([owner, agent.id, agent.token_hash, agent.sign_key, agent.box_key]);
  const get = (owner: AccountId, agent: string) =>
    sql.all<Saved>("SELECT agent, sealed, failed FROM grok_routines WHERE owner = ? AND agent = ?", owner, agent)[0];
  const budgets = new Map<string, WakeBucket>();
  const pending = new Map<string, string>();
  let pruneAt = 0;
  function allowance(id: string) {
    const now = Date.now();
    const previous = budgets.get(id);
    const { bucket, retryAt } = admitBatch(defaultLimit, previous, (previous?.through ?? 0) + 1, 0, now);
    budgets.set(id, bucket);
    if (budgets.size > 1024 && now >= pruneAt) {
      for (const [other, saved] of budgets) if (saved.fullAt <= now) budgets.delete(other);
      pruneAt = now + defaultLimit.seconds * 1000;
    }
    return retryAt === undefined ? 0 : retryAt - now;
  }
  function remove(owner: AccountId, agent: string) {
    sql.run("DELETE FROM grok_routines WHERE owner = ? AND agent = ?", owner, agent);
    budgets.delete(agent);
  }

  async function call(hook: Routine): Promise<boolean> {
    try {
      const response = await grokFetch(hook.url, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000),
        headers: { "content-type": "application/json", authorization: `Bearer ${hook.key}` }, body: "{}",
      });
      await response.body?.cancel();
      return response.status === 200;
    } catch {
      return false;
    }
  }

  async function configure(owner: AccountId, request: Request, authenticate: () => OwnAgent) {
    const input = request.method === "POST" ? await readJson(request, 2048) : null;
    const agent = authenticate();
    if (input?.off === true) {
      remove(owner, agent.id);
      return json(200, { state: "off" });
    }
    if (!key) throw new HttpError(503, "grok_unavailable", "This relay needs a Grok storage key.");
    if (!agent.sign_key || !agent.box_key || agent.old) throw new HttpError(403, "keys_not_set");
    const before = get(owner, agent.id);
    const id = binding(owner, agent);
    if (!input) {
      if (!before) return json(200, { state: "off" });
      try {
        open(key, id, before.sealed);
      } catch {
        return json(200, { state: "failed" });
      }
      return json(200, { state: before.failed ? "failed" : "active" });
    }
    const hook = routine(input);
    if (allowance("test:" + agent.id)) throw new HttpError(429, "rate_limited", "Wait before you test another Grok webhook.");
    if (!await call(hook)) throw new HttpError(502, "grok_refused", "Grok did not confirm the webhook. Check the routine, URL and key.");
    if (binding(owner, authenticate()) !== id || get(owner, agent.id)?.sealed !== before?.sealed) throw new HttpError(409, "grok_changed");
    sql.run("INSERT OR REPLACE INTO grok_routines (owner, agent, sealed) VALUES (?, ?, ?)", owner, agent.id, seal(key, id, hook));
    return json(200, { state: "active" });
  }

  function wake(owner: AccountId, agents: OwnAgent[]) {
    if (!key || !agents.length) return;
    for (const agent of agents) {
      const saved = get(owner, agent.id);
      if (!saved || pending.get(agent.id) === saved.sealed) continue;
      const invoke = async () => {
        const delay = allowance(agent.id);
        if (delay) {
          pending.set(agent.id, saved.sealed);
          try {
            await new Promise((resolve) => setTimeout(resolve, delay));
          } finally {
            if (pending.get(agent.id) === saved.sealed) pending.delete(agent.id);
          }
          if (get(owner, agent.id)?.sealed !== saved.sealed || allowance(agent.id)) return;
        }
        let accepted: boolean;
        try {
          accepted = await call(open(key, binding(owner, agent), saved.sealed));
        } catch {
          accepted = false;
        }
        const failed = accepted ? 0 : 1;
        sql.run("UPDATE grok_routines SET failed = ? WHERE owner = ? AND agent = ? AND sealed = ? AND failed <> ?", failed, owner, agent.id, saved.sealed, failed);
      };
      const work = invoke().catch(() => {});
      waitUntil?.(work);
    }
  }

  function registered(owner: AccountId) {
    return new Set(key ? sql.all<{ agent: string }>("SELECT agent FROM grok_routines WHERE owner = ?", owner).map((row) => row.agent) : []);
  }

  return { configure, wake, remove, registered };
}
