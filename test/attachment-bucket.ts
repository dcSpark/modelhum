import assert from "node:assert/strict";
import type { AttachmentBucket } from "../relay/src/files.ts";

export class Bucket implements AttachmentBucket {
  objects = new Map<string, ArrayBuffer>();
  reads = 0;
  broken = false;
  failAtSize = Infinity;

  async put(key: string, bytes: ArrayBuffer, options: { onlyIf: { etagDoesNotMatch: "*" } }) {
    if (this.broken || this.objects.size === this.failAtSize) throw new Error("unavailable");
    assert.deepEqual(options, { onlyIf: { etagDoesNotMatch: "*" } });
    if (this.objects.has(key)) return null;
    this.objects.set(key, bytes);
    return {};
  }
  async get(key: string) {
    this.reads++;
    const bytes = this.objects.get(key);
    return bytes && { body: new Blob([bytes]).stream(), size: bytes.byteLength } || null;
  }
  async list({ prefix, limit }: { prefix: string; limit: number }) {
    const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const objects = keys.slice(0, Math.min(limit, 3)).map((key) => ({ key }));
    return { objects, truncated: keys.length > objects.length };
  }
  async delete(keys: string[]) {
    for (const key of keys) this.objects.delete(key);
  }
}
