// @vitest-environment node
import { randomUUID } from 'node:crypto'

import { buildAbilityFor, type Role } from '@triyara/auth'
import { prisma } from '@triyara/db'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// Full stack: route handler -> service -> repository -> real PostgreSQL. Only
// the auth context is mocked, so authorization, tenant isolation, optimistic
// concurrency and the database's own constraints - the unique code and the
// exclusion constraint on overlapping rate windows - are all exercised for
// real. Those constraints are the point: they are what stops a duplicate term
// or a second rate covering the same dates, and a mocked repository would
// prove nothing about them.

const authState = { roles: ['ADMIN'] as Role[], organizationId: '', userId: '' }

vi.mock('@/auth/context', () => ({
  requireAuth: vi.fn(async () => ({
    user: {
      id: authState.userId,
      organizationId: authState.organizationId,
      email: 'quote-ref-it@triyara.test',
      name: 'Quote Ref IT',
      roles: authState.roles,
    },
    organizationId: authState.organizationId,
    ability: buildAbilityFor(authState.roles),
  })),
}))

const { GET: listTerms, POST: createTerm } = await import('./payment-terms/route')
const { GET: getTerm, PATCH: patchTerm } = await import('./payment-terms/[id]/route')
const { GET: listRates, POST: createRate } = await import('./exchange-rates/route')
const { GET: getRate, PATCH: patchRate } = await import('./exchange-rates/[id]/route')

const req = (url: string, init?: RequestInit) => new Request(`http://t.test${url}`, init)
// POST unless the caller says otherwise; a Request with a body and no method
// defaults to GET, which the runtime refuses.
const json = (data: unknown, init: RequestInit = {}) =>
  ({
    method: 'POST',
    ...init,
    body: JSON.stringify(data),
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  }) as RequestInit

const body = async (res: Response) =>
  (await res.json()) as {
    success: boolean
    data: never
    meta: Record<string, unknown>
    errors: Array<{ code: string; message: string }> | null
  }

const uniq = () => randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()
const SLUG = 'quote-ref-itest'

describe.skipIf(!process.env.DATABASE_URL)('quotation reference API (integration)', () => {
  let otherOrgId = ''

  beforeAll(async () => {
    const org = await prisma.organization.create({
      data: { name: 'Quote Ref IT', slug: `${SLUG}-${uniq().toLowerCase()}` },
    })
    const other = await prisma.organization.create({
      data: { name: 'Other Tenant', slug: `${SLUG}-other-${uniq().toLowerCase()}` },
    })
    otherOrgId = other.id
    authState.organizationId = org.id

    const user = await prisma.user.create({
      data: {
        organizationId: org.id,
        email: `quote-ref-${uniq().toLowerCase()}@triyara.test`,
        name: 'Quote Ref Admin',
        passwordHash: 'x',
        status: 'ACTIVE',
      },
    })
    authState.userId = user.id
    authState.roles = ['ADMIN']
  })

  describe('payment terms', () => {
    it('creates one and reads it back', async () => {
      const code = `NET${uniq()}`
      const created = await createTerm(
        req('/api/v1/payment-terms', json({ code, name: 'Net 30 days', netDays: 30 })),
      )
      expect(created.status).toBe(201)
      const term = (await body(created)).data as unknown as { id: string; version: number }
      // The ETag is what a later PATCH must echo in If-Match.
      expect(created.headers.get('ETag')).toBe(`W/"v${term.version}"`)

      const fetched = await getTerm(req(`/api/v1/payment-terms/${term.id}`), {
        params: Promise.resolve({ id: term.id }),
      })
      expect(fetched.status).toBe(200)
      expect((await body(fetched)).data).toMatchObject({ code, netDays: 30 })
    })

    it('refuses a duplicate code', async () => {
      const code = `DUP${uniq()}`
      const first = await createTerm(req('/api/v1/payment-terms', json({ code, name: 'First' })))
      expect(first.status).toBe(201)

      const second = await createTerm(req('/api/v1/payment-terms', json({ code, name: 'Second' })))

      expect(second.status).toBe(409)
      expect((await body(second)).errors?.[0]?.code).toBe('CONFLICT')
    })

    it('refuses invalid input', async () => {
      const bad = await createTerm(
        req('/api/v1/payment-terms', json({ code: 'lower case!', name: '' })),
      )
      expect(bad.status).toBe(422)
    })

    it('requires If-Match to edit, and refuses a stale one', async () => {
      const created = await createTerm(
        req('/api/v1/payment-terms', json({ code: `IFM${uniq()}`, name: 'Terms' })),
      )
      const term = (await body(created)).data as unknown as { id: string; version: number }
      const params = { params: Promise.resolve({ id: term.id }) }

      const without = await patchTerm(
        req(`/api/v1/payment-terms/${term.id}`, { ...json({ name: 'x' }), method: 'PATCH' }),
        params,
      )
      expect(without.status).toBe(428)

      const ok = await patchTerm(
        req(`/api/v1/payment-terms/${term.id}`, {
          ...json({ name: 'Renamed' }, { headers: { 'if-match': `W/"v${term.version}"` } }),
          method: 'PATCH',
        }),
        params,
      )
      expect(ok.status).toBe(200)

      // The same version again is now stale.
      const stale = await patchTerm(
        req(`/api/v1/payment-terms/${term.id}`, {
          ...json({ name: 'Again' }, { headers: { 'if-match': `W/"v${term.version}"` } }),
          method: 'PATCH',
        }),
        params,
      )
      expect(stale.status).toBe(412)
    })

    it('deactivates without deleting, and filters the list', async () => {
      const code = `OFF${uniq()}`
      const created = await createTerm(
        req('/api/v1/payment-terms', json({ code, name: 'Retired' })),
      )
      const term = (await body(created)).data as unknown as { id: string; version: number }

      await patchTerm(
        req(`/api/v1/payment-terms/${term.id}`, {
          ...json({ isActive: false }, { headers: { 'if-match': `W/"v${term.version}"` } }),
          method: 'PATCH',
        }),
        { params: Promise.resolve({ id: term.id }) },
      )

      // Still there - quotations reference it - but no longer offered.
      const active = await listTerms(req('/api/v1/payment-terms?isActive=true&limit=100'))
      const inactive = await listTerms(req('/api/v1/payment-terms?isActive=false&limit=100'))
      const codes = (r: Awaited<ReturnType<typeof body>>) =>
        (r.data as unknown as Array<{ code: string }>).map((t) => t.code)

      expect(codes(await body(active))).not.toContain(code)
      expect(codes(await body(inactive))).toContain(code)
    })

    it('refuses a non-administrator', async () => {
      authState.roles = ['EXPORTER']
      try {
        const res = await createTerm(
          req('/api/v1/payment-terms', json({ code: `NO${uniq()}`, name: 'Nope' })),
        )
        expect(res.status).toBe(403)

        // Reading stays open: the terms are part of the offer they priced.
        expect((await listTerms(req('/api/v1/payment-terms'))).status).toBe(200)
      } finally {
        authState.roles = ['ADMIN']
      }
    })

    it('never returns another tenant rows', async () => {
      const code = `OTHER${uniq()}`
      await prisma.paymentTerm.create({
        data: { organizationId: otherOrgId, code, name: 'Theirs' },
      })

      const res = await listTerms(req('/api/v1/payment-terms?limit=100'))
      const codes = ((await body(res)).data as unknown as Array<{ code: string }>).map(
        (t) => t.code,
      )

      expect(codes).not.toContain(code)
    })
  })

  describe('exchange rates', () => {
    // Letters only: ISO 4217 is three uppercase letters, and a generator that
    // emitted a digit would be testing the validator rather than the routes.
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    const currency = () =>
      Array.from({ length: 3 }, () => letters[Math.floor(Math.random() * 26)]).join('')
    const pair = () => ({ fromCurrency: 'USD', toCurrency: currency() })

    it('creates one and reads it back', async () => {
      const p = pair()
      const created = await createRate(
        req(
          '/api/v1/exchange-rates',
          json({ ...p, rate: 83.25, effectiveFrom: '2026-01-01T00:00:00.000Z' }),
        ),
      )
      expect(created.status).toBe(201)
      const rate = (await body(created)).data as unknown as { id: string }

      const fetched = await getRate(req(`/api/v1/exchange-rates/${rate.id}`), {
        params: Promise.resolve({ id: rate.id }),
      })
      expect((await body(fetched)).data).toMatchObject({ toCurrency: p.toCurrency })
    })

    it('refuses a rate that is not positive', async () => {
      const res = await createRate(
        req(
          '/api/v1/exchange-rates',
          json({ ...pair(), rate: 0, effectiveFrom: '2026-01-01T00:00:00.000Z' }),
        ),
      )
      expect(res.status).toBe(422)
    })

    it('refuses a currency converting to itself', async () => {
      const res = await createRate(
        req(
          '/api/v1/exchange-rates',
          json({
            fromCurrency: 'USD',
            toCurrency: 'USD',
            rate: 1,
            effectiveFrom: '2026-01-01T00:00:00.000Z',
          }),
        ),
      )
      expect(res.status).toBe(422)
    })

    it('refuses a second rate whose window overlaps the first', async () => {
      const p = pair()
      const first = await createRate(
        req(
          '/api/v1/exchange-rates',
          json({
            ...p,
            rate: 80,
            effectiveFrom: '2026-01-01T00:00:00.000Z',
            effectiveTo: '2026-06-01T00:00:00.000Z',
          }),
        ),
      )
      expect(first.status).toBe(201)

      // Overlaps January-June. The database's exclusion constraint is what
      // catches this, which is why it is tested against a real one.
      const overlapping = await createRate(
        req(
          '/api/v1/exchange-rates',
          json({
            ...p,
            rate: 85,
            effectiveFrom: '2026-03-01T00:00:00.000Z',
            effectiveTo: '2026-09-01T00:00:00.000Z',
          }),
        ),
      )
      expect(overlapping.status).toBe(409)
    })

    it('closes a window instead of changing the rate, leaving the figure intact', async () => {
      const p = pair()
      const created = await createRate(
        req(
          '/api/v1/exchange-rates',
          json({ ...p, rate: 83.25, effectiveFrom: '2026-01-01T00:00:00.000Z' }),
        ),
      )
      const rate = (await body(created)).data as unknown as { id: string }

      const closed = await patchRate(
        req(`/api/v1/exchange-rates/${rate.id}`, {
          ...json({ effectiveTo: '2026-07-01T00:00:00.000Z' }),
          method: 'PATCH',
        }),
        { params: Promise.resolve({ id: rate.id }) },
      )

      expect(closed.status).toBe(200)
      const after = (await body(closed)).data as unknown as { rate: string; effectiveTo: string }
      // The figure every existing quotation converted at is untouched.
      expect(Number(after.rate)).toBe(83.25)
      expect(after.effectiveTo).toContain('2026-07-01')
    })

    // Regression: closing was not once-and-for-all. A second PATCH could move
    // an existing `effectiveTo`, which changes which dates `findRateOn`
    // resolves to this rate - restating conversions on offers already sent.
    it('refuses a second close, and leaves the first one standing', async () => {
      const p = pair()
      const created = await createRate(
        req(
          '/api/v1/exchange-rates',
          json({ ...p, rate: 83.25, effectiveFrom: '2026-01-01T00:00:00.000Z' }),
        ),
      )
      const rate = (await body(created)).data as unknown as { id: string }
      const params = { params: Promise.resolve({ id: rate.id }) }

      const first = await patchRate(
        req(`/api/v1/exchange-rates/${rate.id}`, {
          ...json({ effectiveTo: '2026-07-01T00:00:00.000Z' }),
          method: 'PATCH',
        }),
        params,
      )
      expect(first.status).toBe(200)

      for (const attempt of ['2026-09-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z']) {
        const again = await patchRate(
          req(`/api/v1/exchange-rates/${rate.id}`, {
            ...json({ effectiveTo: attempt }),
            method: 'PATCH',
          }),
          params,
        )
        expect(again.status).toBe(409)
      }

      // Unmoved, in both directions.
      const after = await getRate(req(`/api/v1/exchange-rates/${rate.id}`), params)
      expect(
        ((await body(after)).data as unknown as { effectiveTo: string }).effectiveTo,
      ).toContain('2026-07-01')
    })

    it('refuses closing a window before it opened', async () => {
      const p = pair()
      const created = await createRate(
        req(
          '/api/v1/exchange-rates',
          json({ ...p, rate: 83.25, effectiveFrom: '2026-05-01T00:00:00.000Z' }),
        ),
      )
      const rate = (await body(created)).data as unknown as { id: string }

      const res = await patchRate(
        req(`/api/v1/exchange-rates/${rate.id}`, {
          ...json({ effectiveTo: '2026-01-01T00:00:00.000Z' }),
          method: 'PATCH',
        }),
        { params: Promise.resolve({ id: rate.id }) },
      )

      expect(res.status).toBe(409)
    })

    it('refuses a non-administrator', async () => {
      authState.roles = ['VERIFIER']
      try {
        const res = await createRate(
          req(
            '/api/v1/exchange-rates',
            json({ ...pair(), rate: 1.5, effectiveFrom: '2026-01-01T00:00:00.000Z' }),
          ),
        )
        expect(res.status).toBe(403)
        expect((await listRates(req('/api/v1/exchange-rates'))).status).toBe(200)
      } finally {
        authState.roles = ['ADMIN']
      }
    })
  })
})
