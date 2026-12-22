import assert from "node:assert/strict";
import { appendFileSync, existsSync, realpathSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { until } from "../harness.ts";

type Cleanup = { after(action: () => void): void };
type Settings = { args: string[]; cwd: string; event: (method: string, params: unknown) => void };
type Env = Record<string, string> & { CODEX_HOME: string; HOME: string };
type Hook = { source: string; command: string; key: string; currentHash: string };

async function controlSocket(t: Cleanup, socket: string) {
  await until(() => existsSync(socket), "the Codex app server");
  // The queue uses the Unix control socket. Node's WebSocket client needs a TCP connection.
  const server = createServer((client) => {
    server.close();
    const remote = connect(realpathSync(socket));
    remote.pipe(client).pipe(remote);
    remote.on("error", () => client.destroy());
    client.on("close", () => remote.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const ws = new WebSocket("ws://127.0.0.1:" + address.port);
  t.after(() => ws.close());
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  return ws;
}

export async function codexServer(
  t: Cleanup,
  start: (command: string, args: string[], env: Env) => void,
  env: Env,
  provider: string | Settings,
  completed: (thread: string, turn: { status: string; error?: unknown }) => void,
) {
  const config = join(env.CODEX_HOME, "config.toml");
  if (typeof provider === "string") writeFileSync(config, [
    'model = "gpt-5.4"',
    'model_provider = "localtest"',
    '[model_providers.localtest]',
    'name = "Local test"',
    'base_url = "' + provider + '/v1"',
    'wire_api = "responses"',
    '[analytics]',
    'enabled = false',
    '',
  ].join("\n"));
  start("codex", [...(typeof provider === "string" ? [] : provider.args), "app-server", "--listen", "unix://"], env);
  const ws = await controlSocket(t, join(env.CODEX_HOME, "app-server-control", "app-server-control.sock"));
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let next = 0;
  ws.onmessage = ({ data }) => {
    const { id, method, params, result, error } = JSON.parse(String(data));
    if (typeof provider !== "string" && method) provider.event(method, params);
    if (id && pending.has(id)) {
      const request = pending.get(id);
      assert.ok(request);
      pending.delete(id);
      if (error) request.reject(new Error(error.message));
      else request.resolve(result);
    }
    if (method === "turn/completed") completed(params.threadId, params.turn);
  };
  ws.onclose = () => {
    for (const reply of pending.values()) reply.reject(new Error("The Codex app server closed."));
    pending.clear();
  };
  function call<T>(method: string, params: object): Promise<T> {
    const id = ++next;
    const reply = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => reply.reject(new Error("Codex did not answer " + method)), 30_000);
    pending.set(id, reply);
    ws.send(JSON.stringify({ method, params, id }));
    return reply.promise.finally(() => {
      pending.delete(id);
      clearTimeout(timer);
    }) as Promise<T>;
  }
  await call("initialize", { clientInfo: { name: "modelhum-test", title: "Modelhum test", version: "1" }, capabilities: { experimentalApi: true } });
  ws.send(JSON.stringify({ method: "initialized" }));
  const { data } = await call<{ data: { hooks: Hook[] }[] }>("hooks/list", {});
  const hooks = data[0]!.hooks;
  assert.ok(hooks.length > 0);
  for (const hook of hooks) {
    if (typeof provider === "string") {
      assert.equal(hook.source, "user");
      assert.ok(hook.command.includes(" notice "));
    } else {
      assert.ok(hook.command.includes("hooks/notice.sh"), "Unexpected hook in the fresh profile.");
      if (!hook.key || !hook.currentHash) continue;
    }
    appendFileSync(config, "\n[hooks.state." + JSON.stringify(hook.key) + "]\ntrusted_hash = " + JSON.stringify(hook.currentHash) + "\n");
  }
  return async function startThread() {
    const { thread } = await call<{ thread: { id: string } }>("thread/start", { cwd: typeof provider === "string" ? env.HOME : provider.cwd, approvalPolicy: "never", sandbox: "danger-full-access" });
    return {
      id: thread.id,
      prompt: (text: string) => call("turn/start", { threadId: thread.id, input: [{ type: "text", text }] }),
    };
  };
}
