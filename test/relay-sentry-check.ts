import { readFileSync, statSync } from "node:fs";
import type { Post } from "./ingest.ts";

const file = process.argv[2];
if (!file) {
  console.error("usage: node test/relay-sentry-check.ts <the --out file of test/ingest.ts>");
  process.exit(1);
}

const NEVER = (JSON.parse(readFileSync(new URL("./scrub-cases.json", import.meta.url), "utf8")) as { never: string[] }).never.map((pattern) => new RegExp(pattern, "i"));

/** The Worker sends after it answers, so the file can still grow when the tests end. */
async function settled(path: string): Promise<void> {
  let size = -1;
  for (let still = 0, waited = 0; still < 2_000 && waited < 30_000; waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const now = statSync(path).size;
    still = now === size ? still + 250 : 0;
    size = now;
  }
}

type Payload = { contexts?: { trace?: { op?: unknown } }; items?: { attributes?: Record<string, { value?: unknown }> }[] } | null;

/** The operation of each span in an item: a transaction holds its own, and a streamed span item (v2) holds a list. */
function operations(type: string, payload: Payload): unknown[] {
  if (type === "transaction") return [payload?.contexts?.trace?.op];
  if (type === "span") return (payload?.items ?? []).map((span) => span.attributes?.["sentry.op"]?.value);
  return [];
}

await settled(file);
const posts = readFileSync(file, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Post);
const problems: string[] = [];
const kinds = new Map<string, number>();
let spans = 0;
let requestSpans = 0;
for (const [i, post] of posts.entries()) {
  if ("problem" in post) {
    problems.push(`post ${i + 1} is not an envelope: ${post.problem}`);
    continue;
  }
  const text = JSON.stringify(post);
  for (const pattern of NEVER) if (pattern.test(text)) problems.push(`post ${i + 1} matches ${pattern}`);
  for (const item of post.items) {
    const type = String(item.header.type);
    kinds.set(type, (kinds.get(type) ?? 0) + 1);
    const ops = operations(type, item.payload as Payload);
    spans += ops.length;
    requestSpans += ops.filter((op) => op === "http.server").length;
  }
}
if (requestSpans === 0) problems.push("no envelope holds a span for a request (op http.server)");

console.log(`${posts.length} posts with ${[...kinds].map(([type, count]) => `${count} ${type} items`).join(", ") || "no items"}, ${spans} spans, ${requestSpans} of them for requests.`);
if (problems.length > 0) {
  console.error(`The relay sent what it must not, or sent no request trace:\n${problems.join("\n")}`);
  process.exit(1);
}
