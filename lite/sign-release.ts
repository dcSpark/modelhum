// Signs a release's checksums, so that `handoff update` can tell that a release is the
// project's own before it runs anything from it.
//
//   node lite/sign-release.ts <tag> <checksums.txt>   writes <checksums.txt>.sig
//   node lite/sign-release.ts --public-key            prints the public key of the private key
//   node lite/sign-release.ts --new-key <file>        makes a private key in <file>, prints its public key
//
// The signature covers the release's tag and its checksums, so the files of one release cannot
// be passed off as another, such as an old release as the latest.
//
// The private key is an Ed25519 key in PEM, in HANDOFF_RELEASE_KEY. The public key is 32 bytes
// in base64. A client is built with it (see build-client.sh), and refuses an update whose
// checksums it did not sign. When HANDOFF_RELEASE_PUBLIC_KEY is set, signing fails unless the
// two keys belong together, so a release never ships clients that cannot update to it.

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

/** The public key of a private key, as the client holds it: its 32 bytes in base64. */
export function publicKeyOf(privateKeyPem: string): string {
  const der = createPublicKey(createPrivateKey(privateKeyPem)).export({ format: "der", type: "spki" });
  return der.subarray(der.length - 32).toString("base64");
}

/** What is signed for a release: a line with its tag, then its checksums. The client builds the same. */
export const signedBytes = (tag: string, checksums: Uint8Array) => Buffer.concat([Buffer.from(`handoff release ${tag}\n`), checksums]);

/** The signature of a release, in base64. */
export function signRelease(tag: string, checksums: Uint8Array, privateKeyPem: string): string {
  return sign(null, signedBytes(tag, checksums), createPrivateKey(privateKeyPem)).toString("base64");
}

export function newPrivateKey(): string {
  return generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }) as string;
}

function main(args: string[]): void {
  const [first, second] = args;
  if (first === "--new-key" && second) {
    const pem = newPrivateKey();
    writeFileSync(second, pem, { mode: 0o600, flag: "wx" });
    console.log(`Wrote a private key to ${second}. Its public key is ${publicKeyOf(pem)}`);
    return;
  }
  const pem = process.env.HANDOFF_RELEASE_KEY ?? "";
  if (pem === "") throw new Error("HANDOFF_RELEASE_KEY is not set");
  const publicKey = publicKeyOf(pem);
  if (first === "--public-key") return console.log(publicKey);
  if (!first || !second || !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(first)) {
    throw new Error("usage: node lite/sign-release.ts <tag> <checksums.txt> | --public-key | --new-key <file>");
  }
  const built = process.env.HANDOFF_RELEASE_PUBLIC_KEY ?? "";
  if (built !== "" && built !== publicKey) {
    throw new Error(`the clients of this release were built with the public key ${built}, and HANDOFF_RELEASE_KEY is the private key of ${publicKey}`);
  }
  writeFileSync(`${second}.sig`, `${signRelease(first, readFileSync(second), pem)}\n`);
  console.log(`Signed ${second} as release ${first} with the key ${publicKey}`);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`sign-release: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
