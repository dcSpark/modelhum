import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scrub, type Places } from "../client/src/scrub.ts";
import { parseEnvelope, type Envelope } from "./ingest.ts";

/**
 * One case of test/scrub-cases.json. `in` and `out` list an envelope's lines as JSON: its header,
 * then each item's header and payload. An item header with a length gets the length of its payload
 * in `in`, and must have the right one in what scrub gives. `raw` is an envelope as text, for one
 * that a list cannot make. `out` is null when the envelope must not leave.
 */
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

    const text = left.replace(/"dsn":"[^"]*"/g, "");
    for (const pattern of never) assert.doesNotMatch(text, new RegExp(pattern), `what leaves matches ${pattern}`);
    assert.equal(scrub(left, c.places), left, "a second scrub changes nothing");
  });
}
