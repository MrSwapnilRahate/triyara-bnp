import { describe, expect, it, vi } from 'vitest'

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

  it('peek reports the limit without spending it', () => {
    const rl = createInMemoryRateLimiter(2, 1000)
    for (let i = 0; i < 20; i++) expect(rl.peek('k').allowed).toBe(true)

    // Twenty peeks later the allowance is untouched.
    expect(rl.check('k').allowed).toBe(true)
    expect(rl.check('k').allowed).toBe(true)
    expect(rl.peek('k').allowed).toBe(false)
  })

  // A refused caller must not be able to hold their own block open. `check`
  // records every attempt, so retrying while blocked kept pushing the window
  // forward and the wait never elapsed; `peek` is what the guard asks with.
  it('peeking while blocked does not extend the block', () => {
    let now = 1_000_000
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const rl = createInMemoryRateLimiter(2, 1000)
      rl.record('k')
      rl.record('k')
      expect(rl.peek('k').allowed).toBe(false)

      // Retry repeatedly, as somebody staring at the error would.
      for (let i = 0; i < 5; i++) {
        now += 100
        expect(rl.peek('k').allowed).toBe(false)
      }

      // Past the window measured from the real attempts, not from the retries.
      now += 901
      expect(rl.peek('k').allowed).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('record counts an attempt without being asked anything', () => {
    const rl = createInMemoryRateLimiter(1, 1000)
    rl.record('k')
    expect(rl.peek('k').allowed).toBe(false)
  })
})
