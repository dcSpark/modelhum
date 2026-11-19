/** The release signature binds these exact checksum bytes to the tag they were published under. */
export const signedChecksums = (tag: string, checksums: Buffer): Buffer =>
  Buffer.concat([Buffer.from(`Handoff release ${tag}\n`), checksums]);
