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

export function models(scripts) {
  return createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const path = req.url.split("?")[0];
    const api = path.endsWith("/messages")
      ? "claude"
      : path.endsWith("/responses")
        ? "codex"
        : path.endsWith(":streamGenerateContent")
          ? "gemini"
          : null;
    if (!api) return res.writeHead(404).end();
    const body = JSON.parse(raw);
    const script = scripts[api];
    if (!script || script.requests.length >= 6) return res.writeHead(400).end();
    const id = randomUUID();
    const { command, text = "Finished." } = script;
    const history = body.messages ?? body.input ?? body.contents;
    const last = history.at(-1);
    const result =
      last.output ??
      last.content?.find?.((part) => part.type === "tool_result")?.content ??
      last.parts?.find((part) => part.functionResponse)?.functionResponse.response.output;
    if (result) script.results.push(result);
    script.requests.push(JSON.stringify(history));
    script.command = undefined;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (type, data) => res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
    if (api === "claude") claude(send, command, text, id);
    if (api === "codex") codex(send, command, text, id);
    if (api === "gemini") {
      const part = command ? { functionCall: { name: "run_shell_command", args: { command } } } : { text };
      res.write(
        "data: " + JSON.stringify({ candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP" }] }) + "\n\n",
      );
    }
    res.end();
  });
}
