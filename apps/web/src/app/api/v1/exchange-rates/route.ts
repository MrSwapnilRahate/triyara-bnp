import { exchangeRateSchema, paginationQuerySchema } from '@triyara/validation'
import { z } from 'zod'

import { requireAuth } from '@/auth/context'
import { enforceWriteLimit, ok, parseBody, parseQuery, route } from '@/lib/api'
import { quotationReferenceService } from '@/lib/quotation-reference-service'

// GET  /api/v1/exchange-rates -> the FX rates quotations are converted at
// POST /api/v1/exchange-rates -> add one (ADMIN; `manage Organization`)
//
// `quotation.service` resolves a rate for every conversion through
// `findRateOn`, and there was no way to add one: a deployment needing a new
// currency pair had to write SQL, and a quotation in a pair with no rate
// cannot be priced at all.
//
// Rates are temporal, not versioned - a row is valid for a window, and
// `findRateOn` picks the one covering the date being priced. There is
// therefore no PUT: a wrong rate is corrected by closing it and opening its
// replacement, which keeps what was charged when.

const iso = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/)
  .optional()

const listSchema = paginationQuerySchema.extend({ fromCurrency: iso, toCurrency: iso })

export function GET(req: Request) {
  return route(req, async (requestId) => {
    const auth = await requireAuth()
    const query = parseQuery(new URL(req.url).searchParams, listSchema)
    const result = await quotationReferenceService.listExchangeRates(
      { ...auth, requestId },
      {
        limit: query.limit,
        cursor: query.cursor,
        fromCurrency: query.fromCurrency,
        toCurrency: query.toCurrency,
      },
    )
    return ok(result.items, { requestId, meta: { nextCursor: result.nextCursor } })
  })
}

export function POST(req: Request) {
  return route(req, async (requestId) => {
    const auth = await requireAuth()
    enforceWriteLimit(auth.user.id)
    const dto = await parseBody(req, exchangeRateSchema)
    const rate = await quotationReferenceService.createExchangeRate({ ...auth, requestId }, dto)
    return ok(rate, { requestId, status: 201 })
  })
}
