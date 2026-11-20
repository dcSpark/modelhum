import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// ITF writes a number as {"#bigint"}, a set as {"#set"}, a map as {"#map"}, and what was not
// picked in a step as the variant None.
function unpack(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(unpack);
  if ("#bigint" in value) return Number(value["#bigint"]);
  if ("#map" in value) {
    const entries = value["#map"];
    assert.ok(Array.isArray(entries));
    return Object.fromEntries(entries.map((entry: unknown) => {
      assert.ok(Array.isArray(entry) && entry.length === 2);
      return [String(unpack(entry[0])), unpack(entry[1])];
    }));
  }
  if ("#set" in value || "#tup" in value) {
    const items = "#set" in value ? value["#set"] : value["#tup"];
    assert.ok(Array.isArray(items));
    return items.map(unpack);
  }
  if ("tag" in value) {
    if (value.tag === "None") return undefined;
    if (value.tag === "Some" && "value" in value) return unpack(value.value);
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unpack(item)]));
}

export function readItfStates(file: string): unknown[] {
  const trace: unknown = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(trace && typeof trace === "object" && "states" in trace && Array.isArray(trace.states));
  return trace.states.map(unpack);
}
