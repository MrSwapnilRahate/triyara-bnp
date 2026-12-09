import { timingSafeEqual } from 'node:crypto'

import { withAdvisoryLock } from '@triyara/db'
import { logger } from '@triyara/lib'
import { NextResponse } from 'next/server'

import { logServerError, pathOf } from '@/lib/error-log'
import { expirySweepService } from '@/lib/expiry-sweep-service'

/**
 * GET /api/cron/expiry - the scheduled pass that lets time change a status.
 *
 * Three things in this product stop being true on a date rather than on a
 * click: a document reaches its expiry date, a verification reaches the end of
 * its validity, and an offer passes `validUntil`. All three already knew how to
 * lapse and nothing ever called them, so none of it happened. This is the
 * trigger; the rules stay in core.
 *
 * GET because that is what Vercel Cron issues. It is not a safe method here,
 * which is a wart of the platform rather than a choice - the protections that
 * matter are the shared secret below and the lock, not the verb.
 *
 * Not under /api/v1: that namespace is the application's own API, documented
 * and session-authenticated. This is operational plumbing with a different
 * caller and a different credential, and mixing the two would mean one of them
 * had to accept the other's authentication.
 */

// Never cached, never prerendered. A cached sweep would report the previous
// run's figures and do nothing.
export const dynamic = 'force-dynamic'

/**
 * Whether this request carries the scheduler's credential.
 *
 * Compared in constant time. The comparison is short and the secret is not
 * guessable in one request, but a length-independent compare is free here and
 * removes the question.
 *
 * An unset CRON_SECRET refuses every request rather than allowing them. The
 * alternative - open when unconfigured - would mean a deployment that forgot
 * the variable exposed a job that writes to every tenant, and it would look
 * like it was working.
 */
function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false

  const offered = req.headers.get('authorization') ?? ''
  const expected = `Bearer ${secret}`

  const a = Buffer.from(offered)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export async function GET(req: Request) {
  const requestId = req.headers.get('x-request-id') ?? crypto.randomUUID()

  if (!authorized(req)) {
    // Deliberately says nothing about whether the secret is unset or wrong.
    logger.warn({ requestId, path: pathOf(req.url) }, 'cron.unauthorized')
    return NextResponse.json(
      {
        success: false,
        data: null,
        meta: { requestId },
        errors: [{ code: 'UNAUTHENTICATED', message: 'Not authenticated' }],
      },
      { status: 401, headers: { 'cache-control': 'no-store' } },
    )
  }

  try {
    // One runner at a time, across every instance. The sweeps are each
    // idempotent, so an overlap would not corrupt anything - but it would
    // duplicate the events they emit and the history rows the verification
    // sweep writes. See packages/db/src/advisory-lock.ts.
    const outcome = await withAdvisoryLock('expiry-sweep', () => expirySweepService.run(requestId))

    if (!outcome.acquired) {
      // 200, not an error. Another runner is already doing exactly this, which
      // is the system working; a scheduler that saw 5xx here would retry and
      // make the contention worse.
      logger.info({ requestId }, 'cron.expiry.already_running')
      return NextResponse.json(
        {
          success: true,
          data: { status: 'already-running' },
          meta: { requestId },
          errors: null,
        },
        { headers: { 'cache-control': 'no-store' } },
      )
    }

    const report = outcome.result!
    logger.info(
      {
        requestId,
        organizations: report.organizations,
        documents: report.documentsExpired,
        verifications: report.verificationsExpired,
        quotations: report.quotationsExpired,
        failed: report.failed,
      },
      'cron.expiry.completed',
    )

    return NextResponse.json(
      { success: true, data: report, meta: { requestId }, errors: null },
      { headers: { 'cache-control': 'no-store' } },
    )
  } catch (error) {
    logServerError(error, { requestId, method: req.method, path: pathOf(req.url) })
    return NextResponse.json(
      {
        success: false,
        data: null,
        meta: { requestId },
        errors: [{ code: 'INTERNAL', message: 'The expiry sweep failed.' }],
      },
      { status: 500, headers: { 'cache-control': 'no-store' } },
    )
  }
}
