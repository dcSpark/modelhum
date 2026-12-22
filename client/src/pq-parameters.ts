export const PQ_BYTES = {
  kemSeed: 64,
  kemPublic: 1184,
  kemCiphertext: 1088,
  kemShared: 32,
  sigSeed: 32,
  sigPublic: 1952,
  signature: 3309,
} as const;

export class PqError extends Error {}
