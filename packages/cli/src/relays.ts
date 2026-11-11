import { fromB64 } from "@handoff/protocol";

// MVP-NET-4: response keys built into this release. The development key is trusted only for
// plain-HTTP relays on the developer's own machine or the test compose network.
const DEV_KEY = "osTSX34mvATIamTtR3+2RlnVx/DxpeyVgJMSXw1rdr0=";
const DEV_HOSTS = new Set(["localhost", "127.0.0.1", "relay"]);

export function responseKeysFor(relayUrl: string): Uint8Array[] {
  const u = new URL(relayUrl);
  if (u.protocol === "http:" && DEV_HOSTS.has(u.hostname)) return [fromB64(DEV_KEY)];
  throw new Error(`no built-in response key for relay ${u.origin}`);
}

export const DEFAULT_RELAY = "http://relay:8080";
