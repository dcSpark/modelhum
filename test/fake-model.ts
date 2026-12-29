// A model API on this computer that plays a script in place of an AI model. Claude Code, Codex and
// Antigravity each talk to it in their own format, so a test runs the real CLIs and spends no tokens.
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

/**
 * What the model does next: run a shell command, or end its turn with a text. `tokens` is the context size that it reports.
 * Antigravity puts a command in the background after 10 seconds, and gives the result as a prompt when the turn has ended.
 */
export type Step = { run: string; tokens?: number } | { say: string };
/** Each step gives back what the CLI told the model since: the command's output or the next prompt, with what hooks added. */
export type Script = Generator<Step, void, string> | AsyncGenerator<Step, void, string>;
/** The scripts by the API key that a CLI sends. Each conversation under a key plays its own copy, from its first prompt. */
export type Scripts = Record<string, (prompt: string) => Script>;

type Json = { [key: string]: any };
type Event = { type?: string; [key: string]: unknown };
type Format = {
  key(headers: IncomingHttpHeaders): string | undefined;
  /** Antigravity names no conversation in its requests. */
  conversation(headers: IncomingHttpHeaders): string | undefined;
  hasShell(body: Json): boolean;
  /** The items of the conversation, oldest first. */
  items(body: Json): Json[];
  byModel(item: Json): boolean;
  reply(step: Step, id: string, body: Json): Event[];
};

const header = (headers: IncomingHttpHeaders, name: string) => headers[name]?.toString();
const bearer = (headers: IncomingHttpHeaders) => headers.authorization?.replace(/^Bearer /, "");

const claude: Format = {
  key: (headers) => header(headers, "x-api-key") ?? bearer(headers),
  conversation: (headers) => header(headers, "x-claude-code-session-id"),
  // Claude Code compacts a conversation with its tools in the request, and says that the model can not use them. A system message can follow that prompt.
  hasShell: (body) => body.tools?.some((tool: Json) => tool.name === "Bash") && !JSON.stringify(body.messages.findLast((item: Json) => item.role === "user")).includes("Respond with TEXT ONLY"),
  items: (body) => body.messages,
  byModel: (item) => item.role === "assistant",
  reply(step, id, body) {
    const run = "run" in step;
    return [
      { type: "message_start", message: { id: `msg_${id}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: (run && step.tokens) || 50, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: run ? { type: "tool_use", id: `toolu_${id}`, name: "Bash", input: {} } : { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: run ? { type: "input_json_delta", partial_json: JSON.stringify({ command: step.run }) } : { type: "text_delta", text: step.say } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: run ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } },
      { type: "message_stop" },
    ];
  },
};

const codex: Format = {
  key: bearer,
  conversation: (headers) => header(headers, "thread-id"),
  // Newer models get their tools as an item of the input.
  hasShell: (body) => JSON.stringify([body.tools, body.input.filter((item: Json) => item.type === "additional_tools")]).includes("exec_command"),
  items: (body) => body.input.filter((item: Json) => item.type !== "additional_tools"),
  byModel: (item) => item.type === "function_call" || item.type === "reasoning" || item.role === "assistant",
  reply(step, id, body) {
    const item = "run" in step
      ? { type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: "exec_command", arguments: JSON.stringify({ cmd: step.run, login: false, yield_time_ms: 30_000 }) }
      : { type: "message", id: `msg_${id}`, role: "assistant", content: [{ type: "output_text", text: step.say, annotations: [] }] };
    const response = { id: `resp_${id}`, object: "response", model: body.model };
    return [
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { ...response, status: "completed", output: [item], usage: { input_tokens: 50, output_tokens: 10, total_tokens: 60 } } },
    ];
  },
};

const antigravity: Format = {
  key: (headers) => header(headers, "x-goog-api-key"),
  conversation: () => undefined,
  hasShell: (body) => body.tools?.some((tool: Json) => tool.functionDeclarations?.some((one: Json) => one.name === "run_command")),
  items: (body) => body.contents,
  // Antigravity gives a command's output the role "model" too.
  byModel: (item) => item.role === "model" && !item.parts.some((part: Json) => part.functionResponse),
  reply(step, _id, body) {
    const part = "run" in step
      ? { functionCall: { name: "run_command", args: { CommandLine: step.run, WaitMsBeforeAsync: 10_000, toolSummary: "Command" } } }
      : { text: step.say };
    return [{ candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10, totalTokenCount: 60 }, modelVersion: body.model }];
  },
};

const formats: [RegExp, Format][] = [
  [/^\/v1\/messages(\?|$)/, claude],
  [/^\/v1\/responses(\?|$)/, codex],
  [/^\/v1beta\/models\/[^/]+:streamGenerateContent\?alt=sse$/, antigravity],
];

/** Every text in a value. A command's output is a text or a list of texts, by the format and the CLI. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (value === null || typeof value !== "object") return [];
  const { content, text, output, parts, functionResponse, response, error } = value as Json;
  return [content, text, output, parts, functionResponse, response, error].flatMap(texts);
}

function heard({ items, byModel }: Format, body: Json): string {
  const all = items(body);
  return texts(all.slice(all.findLastIndex(byModel) + 1)).join("\n");
}

/** How each CLI reaches the server with a key: Codex takes its provider from arguments, the others from the environment. */
export const claudeOn = (url: string, key: string) => ({ ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: key, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
export const antigravityOn = (url: string, key: string) => ({ GOOGLE_GEMINI_BASE_URL: url, GEMINI_API_KEY: key });
export const codexOn = (url: string, key: string) => [
  // With no network, Codex waits 10 seconds at its exit to send them.
  "-c", "analytics.enabled=false",
  "-c", 'model_provider="fake"',
  "-c", `model_providers.fake={name="fake",base_url="${url}/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0,http_headers={Authorization="Bearer ${key}"}}`,
];

export type FakeModel = {
  url: string;
  /** Rejects when a request does not fit a script, or when a script throws. */
  failed: Promise<never>;
  /** Stops the server. Throws what failed, and names the scripts that did not start or did not end. */
  stop(): Promise<void>;
};

/** Starts the server. Each request goes to a file in `record`, which a person can read when a test fails. */
export async function fakeModel(scripts: Scripts, record?: string): Promise<FakeModel> {
  if (record) mkdirSync(record, { recursive: true });
  const playing = new Map<string, { key: string; script: Script }>();
  const failed = Promise.withResolvers<never>();
  failed.promise.catch(() => {});
  let failure: unknown;
  let serial = 0;

  async function answer(url: string, headers: IncomingHttpHeaders, data: string): Promise<Event[]> {
    const id = String(++serial).padStart(4, "0");
    const format = formats.find(([path]) => path.test(url))?.[1];
    if (record) writeFileSync(join(record, `${id}.json`), JSON.stringify({ url, headers, body: format ? JSON.parse(data) : data }, null, 2));
    if (!format) throw new Error(`The model API has no ${url}.`);
    const body = JSON.parse(data);
    if (!format.hasShell(body)) return format.reply({ say: "<summary>A test of Modelhum.</summary>" }, id, body);
    const key = format.key(headers) ?? "";
    const open = scripts[key];
    if (!open) throw new Error(`No script has the key "${key}".`);
    const conversation = `${key} ${format.conversation(headers) ?? ""}`;
    const text = heard(format, body);
    const known = playing.get(conversation);
    const script = known?.script ?? open(text);
    if (!known) playing.set(conversation, { key, script });
    const step = await (known ? script.next(text) : script.next());
    if (step.done) throw new Error(`The script of "${key}" ended, but the model got another request:\n${text.slice(0, 2000)}`);
    return format.reply(step.value, id, body);
  }

  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const events = await answer(req.url ?? "", req.headers, Buffer.concat(chunks).toString());
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(events.map((event) => `${event.type ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`).join(""));
    } catch (error) {
      failure ??= error;
      failed.reject(error);
      // The CLIs try again after a 5xx.
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: String(error) } }));
    }
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    failed: failed.promise,
    async stop() {
      server.closeAllConnections();
      await new Promise<void>((closed) => server.close(() => closed()));
      if (failure) throw failure;
      const started = new Set([...playing.values()].map(({ key }) => key));
      const silent = Object.keys(scripts).filter((key) => !started.has(key));
      if (silent.length > 0) throw new Error(`No CLI used the scripts of ${silent.join(", ")}.`);
      for (const { key, script } of playing.values()) {
        if (!(await script.next("")).done) throw new Error(`The script of "${key}" has steps that no CLI asked for.`);
      }
    },
  };
}
