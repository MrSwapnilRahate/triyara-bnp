import type { AuthContext } from '@triyara/auth'
import { describe, expect, it } from 'vitest'

import {
  createExpirySweepService,
  EXPIRY_SWEEP_ACTOR_ID,
  type ExpirySweepDeps,
} from './expiry.service'

type Ctx = AuthContext & { requestId?: string }

function deps(over: Partial<ExpirySweepDeps> = {}): ExpirySweepDeps {
  return {
    organizations: { listIds: async () => ['org1'] },
    documents: { markExpired: async () => 0 },
    verifications: { markExpired: async () => 0 },
    quotations: { expireDue: async () => ({ due: 0, expired: 0, skipped: 0 }) },
    ...over,
  }
}

describe('scheduled expiry sweep', () => {
  it('totals what every tenant expired', async () => {
    const svc = createExpirySweepService(
      deps({
        organizations: { listIds: async () => ['org1', 'org2'] },
        documents: { markExpired: async () => 2 },
        verifications: { markExpired: async () => 1 },
        quotations: { expireDue: async () => ({ due: 4, expired: 3, skipped: 1 }) },
      }),
    )

    const report = await svc.run('req1')

    expect(report.organizations).toBe(2)
    expect(report.documentsExpired).toBe(4)
    expect(report.verificationsExpired).toBe(2)
    expect(report.quotationsExpired).toBe(6)
    expect(report.failed).toBe(0)
  })

  it('scopes every sweep to one tenant at a time', async () => {
    const seen: string[] = []
    const record = async (ctx: Ctx) => {
      seen.push(ctx.organizationId)
      expect(ctx.user.organizationId).toBe(ctx.organizationId)
      return 0
    }
    const svc = createExpirySweepService(
      deps({
        organizations: { listIds: async () => ['org1', 'org2'] },
        documents: { markExpired: record },
      }),
    )

    await svc.run('req1')

    expect(seen).toEqual(['org1', 'org2'])
  })

  it('acts as the system actor, never as a person', async () => {
    let actor = ''
    const svc = createExpirySweepService(
      deps({
        documents: {
          markExpired: async (ctx: Ctx) => {
            actor = ctx.user.id
            return 0
          },
        },
      }),
    )

    await svc.run('req1')

    expect(actor).toBe(EXPIRY_SWEEP_ACTOR_ID)
    // A sentinel, so nothing can sign in as it or be mistaken for it in an
    // audit trail.
    expect(actor.startsWith('system:')).toBe(true)
  })

  it('keeps sweeping other tenants when one of them throws', async () => {
    const svc = createExpirySweepService(
      deps({
        organizations: { listIds: async () => ['bad', 'good'] },
        documents: {
          markExpired: async (ctx: Ctx) => {
            if (ctx.organizationId === 'bad') throw new Error('database said no')
            return 5
          },
        },
      }),
    )

    const report = await svc.run('req1')

    // The point of the whole test: one tenant's bad row must not stop the job,
    // or the job stops running for everybody.
    expect(report.failed).toBe(1)
    expect(report.documentsExpired).toBe(5)
    expect(report.results.find((r) => r.organizationId === 'bad')?.error).toContain(
      'database said no',
    )
    expect(report.results.find((r) => r.organizationId === 'good')?.error).toBeUndefined()
  })

  it('runs documents before verifications, so a lapsed document is seen as lapsed', async () => {
    const order: string[] = []
    const svc = createExpirySweepService(
      deps({
        documents: {
          markExpired: async () => {
            order.push('documents')
            return 0
          },
        },
        verifications: {
          markExpired: async () => {
            order.push('verifications')
            return 0
          },
        },
        quotations: {
          expireDue: async () => {
            order.push('quotations')
            return { due: 0, expired: 0, skipped: 0 }
          },
        },
      }),
    )

    await svc.run('req1')

    expect(order).toEqual(['documents', 'verifications', 'quotations'])
  })

  it('is a no-op when nothing is due, however often it runs', async () => {
    let calls = 0
    const svc = createExpirySweepService(
      deps({
        documents: {
          markExpired: async () => {
            calls += 1
            return 0
          },
        },
      }),
    )

    const first = await svc.run('req1')
    const second = await svc.run('req2')

    expect(first).toEqual(second)
    expect(first.documentsExpired).toBe(0)
    expect(calls).toBe(2)
  })

  it('does nothing at all when there are no tenants', async () => {
    const svc = createExpirySweepService(deps({ organizations: { listIds: async () => [] } }))

    const report = await svc.run('req1')

    expect(report).toMatchObject({ organizations: 0, failed: 0, results: [] })
  })

  it('carries the request id into every sweep, so one run is traceable', async () => {
    const ids: Array<string | undefined> = []
    const svc = createExpirySweepService(
      deps({
        organizations: { listIds: async () => ['org1', 'org2'] },
        verifications: {
          markExpired: async (ctx: Ctx) => {
            ids.push(ctx.requestId)
            return 0
          },
        },
      }),
    )

    await svc.run('trace-me')

    expect(ids).toEqual(['trace-me', 'trace-me'])
  })
})
