import { createExpirySweepService } from '@triyara/core'
import { organizationRepository } from '@triyara/db'

import { documentService } from './document-service'
import { quotationService } from './quotation-service'
import { verificationService } from './verification-service'

// Composition root for the scheduled expiry pass. The sweep itself holds the
// domain rules; this only says which services and which tenant list it runs
// over, exactly as the other wiring modules here do.
export const expirySweepService = createExpirySweepService({
  organizations: organizationRepository,
  documents: documentService,
  verifications: verificationService,
  quotations: quotationService,
})
