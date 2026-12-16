import { lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIPv4 } from "node:net";

const ANSWER_BYTES = 4096;
const ANSWER_MS = 5_000;

// https://www.iana.org/assignments/iana-ipv4-special-registry and iana-ipv6-special-registry
const notPublic = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) notPublic.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) notPublic.addSubnet(net, bits, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export const isPublicAddress = (address: string): boolean =>
  isIPv4(address) ? !notPublic.check(address, "ipv4") : globalV6.check(address, "ipv6") && !notPublic.check(address, "ipv6");

type Found = { address: string; family: number };
type Resolve = (host: string, options: { all: true }, done: (error: Error | null, found: Found[]) => void) => void;

/** A lookup for node:https, so that the connection goes to an address that was checked and not to one of a later lookup. */
export function publicLookup(resolve: Resolve = lookup) {
  return (host: string, options: { all?: boolean }, done: (error: Error | null, address?: string | Found[], family?: number) => void): void =>
    resolve(host, { all: true }, (error, found) => {
      if (error) return done(error);
      if (found.length === 0 || !found.every(({ address }) => isPublicAddress(address))) return done(new Error("the address is not public"));
      if (options.all) return done(null, found);
      done(null, found[0]!.address, found[0]!.family);
    });
}

export type Post = (url: URL, headers: Record<string, string>, body: string) => Promise<{ status: number; text: string }>;

/** Sends a POST to a public address, follows no redirect, and gives the start of the answer. It throws when no answer comes. */
export const postPublic: Post = (url, headers, body) =>
  new Promise((resolve, reject) => {
    const call = request(url, { method: "POST", headers: { ...headers, "content-length": String(Buffer.byteLength(body)) }, lookup: publicLookup() as never, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const end = () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") });
      response.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size < ANSWER_BYTES) return;
        end();
        call.destroy();
      });
      response.on("end", end);
      response.on("error", reject);
    });
    const timer = setTimeout(() => call.destroy(new Error("timeout")), ANSWER_MS);
    call.on("close", () => clearTimeout(timer));
    call.on("error", reject);
    call.end(body);
  });
