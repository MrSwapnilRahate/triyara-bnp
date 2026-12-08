export interface RateLimiter {
  check(key: string): { allowed: boolean; remaining: number; resetAt: number }
  /**
   * Forgets a key's attempts.
   *
   * For a limiter that guards an operation which can succeed or fail, the
   * attempts worth counting are the failed ones. `check` cannot know which it
   * was - the answer arrives afterwards - so the caller clears the key once the
   * attempt turns out to have been legitimate.
   *
   * Callers that are rationing a resource rather than guarding a secret, like
   * the write and public-submission limiters, simply never call this: for them
   * every attempt counts, successful or not.
   */
  reset(key: string): void
}

// In-memory sliding-window limiter. Fine for a single instance / dev; swap for a
// Redis-backed limiter (TRY-BNP-TDR-01) in multi-instance production.
export function createInMemoryRateLimiter(limit: number, windowMs: number): RateLimiter {
  const hits = new Map<string, number[]>()
  return {
    check(key: string) {
      const now = Date.now()
      const windowStart = now - windowMs
      const recent = (hits.get(key) ?? []).filter((t) => t > windowStart)
      recent.push(now)
      hits.set(key, recent)
      const allowed = recent.length <= limit
      return { allowed, remaining: Math.max(0, limit - recent.length), resetAt: now + windowMs }
    },

    reset(key: string) {
      hits.delete(key)
    },
  }
}
