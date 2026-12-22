import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

function claude(send, command, text, id) {
  const usage = { input_tokens: 120, output_tokens: 20 };
  send("message_start", { message: { id, type: "message", role: "assistant", model: "claude-sonnet-4-6", content: [], usage } });
  const block = command ? { type: "tool_use", id, name: "Bash", input: {} } : { type: "text", text: "" };
  send("content_block_start", { index: 0, content_block: block });
  const delta = command ? { type: "input_json_delta", partial_json: JSON.stringify({ command }) } : { type: "text_delta", text };
  send("content_block_delta", { index: 0, delta });
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: command ? "tool_use" : "end_turn" }, usage });
  send("message_stop", {});
}

function codex(send, command, text, id) {
  const item = command
    ? {
        type: "function_call",
        name: "exec_command",
        arguments: JSON.stringify({ cmd: command, yield_time_ms: 30000 }),
        call_id: id,
        id,
      }
    : { type: "message", role: "assistant", content: [{ type: "output_text", text }], id };
  send("response.created", { response: { id } });
  send("response.output_item.added", { output_index: 0, item });
  send("response.output_item.done", { output_index: 0, item });
  send("response.completed", { response: { id, status: "completed", output: [item] } });
}

export async function models(t, respond, failed) {
  const api = createServer(async (req, res) => {
    const agent = req.url.endsWith("/responses") ? "codex" : req.url.startsWith("/v1/messages?") ? "claude" : null;
    if (agent === null) return res.writeHead(404).end();
    try {
      let data = "";
      for await (const chunk of req) data += chunk;
      const { messages, input } = JSON.parse(data);
      // Codex inserts the PostToolUse context immediately before the tool output.
      const latest = (messages ?? input).at(-1);
      const context = latest.type === "function_call_output" && input.at(-2)?.role === "developer";
      const message = JSON.stringify(context ? input.slice(-2) : latest);
      const { command, text } = await respond(agent, message);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (type, body) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...body }) + "\n\n");
      (agent === "claude" ? claude : codex)(send, command, text, randomUUID());
      res.end();
    } catch (err) {
      failed(err);
      res.writeHead(400).end();
    }
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    api.closeAllConnections();
    api.close();
  });
  return "http://127.0.0.1:" + api.address().port;
}
