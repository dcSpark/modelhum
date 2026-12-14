import assert from "node:assert/strict";
import { decided } from "../client/src/keys.ts";
import { readyAsMachine } from "../client/src/lib.ts";
import { newAgentKeys, publicKeysOf } from "../client/src/seal.ts";
import type { Pin } from "../client/src/trust.ts";

assert(process.env.MODELHUM_HOME);
const index = process.argv[2];
assert(index && /^[0-9]+$/.test(index));
const email = "c" + index + "@acme.test";
const pin: Pin = {
  keys: publicKeysOf(newAgentKeys()),
  email,
  address: email + "/dev/main",
  comparison: "unchecked",
  statedAt: "",
};
await decided(await readyAsMachine(), (pins) => ({ do: "first use", pins: [...pins, pin] }));
