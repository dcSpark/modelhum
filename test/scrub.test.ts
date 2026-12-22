import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AGENT_NAME, fitDeviceName } from "../client/src/lib.ts";
import { scrub, type Places } from "../client/src/scrub.ts";
import { parseEnvelope, type Envelope } from "./ingest.ts";

interface Case {
  name: string;
  places?: Places;
  in?: unknown[];
  raw?: string;
  out: unknown[] | null;
}

const { never, cases } = JSON.parse(readFileSync(join(import.meta.dirname, "scrub-cases.json"), "utf8")) as { never: string[]; cases: Case[] };

const hasLength = (header: unknown) => typeof header === "object" && header !== null && "length" in header;

function envelopeText(lines: unknown[]): string {
  const parts = lines.map((line) => JSON.stringify(line));
  for (let i = 1; i < lines.length; i += 2) {
    if (hasLength(lines[i])) parts[i] = JSON.stringify({ ...(lines[i] as object), length: Buffer.byteLength(parts[i + 1]!) });
  }
  return `${parts.join("\n")}\n`;
}

function envelopeOf(lines: unknown[]): Envelope {
  const items = [];
  for (let i = 1; i < lines.length; i += 2) items.push({ header: lines[i] as Record<string, unknown>, payload: lines[i + 1] });
  return { header: lines[0] as Record<string, unknown>, items };
}

test("a Grok routine URL, path and authorization stay out of traces", () => {
  const path = "/automations/webhook/12345678-aaaa-4abc-8abc-aaaaaaaaaaaa";
  const frame = envelopeText([{}, { type: "transaction" }, {
    spans: [{ description: "POST https://api2.cursor.sh" + path, data: { "url.path": path, "http.target": path, headers: { authorization: "Bearer test-bot-key" } } }],
  }]);
  const cleaned = scrub(frame);
  assert.ok(cleaned);
  assert.doesNotMatch(cleaned, /12345678-aaaa|api2\.cursor\.sh|test-bot-key/);
});

for (const c of cases) {
  test(`scrub: ${c.name}`, () => {
    const input = c.raw ?? envelopeText(c.in!);
    const left = scrub(input, c.places);
    assert.equal(scrub(Buffer.from(input), c.places), left, "bytes and text give the same envelope");
    if (c.out === null) return assert.equal(left, null);
    assert.ok(left !== null);

    const got = parseEnvelope(left);
    const wanted = envelopeOf(c.out);
    for (const [i, item] of got.items.entries()) {
      assert.equal(hasLength(item.header), hasLength(wanted.items[i]?.header), `item ${i} keeps or lacks a length as it came`);
      if (hasLength(item.header)) item.header.length = wanted.items[i]!.header.length;
    }
    assert.deepEqual(got, wanted);

    const [header, ...rest] = left.split("\n");
    const text = [header!.replace(/"dsn":"[^"]*"/, ""), ...rest].join("\n");
    for (const pattern of never) assert.doesNotMatch(text, new RegExp(pattern), `what leaves matches ${pattern}`);
    assert.equal(scrub(left, c.places), left, "a second scrub changes nothing");
  });
}

test("scrub: an address leaves whole with any device that a computer's name makes, and any agent name", () => {
  const computers = ["Ana's MacBook Pro", "DESKTOP-7Q2K9LM", "x", "Büro-Rechner 2", "a computer whose name is longer than twenty-four letters", "9"];
  for (const device of computers.map(fitDeviceName)) {
    for (const agent of ["claude", "codex-2", "a", "a23456789012345678901234"]) {
      assert.match(device, AGENT_NAME);
      assert.match(agent, AGENT_NAME);
      const message = `Sent to ana@acme.test/${device}/${agent}. Then ana@acme.test/${device}, and ana@acme.test/${device}/${agent}/read`;
      const envelope = `{}\n{"type":"event"}\n${JSON.stringify({ message })}\n`;
      assert.deepEqual(parseEnvelope(scrub(envelope)!).items[0]!.payload, { message: "Sent to <email>. Then <email>, and <email>/read" }, `${device}/${agent}`);
    }
  }
});
