import { assertAbility, type AuthContext } from '@triyara/auth'
import type {
  ExchangeRateRecord,
  MutationCtx,
  PaymentTermRecord,
  QuotationReferenceRepository,
} from '@triyara/db'
import { ConflictError, NotFoundError } from '@triyara/lib'
import type {
  CloseExchangeRateDto,
  ExchangeRateDto,
  PaymentTermDto,
  UpdatePaymentTermDto,
} from '@triyara/validation'

/**
 * The commercial reference data a quotation is priced against.
 *
 * Payment terms and FX rates were seeded and then unreachable: the repository
 * could create and list both, `quotation.service` reads a rate through
 * `findRateOn` for every conversion, and no service or route ever exposed
 * them. In practice that meant a deployment could not add a currency pair
 * without someone writing SQL - and a quotation in a pair with no rate cannot
 * be priced at all.
 *
 * WHO MAY CHANGE IT. Writes assert `manage Organization`, which resolves to
 * ADMIN alone; this is configuration that changes what every future quotation
 * is worth, not day-to-day work. Reads assert `read Quotation`, which everyone
 * holds, because the terms and the rate are part of reading the offer they
 * were applied to.
 *
 * WHAT IS NEVER DONE HERE. Nothing is deleted and no historical value is
 * rewritten. A quotation records the figures it was priced with, and
 * `findRateOn` resolves a rate by the date being priced - so correcting
 * today's rate must not, and here cannot, change what last month's offer
 * converted at.
 */

export type QuotationReferenceCtx = AuthContext & { requestId?: string }

export interface QuotationReferenceDeps {
  repo: QuotationReferenceRepository
}

function mutationCtx(ctx: QuotationReferenceCtx): MutationCtx {
  return {
    actorId: ctx.user.id,
    organizationId: ctx.organizationId,
    requestId: ctx.requestId ?? 'unknown',
  }
}

export interface ListReferenceQuery {
  limit?: number
  cursor?: string
}

export function createQuotationReferenceService({ repo }: QuotationReferenceDeps) {
  /** One page, capped. A reference list is small; an unbounded read is not. */
  const page = (query: ListReferenceQuery) => ({
    limit: Math.min(Math.max(query.limit ?? 50, 1), 200),
    cursor: query.cursor,
  })

  return {
    // ---- Payment terms ----

    async listPaymentTerms(
      ctx: QuotationReferenceCtx,
      query: ListReferenceQuery & { isActive?: boolean } = {},
    ) {
      assertAbility(ctx, 'read', 'Quotation')
      return repo.listPaymentTerms({
        organizationId: ctx.organizationId,
        ...page(query),
        isActive: query.isActive,
      })
    },

    async getPaymentTerm(ctx: QuotationReferenceCtx, id: string): Promise<PaymentTermRecord> {
      assertAbility(ctx, 'read', 'Quotation')
      const term = await repo.findPaymentTerm(ctx.organizationId, id)
      if (!term) throw new NotFoundError('Payment term not found.')
      return term
    },

    async createPaymentTerm(
      ctx: QuotationReferenceCtx,
      dto: PaymentTermDto,
    ): Promise<PaymentTermRecord> {
      assertAbility(ctx, 'manage', 'Organization')
      // The repository turns the unique index on (organization, code) into a
      // ConflictError, so a duplicate is refused by the database rather than
      // by a read-then-write that could race.
      return repo.createPaymentTerm(mutationCtx(ctx), dto)
    },

    async updatePaymentTerm(
      ctx: QuotationReferenceCtx,
      id: string,
      expectedVersion: number,
      dto: UpdatePaymentTermDto,
    ): Promise<PaymentTermRecord> {
      assertAbility(ctx, 'manage', 'Organization')
      return repo.mutatePaymentTerm(mutationCtx(ctx), id, expectedVersion, dto)
    },

    /**
     * Takes a term out of use, or puts it back.
     *
     * A flag rather than a delete, because quotations reference these rows and
     * an offer must keep rendering the terms it was sent with. Deactivating
     * only removes it from the choices offered for new work.
     */
    async setPaymentTermActive(
      ctx: QuotationReferenceCtx,
      id: string,
      expectedVersion: number,
      isActive: boolean,
    ): Promise<PaymentTermRecord> {
      assertAbility(ctx, 'manage', 'Organization')
      return repo.mutatePaymentTerm(mutationCtx(ctx), id, expectedVersion, { isActive })
    },

    // ---- Exchange rates ----

    async listExchangeRates(
      ctx: QuotationReferenceCtx,
      query: ListReferenceQuery & { fromCurrency?: string; toCurrency?: string } = {},
    ) {
      assertAbility(ctx, 'read', 'Quotation')
      return repo.listExchangeRates({
        organizationId: ctx.organizationId,
        ...page(query),
        fromCurrency: query.fromCurrency,
        toCurrency: query.toCurrency,
      })
    },

    async getExchangeRate(ctx: QuotationReferenceCtx, id: string): Promise<ExchangeRateRecord> {
      assertAbility(ctx, 'read', 'Quotation')
      const rate = await repo.findExchangeRate(ctx.organizationId, id)
      if (!rate) throw new NotFoundError('Exchange rate not found.')
      return rate
    },

    async createExchangeRate(
      ctx: QuotationReferenceCtx,
      dto: ExchangeRateDto,
    ): Promise<ExchangeRateRecord> {
      assertAbility(ctx, 'manage', 'Organization')
      if (dto.fromCurrency === dto.toCurrency) {
        throw new ConflictError('A rate must convert between two different currencies.')
      }
      return repo.createExchangeRate(mutationCtx(ctx), dto)
    },

    /**
     * Ends a rate's validity. The temporal form of deactivating one.
     *
     * There is no update: a rate that was wrong is corrected by closing it and
     * opening the replacement, which keeps the history of what was charged
     * when. Overwriting the figure in place would silently restate every
     * conversion already made against it.
     */
    async closeExchangeRate(
      ctx: QuotationReferenceCtx,
      id: string,
      dto: CloseExchangeRateDto,
    ): Promise<ExchangeRateRecord> {
      assertAbility(ctx, 'manage', 'Organization')
      return repo.closeExchangeRate(mutationCtx(ctx), id, dto.effectiveTo)
    },
  }
}

export type QuotationReferenceService = ReturnType<typeof createQuotationReferenceService>
