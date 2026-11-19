import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { signedChecksums } from "../../client/src/release.ts";

const [tag, folder] = process.argv.slice(2);
if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(tag) || !folder) throw Error("expected a release tag and a directory");
const secret = process.env.HANDOFF_RELEASE_SIGNING_KEY;
if (!secret) throw Error("Set HANDOFF_RELEASE_SIGNING_KEY before publishing a release");
const privateKey = createPrivateKey({ key: Buffer.from(secret, "base64"), type: "pkcs8", format: "der" });
const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
if (privateKey.asymmetricKeyType !== "ed25519" || publicKey !== process.env.HANDOFF_RELEASE_PUBLIC_KEY) {
  throw Error("The release signing key does not match the Ed25519 publisher key built into the clients");
}
const checksums = readFileSync(join(folder, "checksums.txt"));
writeFileSync(join(folder, "checksums.sig"), sign(null, signedChecksums(tag, checksums), privateKey));
