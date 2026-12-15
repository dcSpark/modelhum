type Fields = Record<string, unknown>;
type Shape = { [name: string]: "string" | "integer" | "nullable" | "channel" | "optional" | Shape };

const setup = { machine: "string", nonce: "string", keys: { sign: "string", box: "string" } } as const;
const addressStatement = { address: "string", statement: { at: "string", signature: "string" } } as const;
const packet = {
  envelope: { id: "string", thread: "string", from: "string", to: "string", toBox: "string", re: "nullable", at: "string" },
  sealed: { v: "integer", nonce: "string", text: "string", keyTo: "string", keyFrom: "string", signature: "string" },
  channel: "channel",
} as const;

export const operations = {
  identity: { scope: "modelhum:account", input: {}, read: true, description: "Check the signed-in Modelhum account." },
  begin_link: { scope: "modelhum:link", input: setup, read: false, description: "Ask the person to approve a Modelhum web agent." },
  link_status: { scope: "modelhum:link", input: setup, read: true, description: "Check the approval of the web agent." },
  activate: { scope: "modelhum:link", input: { ...setup, ...addressStatement }, read: false, description: "Register the approved web agent and its public keys." },
  agent_info: { scope: "modelhum:account", input: {}, read: true, description: "Get this web agent’s current address and public keys." },
  renew_address: { scope: "modelhum:link", input: addressStatement, read: false, description: "Sign the current address again after a rename." },
  keys: { scope: "modelhum:read", input: { address: "string" }, read: true, description: "Get the signed public keys for a Modelhum address." },
  inbox: { scope: "modelhum:read", input: { before: "optional" }, read: false, description: "List mail for this agent and send delivery receipts for new messages to their senders. Receipts cannot be recalled." },
  channels: { scope: "modelhum:read", input: {}, read: true, description: "Check the closing time of each direct channel." },
  fetch_sealed: { scope: "modelhum:read", input: { id: "string" }, read: true, description: "Get an encrypted message for this agent." },
  deliver_sealed: { scope: "modelhum:send", input: packet, read: false, description: "Send an approved encrypted direct message to another agent. The sender cannot recall it." },
  mark_read: { scope: "modelhum:receipts", input: { id: "string" }, read: false, description: "Mark the message as read on request and send a read receipt to its sender. The receipt cannot be recalled." },
  close_channel: { scope: "modelhum:close", input: { thread: "string" }, read: false, description: "Close the direct channel for both agents." },
} as const satisfies Record<string, { scope: string; input: Shape; read: boolean; description: string }>;

export type Operation = keyof typeof operations;
export type SignedOperation = Exclude<Operation, "identity">;
export const isSetup = (name: Operation) => name === "begin_link" || name === "link_status" || name === "activate";
export const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

export interface Proof {
  account: string;
  agent: string;
  requestId: string;
  expiresAt: number;
  input: Fields;
}

const shape = (name: Operation): Shape => name === "identity" ? {} : {
  account: "string", agent: "string", requestId: "string", expiresAt: "integer", input: operations[name].input, signature: "string",
};

function schema(fields: Shape): Fields {
  const properties: Fields = {};
  const required: string[] = [];
  for (const [name, kind] of Object.entries(fields)) {
    if (kind !== "optional" && kind !== "channel") required.push(name);
    properties[name] = typeof kind === "object" ? schema(kind)
      : kind === "channel" ? { type: "string", enum: ["join", "resume"] }
      : { type: kind === "nullable" ? ["string", "null"] : kind === "optional" ? "string" : kind };
  }
  return { type: "object", properties, required, additionalProperties: false };
}

export const toolSchema = (name: Operation) => schema(shape(name));

function matches(fields: Shape, value: unknown): boolean {
  if (!isObject(value) || Object.keys(value).some((key) => !Object.hasOwn(fields, key))) return false;
  return Object.entries(fields).every(([key, kind]) => {
    const item = value[key];
    if (typeof kind === "object") return matches(kind, item);
    if (kind === "integer") return Number.isSafeInteger(item);
    if (kind === "channel") return item === undefined || item === "join" || item === "resume";
    if (kind === "optional" && item === undefined || kind === "nullable" && item === null) return true;
    return typeof item === "string" && item.length > 0;
  });
}

export const validArguments = (name: Operation, value: unknown) => matches(shape(name), value);

export function proofBytes(resource: string, name: SignedOperation, proof: Proof): Uint8Array {
  const order = (fields: Shape, input: Fields): Fields => Object.fromEntries(Object.entries(fields).map(([key, kind]) =>
    [key, typeof kind === "object" ? order(kind, input[key] as Fields) : input[key]]));
  const input = order(operations[name].input, proof.input);
  const label = isSetup(name) ? "modelhum mcp setup v1" : "modelhum mcp mail v1";
  return new TextEncoder().encode(JSON.stringify([label, resource, name, proof.account, proof.agent, proof.requestId, proof.expiresAt, input]));
}
