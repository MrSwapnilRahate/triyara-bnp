import { type AuthContext, buildAbilityFor } from '@triyara/auth'

import type { QuotationExpirySweep } from '../quotation/quotation.service'

/**
 * The scheduled pass that lets time change a record's status.
 *
 * Three things in this product stop being true on a date rather than on a
 * click: a document reaches its expiry date, a verification reaches the end of
 * the period it was approved for, and an offer passes `validUntil`. Each of
 * those already knew how to lapse - `documentService.markExpired`,
 * `verificationService.markExpired` and the quotation transition table - and
 * none of them was ever called. Nothing ran them: no route, no cron, no
 * worker. So a verified supplier stayed verified for ever, an expired GST
 * certificate still counted towards a verification, and an offer stayed live
 * past the day it lapsed. The code was right and unreachable.
 *
 * This is the caller. It belongs in core rather than in the route because the
 * decision of what may lapse is domain logic; the route is only the trigger.
 *
 * ORGANIZATION BY ORGANIZATION, because every sweep below is scoped to one
 * tenant and must stay that way. A sweep that reached across tenants would be
 * the one place in the system that did.
 *
 * NOT TRANSACTIONAL ACROSS TENANTS, deliberately. One organization whose sweep
 * throws must not roll back or block the others, so each is caught and
 * reported. A scheduled job that fails wholesale because one tenant had a bad
 * row is a job that stops running.
 */

/**
 * NOT DONE HERE, deliberately: a verification does not lapse when the document
 * that supported it does.
 *
 * `verificationRepository.markExpired` selects on the verification's own
 * `expiresAt` and nothing else, so a supplier stays verified even after the
 * certificate the verification was granted on has expired. That is arguably
 * wrong - the evidence has gone - but deciding it is a product question, not a
 * scheduling one: it changes what "verified" means, how long it lasts, and
 * whether a lapsed document should instead reopen the verification for review
 * rather than end it.
 *
 * Raised in review on PR #172 and left as a separate decision rather than
 * folded into wiring the sweep up, because this change was meant to make the
 * existing rules run, not to write new ones.
 */

/** The system identity a scheduled sweep acts as. Never a real user. */
export const EXPIRY_SWEEP_ACTOR_ID = 'system:expiry-sweep'

export interface ExpirySweepOrganizations {
  /** Every organization the sweep should visit. */
  listIds(): Promise<string[]>
}

export interface ExpirySweepDeps {
  organizations: ExpirySweepOrganizations
  documents: { markExpired(ctx: AuthContext & { requestId?: string }): Promise<number> }
  verifications: { markExpired(ctx: AuthContext & { requestId?: string }): Promise<number> }
  quotations: {
    expireDue(ctx: AuthContext & { requestId?: string }): Promise<QuotationExpirySweep>
  }
}

/** What one organization's pass did, or why it did nothing. */
export interface OrganizationExpiryResult {
  readonly organizationId: string
  readonly documents: number
  readonly verifications: number
  readonly quotations: QuotationExpirySweep
  /** Present only when this organization's pass threw. */
  readonly error?: string
}

export interface ExpirySweepReport {
  readonly organizations: number
  readonly documentsExpired: number
  readonly verificationsExpired: number
  readonly quotationsExpired: number
  readonly failed: number
  readonly results: readonly OrganizationExpiryResult[]
}

/**
 * The context a sweep acts with.
 *
 * ADMIN, because each service below asserts an ability and the sweep has no
 * session to carry one. It is not a privilege escalation route: nothing here
 * takes input, the only operations reachable are the three sweeps, and the
 * actor id is a system sentinel that cannot sign in. The alternative - adding
 * an "unauthenticated" path through those services - would weaken the checks
 * for every caller to accommodate this one.
 */
function systemContext(
  organizationId: string,
  requestId: string,
): AuthContext & {
  requestId: string
} {
  return {
    user: {
      id: EXPIRY_SWEEP_ACTOR_ID,
      organizationId,
      email: 'system@triyara.invalid',
      name: 'Scheduled expiry',
      roles: ['ADMIN'],
      accountId: null,
    },
    organizationId,
    accountId: null,
    ability: buildAbilityFor(['ADMIN']),
    requestId,
  }
}

export function createExpirySweepService(deps: ExpirySweepDeps) {
  return {
    /**
     * Runs one pass over every organization.
     *
     * Each of the three sweeps is independently idempotent - they select only
     * records that are due and not already lapsed - so running this twice, or
     * twice at once, cannot double-expire anything. The quotation sweep goes
     * further and expires against the version it read, so it loses a race with
     * a person rather than overwriting them.
     */
    async run(requestId: string): Promise<ExpirySweepReport> {
      const organizationIds = await deps.organizations.listIds()
      const results: OrganizationExpiryResult[] = []

      for (const organizationId of organizationIds) {
        const ctx = systemContext(organizationId, requestId)

        // Accumulated as each sweep returns, not assembled at the end. The
        // three run in sequence and each commits as it goes, so if the third
        // throws the first two have already lapsed real records. Reporting
        // zeros for the whole tenant would then describe work that happened as
        // work that did not, and an operator reading the log would go looking
        // for records the sweep had in fact already dealt with.
        let documents = 0
        let verifications = 0
        let quotations: QuotationExpirySweep = { due: 0, expired: 0, skipped: 0 }

        try {
          // Sequential within a tenant. These touch overlapping records - an
          // expired document is exactly what should stop counting towards a
          // verification - and running them in order means the verification
          // sweep sees the documents this pass has already lapsed.
          documents = await deps.documents.markExpired(ctx)
          verifications = await deps.verifications.markExpired(ctx)
          quotations = await deps.quotations.expireDue(ctx)
          results.push({ organizationId, documents, verifications, quotations })
        } catch (error) {
          results.push({
            organizationId,
            documents,
            verifications,
            quotations,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }

      return {
        organizations: organizationIds.length,
        documentsExpired: results.reduce((n, r) => n + r.documents, 0),
        verificationsExpired: results.reduce((n, r) => n + r.verifications, 0),
        quotationsExpired: results.reduce((n, r) => n + r.quotations.expired, 0),
        failed: results.filter((r) => r.error !== undefined).length,
        results,
      }
    },
  }
}

export type ExpirySweepService = ReturnType<typeof createExpirySweepService>
