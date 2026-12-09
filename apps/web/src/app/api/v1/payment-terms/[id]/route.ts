import { updatePaymentTermSchema } from '@triyara/validation'

import { requireAuth } from '@/auth/context'
import { enforceWriteLimit, etag, ok, parseBody, requireIfMatch, route } from '@/lib/api'
import { quotationReferenceService } from '@/lib/quotation-reference-service'

type Ctx = { params: Promise<{ id: string }> }

// GET   /api/v1/payment-terms/:id
// PATCH /api/v1/payment-terms/:id -> edit, or activate/deactivate via isActive
//
// If-Match on the write, like every other mutable record here: two
// administrators editing the same term must not silently overwrite each other.
// Deactivating is a field rather than a DELETE because quotations reference
// these rows and must keep rendering the terms they were sent with.

export function GET(req: Request, { params }: Ctx) {
  return route(req, async (requestId) => {
    const auth = await requireAuth()
    const { id } = await params
    const term = await quotationReferenceService.getPaymentTerm({ ...auth, requestId }, id)
    return ok(term, { requestId, etag: etag(term.version) })
  })
}

export function PATCH(req: Request, { params }: Ctx) {
  return route(req, async (requestId) => {
    const auth = await requireAuth()
    enforceWriteLimit(auth.user.id)
    const { id } = await params
    const expectedVersion = requireIfMatch(req)
    const dto = await parseBody(req, updatePaymentTermSchema)
    const term = await quotationReferenceService.updatePaymentTerm(
      { ...auth, requestId },
      id,
      expectedVersion,
      dto,
    )
    return ok(term, { requestId, etag: etag(term.version) })
  })
}
