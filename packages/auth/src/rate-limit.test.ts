import { describe, expect, it } from 'vitest'

import { createInMemoryRateLimiter } from './rate-limit'

describe('rate limiter', () => {
  it('allows up to the limit then blocks', () => {
    const rl = createInMemoryRateLimiter(2, 1000)
    expect(rl.check('k').allowed).toBe(true)
    expect(rl.check('k').allowed).toBe(true)
    expect(rl.check('k').allowed).toBe(false)
    expect(rl.check('other').allowed).toBe(true)
  })

  it('gives a key its full allowance back when it is reset', () => {
    const rl = createInMemoryRateLimiter(2, 1000)
    rl.check('k')
    rl.check('k')
    expect(rl.check('k').allowed).toBe(false)

    rl.reset('k')

    expect(rl.check('k').allowed).toBe(true)
    expect(rl.check('k').allowed).toBe(true)
    expect(rl.check('k').allowed).toBe(false)
  })

  it('resets one key without touching another', () => {
    const rl = createInMemoryRateLimiter(1, 1000)
    rl.check('a')
    rl.check('b')

    rl.reset('a')

    expect(rl.check('a').allowed).toBe(true)
    expect(rl.check('b').allowed).toBe(false)
  })

  // The reason `reset` exists: a limiter guarding a password must count failed
  // attempts, not attempts. Signing in correctly over and over is not what it
  // is protecting against, and must never lock the account.
  it('never blocks a key that keeps succeeding', () => {
    const rl = createInMemoryRateLimiter(2, 1000)

    for (let attempt = 0; attempt < 10; attempt++) {
      expect(rl.check('k').allowed).toBe(true)
      rl.reset('k')
    }
  })
})
