import { buildAbilityFor, type Role } from '@triyara/auth'
import type {
  ExchangeRateRecord,
  PaymentTermRecord,
  QuotationReferenceRepository,
} from '@triyara/db'
import { ConflictError } from '@triyara/lib'
import { describe, expect, it } from 'vitest'

import {
  createQuotationReferenceService,
  type QuotationReferenceCtx,
} from './quotation-reference.service'

function ctxFor(roles: Role[]): QuotationReferenceCtx {
  const user = { id: 'u1', organizationId: 'org1', email: 'a@b.com', name: 'A', roles }
  return { user, organizationId: 'org1', ability: buildAbilityFor(roles), requestId: 'r1' }
}

const term = { id: 't1', code: 'NET30', version: 1, isActive: true } as PaymentTermRecord
const rate = { id: 'x1', fromCurrency: 'USD', toCurrency: 'INR' } as ExchangeRateRecord

function repo(over: Partial<QuotationReferenceRepository> = {}): QuotationReferenceRepository {
  return {
    createPaymentTerm: async () => term,
    findPaymentTerm: async () => term,
    findPaymentTermByCode: async () => term,
    listPaymentTerms: async () => ({ items: [term], nextCursor: null }),
    mutatePaymentTerm: async () => term,
    createExchangeRate: async () => rate,
    findExchangeRate: async () => rate,
    findRateOn: async () => rate,
    listExchangeRates: async () => ({ items: [rate], nextCursor: null }),
    closeExchangeRate: async () => rate,
    ...over,
  } as unknown as QuotationReferenceRepository
}

const service = (over: Partial<QuotationReferenceRepository> = {}) =>
  createQuotationReferenceService({ repo: repo(over) })

describe('payment terms', () => {
  it('lets anyone who can read a quotation read the terms it was priced on', async () => {
    const svc = service()
    for (const role of ['ADMIN', 'EXPORTER', 'VERIFIER', 'READ_ONLY'] as Role[]) {
      await expect(svc.listPaymentTerms(ctxFor([role]))).resolves.toMatchObject({
        items: [term],
      })
    }
  })

  it('lets only an administrator add one', async () => {
    const svc = service()
    const dto = { code: 'NET30', name: 'Net 30', isActive: true, sortOrder: 0 }

    await expect(svc.createPaymentTerm(ctxFor(['ADMIN']), dto)).resolves.toEqual(term)
    for (const role of ['EXPORTER', 'VERIFIER', 'READ_ONLY'] as Role[]) {
      await expect(svc.createPaymentTerm(ctxFor([role]), dto)).rejects.toThrow()
    }
  })

  it('lets only an administrator edit one', async () => {
    const svc = service()
    await expect(
      svc.updatePaymentTerm(ctxFor(['EXPORTER']), 't1', 1, { name: 'x' }),
    ).rejects.toThrow()
    await expect(svc.updatePaymentTerm(ctxFor(['ADMIN']), 't1', 1, { name: 'x' })).resolves.toEqual(
      term,
    )
  })

  it('passes the expected version through, so two editors cannot overwrite each other', async () => {
    let seen = -1
    const svc = service({
      mutatePaymentTerm: async (_ctx, _id, expectedVersion) => {
        seen = expectedVersion
        return term
      },
    })

    await svc.updatePaymentTerm(ctxFor(['ADMIN']), 't1', 9, { name: 'x' })

    expect(seen).toBe(9)
  })

  it('deactivates by flag, never by deleting the row', async () => {
    let patch: unknown
    const svc = service({
      mutatePaymentTerm: async (_ctx, _id, _v, data) => {
        patch = data
        return term
      },
    })

    await svc.setPaymentTermActive(ctxFor(['ADMIN']), 't1', 1, false)

    // Quotations reference these rows and must keep rendering the terms they
    // were sent with, so the row survives.
    expect(patch).toEqual({ isActive: false })
  })

  it('reports a missing term as not found rather than returning null', async () => {
    const svc = service({ findPaymentTerm: async () => null })
    await expect(svc.getPaymentTerm(ctxFor(['ADMIN']), 'nope')).rejects.toThrow(/not found/i)
  })

  it('never reads outside the caller tenant', async () => {
    let scope = ''
    const svc = service({
      listPaymentTerms: async (params) => {
        scope = params.organizationId
        return { items: [], nextCursor: null }
      },
    })

    await svc.listPaymentTerms(ctxFor(['ADMIN']))

    expect(scope).toBe('org1')
  })

  it('caps the page size however large a limit is asked for', async () => {
    let limit = 0
    const svc = service({
      listPaymentTerms: async (params) => {
        limit = params.limit
        return { items: [], nextCursor: null }
      },
    })

    await svc.listPaymentTerms(ctxFor(['ADMIN']), { limit: 10_000 })

    expect(limit).toBe(200)
  })
})

describe('exchange rates', () => {
  it('lets only an administrator add one', async () => {
    const svc = service()
    const dto = {
      fromCurrency: 'USD',
      toCurrency: 'INR',
      rate: 83.5,
      effectiveFrom: new Date('2026-01-01'),
      source: 'MANUAL' as const,
    }

    await expect(svc.createExchangeRate(ctxFor(['ADMIN']), dto)).resolves.toEqual(rate)
    await expect(svc.createExchangeRate(ctxFor(['EXPORTER']), dto)).rejects.toThrow()
  })

  it('refuses a rate from a currency to itself', async () => {
    const svc = service()
    await expect(
      svc.createExchangeRate(ctxFor(['ADMIN']), {
        fromCurrency: 'USD',
        toCurrency: 'USD',
        rate: 1,
        effectiveFrom: new Date('2026-01-01'),
        source: 'MANUAL',
      }),
    ).rejects.toThrow(/different currencies/i)
  })

  it('closes a window rather than changing a rate in place', async () => {
    let closedAt: Date | undefined
    const svc = service({
      closeExchangeRate: async (_ctx, _id, effectiveTo) => {
        closedAt = effectiveTo
        return rate
      },
    })
    const when = new Date('2026-06-01')

    await svc.closeExchangeRate(ctxFor(['ADMIN']), 'x1', { effectiveTo: when })

    // Historic quotations resolve their rate by date, so the only safe edit is
    // to stop it applying from a point forward.
    expect(closedAt).toEqual(when)
  })

  it('lets only an administrator close one', async () => {
    const svc = service()
    await expect(
      svc.closeExchangeRate(ctxFor(['EXPORTER']), 'x1', { effectiveTo: new Date() }),
    ).rejects.toThrow()
  })

  it('reports a missing rate as not found', async () => {
    const svc = service({ findExchangeRate: async () => null })
    await expect(svc.getExchangeRate(ctxFor(['ADMIN']), 'nope')).rejects.toThrow(/not found/i)
  })

  // Regression: the repository is where the refusal lives, so the service must
  // surface it rather than swallow it.
  it('surfaces the refusal when the rate is already closed', async () => {
    const svc = service({
      closeExchangeRate: async () => {
        throw new ConflictError('This rate is already closed.')
      },
    })

    await expect(
      svc.closeExchangeRate(ctxFor(['ADMIN']), 'x1', { effectiveTo: new Date('2026-06-01') }),
    ).rejects.toThrow(/already closed/i)
  })

  it('offers no way to overwrite a rate', () => {
    // Guards the design: adding an `updateExchangeRate` would silently restate
    // every conversion already made against that row.
    expect('updateExchangeRate' in service()).toBe(false)
  })
})
