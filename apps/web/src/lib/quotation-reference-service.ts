import { createQuotationReferenceService } from '@triyara/core'
import { quotationReferenceRepository } from '@triyara/db'

// Commercial reference data (payment terms, FX rates). Wired here like every
// other service so route handlers depend on the service, never on Prisma.
export const quotationReferenceService = createQuotationReferenceService({
  repo: quotationReferenceRepository,
})
