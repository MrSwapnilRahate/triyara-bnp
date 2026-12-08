import { createHash } from 'node:crypto'

import { prisma } from './client'

/**
 * Runs work while holding a database-wide lock, or not at all.
 *
 * A scheduled job is invoked over HTTP, and nothing about HTTP promises it
 * happens once: a platform may retry a timed-out request, a deploy may overlap
 * two regions, and an operator may trigger a run by hand while the timer fires.
 * The expiry sweeps are individually idempotent - they select only records that
 * are due - but two passes crossing still duplicates the work and the events
 * they emit, and the verification sweep would write two history rows for one
 * lapse.
 *
 * A Postgres advisory lock is the cheapest answer that actually holds across
 * instances. It lives in the database every instance already shares, costs no
 * table, and is released automatically when the session ends - so a crashed job
 * cannot wedge the lock, which is the failure mode a lock row in a table has.
 *
 * `pg_try_advisory_lock` rather than `pg_advisory_lock`: a second runner should
 * be told the work is already happening and stop, not queue up behind it and
 * run the same sweep a moment later.
 *
 * The transaction-scoped variant is used so the lock is tied to the
 * transaction's own connection. With a pooled client there is no other way to
 * be sure the release runs on the connection that took the lock.
 */

/** Turns a name into the 64-bit key Postgres wants, stably across processes. */
function lockKey(name: string): bigint {
  // The first 8 bytes of the digest, read as a signed 64-bit integer, which is
  // the domain `pg_try_advisory_xact_lock` accepts.
  return BigInt.asIntN(
    64,
    BigInt('0x' + createHash('sha256').update(name).digest('hex').slice(0, 16)),
  )
}

export interface AdvisoryLockOutcome<T> {
  /** False when another runner held the lock; `result` is then absent. */
  readonly acquired: boolean
  readonly result?: T
}

/**
 * Takes the named lock and runs `work`, or returns `acquired: false`.
 *
 * `work` runs inside the transaction that holds the lock, so anything it does
 * through the given client is covered by it. The sweeps use their own
 * repositories rather than this client - they are long and should not be one
 * transaction - and the lock still does its job, because it is held for the
 * duration either way.
 */
export async function withAdvisoryLock<T>(
  name: string,
  work: () => Promise<T>,
  options: { timeoutMs?: number } = {},
): Promise<AdvisoryLockOutcome<T>> {
  const key = lockKey(name)

  return prisma.$transaction(
    async (tx) => {
      const [{ locked }] = await tx.$queryRaw<
        [{ locked: boolean }]
      >`SELECT pg_try_advisory_xact_lock(${key}::bigint) AS "locked"`

      if (!locked) return { acquired: false }

      return { acquired: true, result: await work() }
    },
    // A sweep across every tenant is not a quick query, and the default
    // interactive-transaction timeout would abort it part-way.
    { timeout: options.timeoutMs ?? 120_000, maxWait: 5_000 },
  )
}
