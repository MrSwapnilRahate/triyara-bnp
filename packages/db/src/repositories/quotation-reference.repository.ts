import type { Prisma } from '@prisma/client'
import { Prisma as P } from '@prisma/client'
import { ConflictError, NotFoundError, PreconditionFailedError } from '@triyara/lib'

import { writeAudit } from '../audit'
import { prisma } from '../client'
import { decodeCursor, encodeCursor, type MutationCtx } from './account.repository'

// Cross-cutting master data for the Quotation Engine (TRY-BNP-QUOTE-01):
// payment terms and temporal FX rates. Both are deliberately generic - Purchase
// Orders and Invoices will reference the same entities.

const termSelect = {
  id: true,
  organizationId: true,
  code: true,
  name: true,
  description: true,
  netDays: true,
  advancePercent: true,
  isActive: true,
  sortOrder: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} satisfies Prisma.PaymentTermSelect

const rateSelect = {
  id: true,
  organizationId: true,
  fromCurrency: true,
  toCurrency: true,
  rate: true,
  effectiveFrom: true,
  effectiveTo: true,
  source: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ExchangeRateSelect

export type PaymentTermRecord = Prisma.PaymentTermGetPayload<{ select: typeof termSelect }>
export type ExchangeRateRecord = Prisma.ExchangeRateGetPayload<{ select: typeof rateSelect }>

export interface PaymentTermData {
  code: string
  name: string
  description?: string
  netDays?: number
  advancePercent?: number
  isActive?: boolean
  sortOrder?: number
}

export interface ExchangeRateData {
  fromCurrency: string
  toCurrency: string
  rate: number
  effectiveFrom: Date
  effectiveTo?: Date
  source?: Prisma.ExchangeRateCreateInput['source']
}

export interface ListReferenceParams {
  organizationId: string
  limit: number
  cursor?: string
}

/**
 * Whether an error is the database refusing an overlapping rate window.
 *
 * Postgres raises 23P01 for an exclusion constraint, and Prisma has no mapped
 * code for it - so it arrives as `PrismaClientUnknownRequestError` with the
 * SQLSTATE only in the message, not as the `PrismaClientKnownRequestError`
 * that a unique violation (P2002) produces. Checking only for the latter is
 * why adding an overlapping rate answered 500 instead of 409: the constraint
 * did its job and the API reported it as a server fault.
 */
function isOverlappingWindow(error: unknown): boolean {
  if (error instanceof P.PrismaClientKnownRequestError) {
    return (error.meta?.code as string | undefined) === '23P01'
  }
  if (error instanceof P.PrismaClientUnknownRequestError) {
    return error.message.includes('23P01') || error.message.includes('exclusion constraint')
  }
  return false
}

export const quotationReferenceRepository = {
  // ---- Payment terms ----

  async createPaymentTerm(ctx: MutationCtx, data: PaymentTermData): Promise<PaymentTermRecord> {
    try {
      return await prisma.$transaction(async (tx) => {
        const term = await tx.paymentTerm.create({
          data: { organizationId: ctx.organizationId, ...data },
          select: termSelect,
        })
        await writeAudit(tx, {
          organizationId: ctx.organizationId,
          actorId: ctx.actorId,
          requestId: ctx.requestId,
          entityType: 'PaymentTerm',
          entityId: term.id,
          action: 'payment_term.created',
          after: { code: term.code, netDays: term.netDays },
        })
        return term
      })
    } catch (error) {
      if (error instanceof P.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictError('A payment term with that code already exists.')
      }
      throw error
    }
  },

  findPaymentTerm(organizationId: string, id: string): Promise<PaymentTermRecord | null> {
    return prisma.paymentTerm.findFirst({
      where: { id, organizationId, deletedAt: null },
      select: termSelect,
    })
  },

  findPaymentTermByCode(organizationId: string, code: string): Promise<PaymentTermRecord | null> {
    return prisma.paymentTerm.findFirst({ where: { organizationId, code }, select: termSelect })
  },

  async listPaymentTerms(params: ListReferenceParams & { isActive?: boolean }) {
    const rows = await prisma.paymentTerm.findMany({
      where: {
        organizationId: params.organizationId,
        deletedAt: null,
        ...(params.isActive === undefined ? {} : { isActive: params.isActive }),
      },
      select: termSelect,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      take: params.limit + 1,
      ...(params.cursor ? { cursor: { id: decodeCursor(params.cursor) }, skip: 1 } : {}),
    })
    const items = rows.slice(0, params.limit)
    return {
      items,
      nextCursor: rows.length > params.limit ? encodeCursor(items[items.length - 1]!.id) : null,
    }
  },

  async mutatePaymentTerm(
    ctx: MutationCtx,
    id: string,
    expectedVersion: number,
    data: Partial<PaymentTermData>,
  ): Promise<PaymentTermRecord> {
    return prisma.$transaction(async (tx) => {
      const before = await tx.paymentTerm.findFirst({
        where: { id, organizationId: ctx.organizationId, deletedAt: null },
        select: termSelect,
      })
      if (!before) throw new NotFoundError('Payment term not found.')

      const updated = await tx.paymentTerm.updateMany({
        where: {
          id,
          organizationId: ctx.organizationId,
          deletedAt: null,
          version: expectedVersion,
        },
        data: { ...data, version: { increment: 1 } },
      })
      if (updated.count === 0) throw new PreconditionFailedError()

      const after = await tx.paymentTerm.findUniqueOrThrow({ where: { id }, select: termSelect })
      await writeAudit(tx, {
        organizationId: ctx.organizationId,
        actorId: ctx.actorId,
        requestId: ctx.requestId,
        entityType: 'PaymentTerm',
        entityId: id,
        action: 'payment_term.updated',
        before: { code: before.code, netDays: before.netDays },
        after: { code: after.code, netDays: after.netDays },
      })
      return after
    })
  },

  // ---- Exchange rates ----

  async createExchangeRate(ctx: MutationCtx, data: ExchangeRateData): Promise<ExchangeRateRecord> {
    try {
      return await prisma.$transaction(async (tx) => {
        const rate = await tx.exchangeRate.create({
          data: { organizationId: ctx.organizationId, ...data, createdById: ctx.actorId },
          select: rateSelect,
        })
        await writeAudit(tx, {
          organizationId: ctx.organizationId,
          actorId: ctx.actorId,
          requestId: ctx.requestId,
          entityType: 'ExchangeRate',
          entityId: rate.id,
          action: 'exchange_rate.created',
          after: {
            pair: `${rate.fromCurrency}/${rate.toCurrency}`,
            rate: rate.rate.toString(),
            effectiveFrom: rate.effectiveFrom,
          },
        })
        return rate
      })
    } catch (error) {
      if (error instanceof P.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictError('A rate for that pair and effective date already exists.')
      }
      if (isOverlappingWindow(error)) {
        throw new ConflictError(
          'That window overlaps an existing rate for the same pair. Close the current rate first.',
        )
      }
      throw error
    }
  },

  /**
   * The rate in force for a pair on a given date. Returns null when none
   * applies, so the caller must decide rather than silently converting at 1.
   */
  findRateOn(
    organizationId: string,
    fromCurrency: string,
    toCurrency: string,
    on: Date,
  ): Promise<ExchangeRateRecord | null> {
    return prisma.exchangeRate.findFirst({
      where: {
        organizationId,
        fromCurrency,
        toCurrency,
        effectiveFrom: { lte: on },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: on } }],
      },
      orderBy: { effectiveFrom: 'desc' },
      select: rateSelect,
    })
  },

  async listExchangeRates(
    params: ListReferenceParams & { fromCurrency?: string; toCurrency?: string },
  ) {
    const rows = await prisma.exchangeRate.findMany({
      where: {
        organizationId: params.organizationId,
        ...(params.fromCurrency ? { fromCurrency: params.fromCurrency } : {}),
        ...(params.toCurrency ? { toCurrency: params.toCurrency } : {}),
      },
      select: rateSelect,
      orderBy: [{ effectiveFrom: 'desc' }, { id: 'asc' }],
      take: params.limit + 1,
      ...(params.cursor ? { cursor: { id: decodeCursor(params.cursor) }, skip: 1 } : {}),
    })
    const items = rows.slice(0, params.limit)
    return {
      items,
      nextCursor: rows.length > params.limit ? encodeCursor(items[items.length - 1]!.id) : null,
    }
  },

  findExchangeRate(organizationId: string, id: string): Promise<ExchangeRateRecord | null> {
    return prisma.exchangeRate.findFirst({ where: { id, organizationId }, select: rateSelect })
  },

  /**
   * Ends a rate's validity at a point in time.
   *
   * This is what "deactivate" means for a temporal record. A rate is not a
   * switch: `findRateOn` picks the row whose window contains the date being
   * priced, so a quotation raised last month must keep finding last month's
   * rate. Deleting one, or flipping a flag that `findRateOn` consulted, would
   * change what an existing quotation converts at - which is a different
   * number on a document somebody has already been sent.
   *
   * Closing the window leaves every historical lookup answering exactly as it
   * did and only stops the rate applying from `effectiveTo` onward.
   *
   * ONCE ONLY. A rate that already has an `effectiveTo` is refused, because
   * moving an existing end date is not closing a window - it is rewriting one.
   * Pushing it later makes this rate answer for dates another rate may already
   * have priced; pulling it earlier takes away dates it did price. Either way
   * `findRateOn` starts giving a different answer for days in the past, which
   * is precisely what closing rather than editing was chosen to avoid. A rate
   * closed by mistake is corrected by opening its replacement, not by reopening
   * it.
   *
   * No `expectedVersion`: this model carries no version column, because it is
   * append-mostly and its real guards are the refusal above and the database's
   * own exclusion constraint on overlapping windows.
   */
  async closeExchangeRate(
    ctx: MutationCtx,
    id: string,
    effectiveTo: Date,
  ): Promise<ExchangeRateRecord> {
    return prisma.$transaction(async (tx) => {
      const before = await tx.exchangeRate.findFirst({
        where: { id, organizationId: ctx.organizationId },
        select: rateSelect,
      })
      if (!before) throw new NotFoundError('Exchange rate not found.')
      if (before.effectiveTo !== null) {
        throw new ConflictError(
          'This rate is already closed. Open a replacement rate rather than moving this one, ' +
            'so quotations already priced keep converting at what they were priced with.',
        )
      }
      if (effectiveTo <= before.effectiveFrom) {
        throw new ConflictError('A rate cannot stop applying before it started.')
      }

      try {
        await tx.exchangeRate.update({ where: { id }, data: { effectiveTo } })
      } catch (error) {
        // The exclusion constraint. Closing a window can only ever shrink it,
        // so this means another rate already occupies the range being left.
        if (isOverlappingWindow(error)) {
          throw new ConflictError('That window overlaps another rate for the same pair.')
        }
        throw error
      }

      const after = await tx.exchangeRate.findUniqueOrThrow({ where: { id }, select: rateSelect })
      await writeAudit(tx, {
        organizationId: ctx.organizationId,
        actorId: ctx.actorId,
        requestId: ctx.requestId,
        entityType: 'ExchangeRate',
        entityId: id,
        action: 'exchange_rate.closed',
        before: { effectiveTo: before.effectiveTo },
        after: { effectiveTo: after.effectiveTo },
      })
      return after
    })
  },
}

export type QuotationReferenceRepository = typeof quotationReferenceRepository
