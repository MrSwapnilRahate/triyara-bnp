// @vitest-environment node
import {
  createCategorySchema,
  paymentTermSchema,
  supplierCertificationSchema,
  supplierContactSchema,
  supplierDocumentSchema,
  updateCategorySchema,
  updatePaymentTermSchema,
  updateSupplierCertificationSchema,
  updateSupplierContactSchema,
  updateSupplierDocumentSchema,
} from '@triyara/validation'
import { describe, expect, it } from 'vitest'

// A PATCH must carry only what the caller sent.
//
// zod 4 keeps a field's `.default()` through `.partial()`, where zod 3 dropped
// it. Left alone, that turns every PATCH schema into a silent overwrite: a
// caller who sends one field also sends defaults for every field they omitted,
// and the service cannot tell "not mentioned" from "set to this". `patchSchema`
// strips the defaults; these assert it, and assert that creation still gets
// them.

const updateSchemas = {
  updateSupplierContactSchema,
  updateCategorySchema,
  updatePaymentTermSchema,
  updateSupplierCertificationSchema,
  updateSupplierDocumentSchema,
}

describe('a PATCH schema injects nothing the caller did not send', () => {
  for (const [name, schema] of Object.entries(updateSchemas)) {
    it(`${name} parses {} to {}`, () => {
      const parsed = schema.parse({})
      expect(parsed).toEqual({})
    })
  }

  it('"make this contact primary" does not rewrite their role', () => {
    // The regression this guards: zod 4 returned { isPrimary: true, role:
    // 'OTHER' } here, so the service wrote OTHER over whatever was stored.
    expect(updateSupplierContactSchema.parse({ isPrimary: true })).toEqual({ isPrimary: true })
  })

  it('renaming a category does not reset sortOrder or re-enable it', () => {
    // `isActive: true` arriving unbidden would silently re-enable a category
    // somebody had deliberately disabled.
    expect(updateCategorySchema.parse({ name: 'Textiles' })).toEqual({ name: 'Textiles' })
  })

  it('renaming a payment term does not reset sortOrder or re-enable it', () => {
    expect(updatePaymentTermSchema.parse({ name: 'Net 30' })).toEqual({ name: 'Net 30' })
  })
})

describe('stripping the defaults does not weaken validation', () => {
  it('still rejects a value the create schema would reject', () => {
    expect(updateSupplierContactSchema.safeParse({ role: 'NOT_A_ROLE' }).success).toBe(false)
    expect(updateCategorySchema.safeParse({ sortOrder: -1 }).success).toBe(false)
    expect(updatePaymentTermSchema.safeParse({ code: 'lower case' }).success).toBe(false)
  })

  it('still accepts and passes through a value the caller does send', () => {
    expect(updateSupplierContactSchema.parse({ role: 'OWNER' })).toEqual({ role: 'OWNER' })
    expect(updateCategorySchema.parse({ isActive: false })).toEqual({ isActive: false })
    expect(updatePaymentTermSchema.parse({ sortOrder: 7 })).toEqual({ sortOrder: 7 })
  })

  it('keeps a false or zero the caller sent, rather than treating it as absent', () => {
    // The values most easily lost to a careless "strip falsy" fix.
    expect(updateCategorySchema.parse({ sortOrder: 0 })).toEqual({ sortOrder: 0 })
    expect(updateSupplierContactSchema.parse({ isPrimary: false })).toEqual({ isPrimary: false })
  })
})

describe('creating still applies the defaults', () => {
  it('a new contact gets role OTHER and isPrimary false', () => {
    expect(supplierContactSchema.parse({ name: 'Ravi K' })).toMatchObject({
      role: 'OTHER',
      isPrimary: false,
    })
  })

  it('a new category gets sortOrder 0 and isActive true', () => {
    expect(createCategorySchema.parse({ name: 'Textiles' })).toMatchObject({
      sortOrder: 0,
      isActive: true,
    })
  })

  it('a new payment term gets sortOrder 0 and isActive true', () => {
    expect(paymentTermSchema.parse({ code: 'NET30', name: 'Net 30' })).toMatchObject({
      sortOrder: 0,
      isActive: true,
    })
  })

  it('the two default-free create schemas are unchanged in shape', () => {
    // These two gained `patchSchema` for consistency, not to fix a bug: with no
    // defaults to strip it is the same schema either way. Asserted so that a
    // default added to either one is caught here rather than in production.
    for (const schema of [supplierCertificationSchema, supplierDocumentSchema]) {
      // Narrowed to a record up front: the two shapes differ, so indexing the
      // union of them by a string key is not something the compiler can check.
      const shape: Record<string, { def?: { type?: string } }> = schema.shape
      const defaulted = Object.keys(shape).filter((key) => shape[key]?.def?.type === 'default')
      expect(defaulted).toEqual([])
    }
  })
})
