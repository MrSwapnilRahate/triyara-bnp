import { closeExchangeRateSchema } from '@triyara/validation'

import { requireAuth } from '@/auth/context'
import { enforceWriteLimit, ok, parseBody, route } from '@/lib/api'
import { quotationReferenceService } from '@/lib/quotation-reference-service'

type Ctx = { params: Promise<{ id: string }> }

// GET   /api/v1/exchange-rates/:id
// PATCH /api/v1/exchange-rates/:id -> end this rate's validity
//
// Closing a window is what "deactivate" means for a temporal record, and it is
// the only mutation offered. Every quotation already raised keeps converting at
// the rate that covered its date, because that row is left exactly as it was.
//
// No If-Match: this model carries no version column. Its guard is the
// database's own exclusion constraint on overlapping windows, which a second
// writer cannot talk its way past.

export function GET(req: Request, { params }: Ctx) {
  return route(req, async (requestId) => {
    const auth = await requireAuth()
    const { id } = await params
    const rate = await quotationReferenceService.getExchangeRate({ ...auth, requestId }, id)
    return ok(rate, { requestId })
  })
}

export function PATCH(req: Request, { params }: Ctx) {
  return route(req, async (requestId) => {
    const auth = await requireAuth()
    enforceWriteLimit(auth.user.id)
    const { id } = await params
    const dto = await parseBody(req, closeExchangeRateSchema)
    const rate = await quotationReferenceService.closeExchangeRate({ ...auth, requestId }, id, dto)
    return ok(rate, { requestId })
  })
}
