import { paginationQuerySchema, paymentTermSchema } from '@triyara/validation'
import { z } from 'zod'

import { requireAuth } from '@/auth/context'
import { enforceWriteLimit, etag, ok, parseBody, parseQuery, route } from '@/lib/api'
import { quotationReferenceService } from '@/lib/quotation-reference-service'

// GET  /api/v1/payment-terms -> the terms a quotation may be raised against
// POST /api/v1/payment-terms -> add one (ADMIN; `manage Organization`)
//
// Reference data every quotation is priced against. It was seeded and had no
// endpoint, so a deployment could not add a term without writing SQL.

const listSchema = paginationQuerySchema.extend({
  // Narrowing to what is offered for new work, which is what a picker wants.
  isActive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
})

export function GET(req: Request) {
  return route(req, async (requestId) => {
    const auth = await requireAuth()
    const query = parseQuery(new URL(req.url).searchParams, listSchema)
    const result = await quotationReferenceService.listPaymentTerms(
      { ...auth, requestId },
      { limit: query.limit, cursor: query.cursor, isActive: query.isActive },
    )
    return ok(result.items, { requestId, meta: { nextCursor: result.nextCursor } })
  })
}

export function POST(req: Request) {
  return route(req, async (requestId) => {
    const auth = await requireAuth()
    enforceWriteLimit(auth.user.id)
    const dto = await parseBody(req, paymentTermSchema)
    const term = await quotationReferenceService.createPaymentTerm({ ...auth, requestId }, dto)
    return ok(term, { requestId, status: 201, etag: etag(term.version) })
  })
}
