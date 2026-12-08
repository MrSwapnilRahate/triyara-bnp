import { beforeAll, describe, expect, it } from 'vitest'

import { prisma } from '../client'
import { accountRepository } from './account.repository'
import { verificationRepository } from './verification.repository'

describe.skipIf(!process.env.DATABASE_URL)('verificationRepository (integration)', () => {
  let orgId = ''
  let userId = ''
  beforeAll(async () => {
    const org = await prisma.organization.upsert({
      where: { slug: 'ver-itest' },
      update: {},
      create: { name: 'Ver IT', slug: 'ver-itest' },
    })
    orgId = org.id
    const u = await prisma.user.upsert({
      where: { email: 'ver-it@triyara.test' },
      update: {},
      create: {
        organizationId: orgId,
        email: 'ver-it@triyara.test',
        name: 'IT',
        passwordHash: 'x',
      },
    })
    userId = u.id
  })

  it('creates, enforces one-active, transitions with version + history + audit', async () => {
    const ctx = { actorId: userId, organizationId: orgId, requestId: 'r1' }
    const account = await accountRepository.create(ctx, { legalName: `Ver ${Date.now()}` })

    const v = await verificationRepository.create(ctx, {
      accountId: account.id,
      requiredDocumentTypes: ['GST'],
    })
    expect(v.status).toBe('DRAFT')

    // active check
    const active = await verificationRepository.findActiveForAccount(orgId, account.id)
    expect(active?.id).toBe(v.id)

    // stale version rejected
    await expect(
      verificationRepository.transition(
        ctx,
        v.id,
        99,
        { status: 'PENDING_REVIEW' },
        { fromStatus: 'DRAFT', toStatus: 'PENDING_REVIEW', action: 'verification.submitted' },
      ),
    ).rejects.toThrow()

    const submitted = await verificationRepository.transition(
      ctx,
      v.id,
      v.version,
      { status: 'PENDING_REVIEW', submittedAt: new Date() },
      { fromStatus: 'DRAFT', toStatus: 'PENDING_REVIEW', action: 'verification.submitted' },
    )
    expect(submitted.status).toBe('PENDING_REVIEW')
    expect(submitted.version).toBe(2)

    const inReview = await verificationRepository.transition(
      ctx,
      v.id,
      submitted.version,
      { status: 'IN_REVIEW', reviewerId: userId },
      { fromStatus: 'PENDING_REVIEW', toStatus: 'IN_REVIEW', action: 'verification.assigned' },
    )

    const reviewed = await verificationRepository.reviewDocument(ctx, v.id, inReview.version, {
      documentId: 'doc-x',
      documentType: 'GST',
      status: 'ACCEPTED',
    })
    expect(reviewed.reviews).toHaveLength(1)

    await verificationRepository.addNote(ctx, v.id, 'Looks good')

    const hist = await verificationRepository.history(orgId, v.id)
    expect(hist.length).toBeGreaterThanOrEqual(3)

    const audits = await prisma.auditLog.count({
      where: { entityType: 'Verification', entityId: v.id },
    })
    expect(audits).toBeGreaterThanOrEqual(4)
  })

  /**
   * Regression: the sweep used to update by id alone.
   *
   * It read `{id, version}` and then wrote `where: { id }`, so a decision taken
   * between the read and the write was overwritten - and the history recorded a
   * `VERIFIED -> EXPIRED` transition that never happened, because `fromStatus`
   * came from what the sweep had read rather than from what the row held.
   *
   * The window is between the SELECT and the UPDATE, so pre-changing the row is
   * not enough to reproduce it: the SELECT filters on VERIFIED and would simply
   * not return the row. The read has to be made STALE instead, which is what
   * stubbing `findMany` does here - it hands the sweep exactly what it would
   * have held a moment before the reviewer acted.
   */
  describe('markExpired against a concurrent decision', () => {
    async function dueVerification() {
      const ctx = { actorId: userId, organizationId: orgId, requestId: 'race' }
      const account = await accountRepository.create(ctx, { legalName: `Race ${Date.now()}` })
      const v = await verificationRepository.create(ctx, {
        accountId: account.id,
        requiredDocumentTypes: ['GST'],
      })
      // Straight to a lapsed VERIFIED, which is what the sweep looks for.
      const row = await prisma.verification.update({
        where: { id: v.id },
        data: { status: 'VERIFIED', expiresAt: new Date(Date.now() - 86_400_000) },
      })
      return { id: v.id, version: row.version }
    }

    /**
     * Runs `markExpired` as though it had read the row a moment earlier.
     *
     * `findMany` is swapped by hand rather than with `vi.spyOn`: the Prisma
     * client's model objects do not survive `restoreAllMocks`, which removes
     * the method instead of putting it back and breaks every later test in the
     * file.
     */
    async function sweepWithStaleRead(stale: Array<{ id: string; version: number }>) {
      const model = prisma.verification as unknown as Record<string, unknown>
      const original = model.findMany
      model.findMany = async () => stale
      try {
        return await verificationRepository.markExpired(orgId)
      } finally {
        model.findMany = original
      }
    }

    it('expires a verification that nobody touched', async () => {
      const { id } = await dueVerification()

      const expired = await verificationRepository.markExpired(orgId)

      expect(expired).toContain(id)
      const after = await prisma.verification.findUniqueOrThrow({ where: { id } })
      expect(after.status).toBe('EXPIRED')
    })

    it('never overwrites a decision taken after it read the row', async () => {
      const { id, version } = await dueVerification()

      // The reviewer suspends it in the window after the sweep's read.
      await prisma.verification.update({
        where: { id },
        data: { status: 'SUSPENDED', version: { increment: 1 } },
      })

      const expired = await sweepWithStaleRead([{ id, version }])

      expect(expired).not.toContain(id)
      const after = await prisma.verification.findUniqueOrThrow({ where: { id } })
      // The human decision stands.
      expect(after.status).toBe('SUSPENDED')
    })

    it('writes no history for a row it did not change', async () => {
      const { id, version } = await dueVerification()

      await prisma.verification.update({
        where: { id },
        data: { status: 'SUSPENDED', version: { increment: 1 } },
      })

      await sweepWithStaleRead([{ id, version }])

      const invented = await prisma.verificationHistory.findMany({
        where: { verificationId: id, action: 'verification.expired' },
      })
      // A history entry here would record a transition that never occurred.
      expect(invented).toHaveLength(0)
    })

    it('is idempotent: a second sweep expires nothing again', async () => {
      const { id } = await dueVerification()

      expect(await verificationRepository.markExpired(orgId)).toContain(id)
      expect(await verificationRepository.markExpired(orgId)).not.toContain(id)

      const history = await prisma.verificationHistory.findMany({
        where: { verificationId: id, action: 'verification.expired' },
      })
      expect(history).toHaveLength(1)
    })
  })
})
