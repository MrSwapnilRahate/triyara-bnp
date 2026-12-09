export interface RateLimiter {
  /**
   * Records an attempt and says whether it is within the limit.
   *
   * For limiters that ration a resource - writes, public submissions - this is
   * the whole interface: every attempt counts, and one made while over the
   * limit counts too.
   */
  check(key: string): { allowed: boolean; remaining: number; resetAt: number }
  /**
   * Says whether a key is within the limit, recording nothing.
   *
   * For a limiter guarding a secret, the attempts worth counting are the failed
   * ones, and whether an attempt failed is not known when it arrives. Such a
   * caller asks with `peek`, then `record`s only the failures and `reset`s on
   * success.
   *
   * Asking without recording also stops a refused caller from holding their own
   * block open: `check` would push another timestamp on every rejected retry,
   * so a sliding window never elapsed for anyone who kept trying.
   */
  peek(key: string): { allowed: boolean; remaining: number; resetAt: number }
  /** Records an attempt without asking anything. */
  record(key: string): void
  /**
   * Forgets a key's attempts, so it starts again with its full allowance.
   *
   * Called when an attempt turns out to have been legitimate. Callers rationing
   * a resource simply never call it.
   */
  reset(key: string): void
}

// In-memory sliding-window limiter. Fine for a single instance / dev; swap for a
// Redis-backed limiter (TRY-BNP-TDR-01) in multi-instance production.
export function createInMemoryRateLimiter(limit: number, windowMs: number): RateLimiter {
  const hits = new Map<string, number[]>()

  /** The attempts still inside the window, as of now. */
  function recent(key: string, now: number): number[] {
    const windowStart = now - windowMs
    return (hits.get(key) ?? []).filter((t) => t > windowStart)
  }

  function verdict(count: number, now: number) {
    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      resetAt: now + windowMs,
    }
  }

  return {
    check(key: string) {
      const now = Date.now()
      const kept = recent(key, now)
      kept.push(now)
      hits.set(key, kept)
      return verdict(kept.length, now)
    },

    peek(key: string) {
      const now = Date.now()
      const kept = recent(key, now)
      hits.set(key, kept)
      // `+ 1` because this answers "may the attempt now arriving proceed",
      // which is the same question `check` answers after recording it.
      return verdict(kept.length + 1, now)
    },

    record(key: string) {
      const now = Date.now()
      const kept = recent(key, now)
      kept.push(now)
      hits.set(key, kept)
    },

    reset(key: string) {
      hits.delete(key)
    },
  }
}
