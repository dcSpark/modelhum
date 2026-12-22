export const defaultLimit = { mode: "rolling", burst: 20, seconds: 10 } as const;

type Rolling = { mode: "rolling"; burst: number; seconds: number };

export interface WakeBucket {
  burst: number;
  seconds: number;
  through: number;
  updatedAt: number;
  fullAt: number;
}

export function isWakeBucket(value: unknown): value is WakeBucket {
  const b = value as Partial<WakeBucket> | null;
  return !!b && [b.burst, b.seconds, b.through, b.updatedAt, b.fullAt].every((n) => Number.isSafeInteger(n) && Number(n) >= 0);
}

/** A batch costs one refill interval. Its last sequence keeps concurrent inbox checks from paying twice. */
export function admitBatch(
  limit: Rolling,
  previous: WakeBucket | undefined,
  lastWake: number,
  lastHuman: number,
  now: number,
): { bucket: WakeBucket; retryAt?: number } {
  const { burst, seconds } = limit;
  const interval = seconds * 1000;
  let bucket = previous;
  if (!bucket || bucket.burst !== burst || bucket.seconds !== seconds || now < bucket.updatedAt ||
      bucket.fullAt > now + burst * interval || lastHuman > bucket.through) {
    bucket = { burst, seconds, through: Math.max(previous?.through ?? 0, lastHuman), updatedAt: now, fullAt: now };
  }
  if (lastWake <= bucket.through) return { bucket };
  const retryAt = bucket.fullAt - (burst - 1) * interval;
  if (retryAt > now) return { bucket, retryAt };
  return { bucket: { burst, seconds, through: lastWake, updatedAt: now, fullAt: Math.max(now, bucket.fullAt) + interval } };
}
