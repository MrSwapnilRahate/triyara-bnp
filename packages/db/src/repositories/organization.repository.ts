import type { Organization, Prisma } from '@prisma/client'

import { prisma } from '../client'

export interface OrganizationSettingsData {
  name?: string
  logoUrl?: string | null
  defaultCurrency?: string
  timezone?: string
  dateFormat?: string
  language?: string
}

export const organizationRepository = {
  findById(id: string): Promise<Organization | null> {
    return prisma.organization.findUnique({ where: { id } })
  },

  /**
   * Resolves a tenant by its stable handle.
   *
   * Needed by public registration, which has no session to take an
   * organization from and must not accept one from the request. Returns only
   * the id: the caller is deciding where a row belongs, not displaying a
   * tenant, and an unauthenticated path should hold no more than it needs.
   */
  findBySlug(slug: string): Promise<{ id: string } | null> {
    return prisma.organization.findUnique({ where: { slug }, select: { id: true } })
  },

  /**
   * Every tenant, for jobs that must visit all of them.
   *
   * Ids only, and ordered, so a scheduled sweep walks tenants in a stable
   * order and its log can be compared between runs. There is no session behind
   * such a job to take an organization from, which is the whole reason this
   * exists - but it is also why nothing request-scoped should ever call it.
   */
  listIds(): Promise<string[]> {
    return prisma.organization
      .findMany({ select: { id: true }, orderBy: { createdAt: 'asc' } })
      .then((rows) => rows.map((row) => row.id))
  },

  /**
   * Updates the tenant's display settings. `slug` is deliberately absent: it is
   * the tenant's stable handle, referenced by seeds and fixtures, and changing
   * it would silently break anything holding the old one.
   *
   * Only keys actually supplied are written, so a caller may change one setting
   * without restating the rest.
   */
  update(id: string, data: OrganizationSettingsData): Promise<Organization> {
    const patch: Prisma.OrganizationUpdateInput = {}
    if (data.name !== undefined) patch.name = data.name
    if (data.logoUrl !== undefined) patch.logoUrl = data.logoUrl
    if (data.defaultCurrency !== undefined) patch.defaultCurrency = data.defaultCurrency
    if (data.timezone !== undefined) patch.timezone = data.timezone
    if (data.dateFormat !== undefined) patch.dateFormat = data.dateFormat
    if (data.language !== undefined) patch.language = data.language
    return prisma.organization.update({ where: { id }, data: patch })
  },
}

export type OrganizationRepository = typeof organizationRepository
