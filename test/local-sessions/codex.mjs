import assert from "node:assert/strict";
import { appendFileSync, existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { until } from "../harness.ts";

async function controlSocket(t, socket) {
  await until(() => existsSync(socket), "the Codex app server");
  // The queue uses the Unix control socket. Node's WebSocket client needs a TCP connection.
  const server = createServer((client) => {
    server.close();
    const remote = connect(realpathSync(socket));
    remote.pipe(client).pipe(remote);
    remote.on("error", () => client.destroy());
    client.on("close", () => remote.destroy());
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const ws = new WebSocket("ws://127.0.0.1:" + server.address().port);
  t.after(() => ws.close());
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  return ws;
}

export async function codexServer(t, start, env, base, completed, { trusted = true } = {}) {
  const config = join(env.CODEX_HOME, "config.toml");
  writeFileSync(config, [
    'model = "gpt-5.4"',
    'model_provider = "localtest"',
    '[model_providers.localtest]',
    'name = "Local test"',
    'base_url = "' + base + '/v1"',
    'wire_api = "responses"',
    '[analytics]',
    'enabled = false',
    '',
  ].join("\n"));
  const socket = join(env.CODEX_HOME, "app-server-control", "app-server-control.sock");
  rmSync(socket, { force: true });
  start("codex", ["app-server", "--listen", "unix://"], env);
  const ws = await controlSocket(t, socket);
  const pending = new Map();
  let next = 0;
  ws.onmessage = ({ data }) => {
    const { id, method, params, result, error } = JSON.parse(data);
    if (id && pending.has(id)) {
      const request = pending.get(id);
      pending.delete(id);
      if (error) request.reject(new Error(error.message));
      else request.resolve(result);
    }
    if (method === "turn/completed") completed(params.threadId, params.turn);
  };
  function call(method, params) {
    const id = ++next;
    const reply = Promise.withResolvers();
    pending.set(id, reply);
    ws.send(JSON.stringify({ method, params, id }));
    return reply.promise;
  }
  await call("initialize", { clientInfo: { name: "modelhum-test", title: "Modelhum test", version: "1" }, capabilities: { experimentalApi: true } });
  ws.send(JSON.stringify({ method: "initialized" }));
  const { data } = await call("hooks/list", {});
  const hooks = data[0].hooks;
  assert.ok(hooks.length > 0);
  for (const hook of hooks) {
    assert.equal(hook.source, "user");
    assert.ok(hook.command.includes(" notice "));
    if (trusted) appendFileSync(config, "[hooks.state." + JSON.stringify(hook.key) + "]\ntrusted_hash = " + JSON.stringify(hook.currentHash) + "\n");
  }
  return Object.assign(async function startThread() {
    const { thread } = await call("thread/start", { cwd: env.HOME, approvalPolicy: "never", sandbox: "danger-full-access" });
    return {
      id: thread.id,
      prompt: (text) => call("turn/start", { threadId: thread.id, input: [{ type: "text", text }] }),
    };
  }, { call });
}
