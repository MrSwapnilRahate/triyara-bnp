// @vitest-environment node
import { buildAbilityFor, type Role } from '@triyara/auth'
import { prisma } from '@triyara/db'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Full-stack API integration: route handler -> service -> repository -> real
// PostgreSQL. Only the auth context is mocked; nothing else is stubbed, so this
// exercises authorization, org isolation, optimistic locking and audit for real.

const authState = { roles: ['ADMIN'] as Role[], organizationId: '', userId: '' }

vi.mock('@/auth/context', () => ({
  requireAuth: vi.fn(async () => {
    const user = {
      id: authState.userId,
      organizationId: authState.organizationId,
      email: 'catalog-api@triyara.test',
      name: 'API IT',
      roles: authState.roles,
    }
    return {
      user,
      organizationId: authState.organizationId,
      ability: buildAbilityFor(authState.roles),
    }
  }),
}))

const { GET: listCategories, POST: createCategory } = await import('./categories/route')
const {
  GET: getCategory,
  PATCH: patchCategory,
  DELETE: deleteCategory,
} = await import('./categories/[id]/route')
const { GET: listProducts, POST: createProduct } = await import('./products/route')
const {
  GET: getProduct,
  PATCH: patchProduct,
  DELETE: deleteProduct,
} = await import('./products/[id]/route')
const { POST: restoreProduct } = await import('./products/[id]/restore/route')
const { POST: restoreCategory } = await import('./categories/[id]/restore/route')
const { GET: listSpecifications } = await import('./specifications/route')
const { GET: listTags } = await import('./tags/route')

const req = (url: string, init?: RequestInit) => new Request(`http://t.test${url}`, init)
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const body = async (res: Response) =>
  (await res.json()) as { success: boolean; data: never; meta: never; errors: never }
// Every generated NAME must be unique, not just the SKU: the service derives the
// slug from the name, and slugs are unique per organization. A fixed name passes
// on a fresh database and then collides on the second run.
const uniq = () => Math.random().toString(36).slice(2, 10)

describe.skipIf(!process.env.DATABASE_URL)('catalog API (integration, real PostgreSQL)', () => {
  let categoryId = ''
  let definitionId = ''

  beforeAll(async () => {
    const org = await prisma.organization.upsert({
      where: { slug: 'catalog-api-itest' },
      update: {},
      create: { name: 'Catalog API IT', slug: 'catalog-api-itest' },
    })
    authState.organizationId = org.id

    const user = await prisma.user.upsert({
      where: { email: 'catalog-api@triyara.test' },
      update: {},
      create: {
        organizationId: org.id,
        email: 'catalog-api@triyara.test',
        name: 'API IT',
        passwordHash: 'x',
      },
    })
    authState.userId = user.id

    const def = await prisma.productSpecificationDefinition.upsert({
      where: { organizationId_slug: { organizationId: org.id, slug: 'api-moisture' } },
      update: {},
      create: {
        organizationId: org.id,
        name: 'Moisture',
        slug: 'api-moisture',
        unit: '%',
        dataType: 'NUMBER',
        isFilterable: true,
      },
    })
    definitionId = def.id

    const res = await createCategory(
      req('/api/catalog/categories', {
        method: 'POST',
        body: JSON.stringify({ name: `API Root ${uniq()}` }),
      }),
    )
    categoryId = ((await body(res)).data as unknown as { id: string }).id
  })

  it('creates a product end to end and persists it', async () => {
    const sku = `API-${uniq().toUpperCase()}`
    const res = await createProduct(
      req('/api/catalog/products', {
        method: 'POST',
        body: JSON.stringify({
          sku,
          name: `API Turmeric ${uniq()}`,
          categoryId,
          brand: 'Triyara',
          hsCode: '09103020',
          countryOfOrigin: 'IN',
          specifications: [{ definitionId, value: '8' }],
        }),
      }),
    )

    expect(res.status).toBe(201)
    expect(res.headers.get('ETag')).toBe('W/"v1"')

    const created = (await body(res)).data as unknown as {
      id: string
      sku: string
      specifications: Array<{ valueNumber: string | null }>
    }
    expect(created.sku).toBe(sku)
    // The typed EAV projection is written from the definition's dataType.
    expect(Number(created.specifications[0]!.valueNumber)).toBe(8)

    const row = await prisma.product.findUnique({ where: { id: created.id } })
    expect(row).not.toBeNull()
  })

  it('writes an audit row for a create performed through the API', async () => {
    const sku = `API-${uniq().toUpperCase()}`
    const res = await createProduct(
      req('/api/catalog/products', {
        method: 'POST',
        headers: { 'x-request-id': 'audit-probe' },
        body: JSON.stringify({ sku, name: `Audited ${uniq()}`, categoryId }),
      }),
    )
    const created = (await body(res)).data as unknown as { id: string }

    const audit = await prisma.auditLog.findFirst({
      where: { entityType: 'Product', entityId: created.id, action: 'product.created' },
    })
    expect(audit).not.toBeNull()
    expect(audit!.requestId).toBe('audit-probe')
    expect(audit!.actorId).toBe(authState.userId)
  })

  it('enforces optimistic locking against the real row version', async () => {
    const sku = `API-${uniq().toUpperCase()}`
    const created = (
      await body(
        await createProduct(
          req('/api/catalog/products', {
            method: 'POST',
            body: JSON.stringify({ sku, name: `Locked ${uniq()}`, categoryId }),
          }),
        ),
      )
    ).data as unknown as { id: string }

    const first = await patchProduct(
      req(`/api/catalog/products/${created.id}`, {
        method: 'PATCH',
        headers: { 'If-Match': 'W/"v1"' },
        body: JSON.stringify({ name: 'Renamed once' }),
      }),
      params(created.id),
    )
    expect(first.status).toBe(200)
    expect(first.headers.get('ETag')).toBe('W/"v2"')

    // Replaying the stale version must fail.
    const stale = await patchProduct(
      req(`/api/catalog/products/${created.id}`, {
        method: 'PATCH',
        headers: { 'If-Match': 'W/"v1"' },
        body: JSON.stringify({ name: 'Renamed twice' }),
      }),
      params(created.id),
    )
    expect(stale.status).toBe(412)
  })

  it('rejects a duplicate SKU with 409 and points at restore after soft delete', async () => {
    const sku = `API-${uniq().toUpperCase()}`
    const created = (
      await body(
        await createProduct(
          req('/api/catalog/products', {
            method: 'POST',
            body: JSON.stringify({ sku, name: `Dup Source ${uniq()}`, categoryId }),
          }),
        ),
      )
    ).data as unknown as { id: string }

    const dup = await createProduct(
      req('/api/catalog/products', {
        method: 'POST',
        body: JSON.stringify({ sku, name: `Dup ${uniq()}`, categoryId }),
      }),
    )
    expect(dup.status).toBe(409)

    const del = await deleteProduct(
      req(`/api/catalog/products/${created.id}`, {
        method: 'DELETE',
        headers: { 'If-Match': 'W/"v1"' },
      }),
      params(created.id),
    )
    expect(del.status).toBe(200)

    const afterDelete = await createProduct(
      req('/api/catalog/products', {
        method: 'POST',
        body: JSON.stringify({ sku, name: `Recreate ${uniq()}`, categoryId }),
      }),
    )
    expect(afterDelete.status).toBe(409)
    const msg = JSON.stringify((await body(afterDelete)).errors)
    expect(msg).toMatch(/restore it instead/i)
  })

  it('excludes soft-deleted products from lists unless asked', async () => {
    const sku = `API-${uniq().toUpperCase()}`
    const created = (
      await body(
        await createProduct(
          req('/api/catalog/products', {
            method: 'POST',
            body: JSON.stringify({ sku, name: `Hidden ${uniq()}`, categoryId }),
          }),
        ),
      )
    ).data as unknown as { id: string }

    await deleteProduct(
      req(`/api/catalog/products/${created.id}`, {
        method: 'DELETE',
        headers: { 'If-Match': 'W/"v1"' },
      }),
      params(created.id),
    )

    const plain = (
      await body(
        await listProducts(req(`/api/catalog/products?categoryId=${categoryId}&limit=100`)),
      )
    ).data as unknown as Array<{ id: string }>
    expect(plain.map((p) => p.id)).not.toContain(created.id)

    const withDeleted = (
      await body(
        await listProducts(
          req(`/api/catalog/products?categoryId=${categoryId}&limit=100&includeDeleted=true`),
        ),
      )
    ).data as unknown as Array<{ id: string }>
    expect(withDeleted.map((p) => p.id)).toContain(created.id)
  })

  it('paginates by cursor without repeating rows', async () => {
    const cat = (
      await body(
        await createCategory(
          req('/api/catalog/categories', {
            method: 'POST',
            body: JSON.stringify({ name: `Paged ${uniq()}` }),
          }),
        ),
      )
    ).data as unknown as { id: string }

    for (let i = 0; i < 4; i++) {
      await createProduct(
        req('/api/catalog/products', {
          method: 'POST',
          body: JSON.stringify({
            sku: `API-${uniq().toUpperCase()}`,
            name: `Paged ${i} ${uniq()}`,
            categoryId: cat.id,
          }),
        }),
      )
    }

    const p1 = await body(
      await listProducts(req(`/api/catalog/products?categoryId=${cat.id}&limit=2`)),
    )
    const cursor = (p1.meta as unknown as { pagination: { nextCursor: string } }).pagination
      .nextCursor
    expect(cursor).toBeTruthy()

    const p2 = await body(
      await listProducts(
        req(`/api/catalog/products?categoryId=${cat.id}&limit=2&cursor=${cursor}`),
      ),
    )
    const ids1 = (p1.data as unknown as Array<{ id: string }>).map((p) => p.id)
    const ids2 = (p2.data as unknown as Array<{ id: string }>).map((p) => p.id)
    expect(ids1.filter((id) => ids2.includes(id))).toHaveLength(0)
  })

  it('searches across name and sku', async () => {
    const marker = uniq().toUpperCase()
    await createProduct(
      req('/api/catalog/products', {
        method: 'POST',
        body: JSON.stringify({ sku: `API-${marker}`, name: `Searchable ${marker}`, categoryId }),
      }),
    )
    const found = (await body(await listProducts(req(`/api/catalog/products?q=${marker}`))))
      .data as unknown as Array<{ sku: string }>
    expect(found.length).toBeGreaterThan(0)
  })

  it('refuses a write from a role without the catalogue with 403, but allows the read', async () => {
    // EXPORTER was here until F3; VERIFIER holds `read all` and no catalogue
    // write, so it is what proves the 403 path still works.
    authState.roles = ['VERIFIER']
    try {
      const denied = await createProduct(
        req('/api/catalog/products', {
          method: 'POST',
          body: JSON.stringify({ sku: `API-${uniq()}`, name: `Denied ${uniq()}`, categoryId }),
        }),
      )
      expect(denied.status).toBe(403)

      const read = await listProducts(req('/api/catalog/products?limit=1'))
      expect(read.status).toBe(200)
    } finally {
      authState.roles = ['ADMIN']
    }
  })

  /**
   * F3 at the HTTP boundary, against real PostgreSQL.
   *
   * The ability and service tests prove the matrix and that the services
   * consult it. These prove the whole stack agrees, and - the assertion that
   * carries the policy - that an exporter's `update` does not open DELETE or
   * the restore endpoint.
   */
  it('lets an EXPORTER create and update a product through the API', async () => {
    authState.roles = ['EXPORTER']
    try {
      const sku = `API-${uniq()}`
      const created = await createProduct(
        req('/api/catalog/products', {
          method: 'POST',
          body: JSON.stringify({ sku, name: `Exporter ${uniq()}`, categoryId }),
        }),
      )
      expect(created.status).toBe(201)
      const product = (await body(created)).data as unknown as { id: string; version: number }

      const patched = await patchProduct(
        req(`/api/catalog/products/${product.id}`, {
          method: 'PATCH',
          headers: { 'If-Match': `W/"v${product.version}"` },
          body: JSON.stringify({ name: `Renamed ${uniq()}` }),
        }),
        params(product.id),
      )
      expect(patched.status).toBe(200)
    } finally {
      authState.roles = ['ADMIN']
    }
  })

  it('refuses an EXPORTER both DELETE and the restore endpoint with 403', async () => {
    // Created and deleted as ADMIN, so the row genuinely exists and is
    // genuinely soft-deleted before the exporter is tested against it.
    const created = await createProduct(
      req('/api/catalog/products', {
        method: 'POST',
        body: JSON.stringify({ sku: `API-${uniq()}`, name: `Doomed ${uniq()}`, categoryId }),
      }),
    )
    const product = (await body(created)).data as unknown as { id: string; version: number }

    authState.roles = ['EXPORTER']
    try {
      const deleteDenied = await deleteProduct(
        req(`/api/catalog/products/${product.id}`, {
          method: 'DELETE',
          headers: { 'If-Match': `W/"v${product.version}"` },
        }),
        params(product.id),
      )
      expect(deleteDenied.status).toBe(403)
    } finally {
      authState.roles = ['ADMIN']
    }

    // ADMIN removes it, so there is a deleted row to attempt a restore on.
    const removed = await deleteProduct(
      req(`/api/catalog/products/${product.id}`, {
        method: 'DELETE',
        headers: { 'If-Match': `W/"v${product.version}"` },
      }),
      params(product.id),
    )
    expect(removed.status).toBe(200)
    const deleted = (await body(removed)).data as unknown as { version: number }

    authState.roles = ['EXPORTER']
    try {
      const restoreDenied = await restoreProduct(
        req(`/api/catalog/products/${product.id}/restore`, {
          method: 'POST',
          headers: { 'If-Match': `W/"v${deleted.version}"` },
        }),
        params(product.id),
      )
      // The assertion the whole change turns on: restore asserts `manage`, so
      // the create/update grant cannot reach it.
      expect(restoreDenied.status).toBe(403)
    } finally {
      authState.roles = ['ADMIN']
    }
  })

  it('lets an EXPORTER create and update a category, but not delete one', async () => {
    authState.roles = ['EXPORTER']
    try {
      const created = await createCategory(
        req('/api/catalog/categories', {
          method: 'POST',
          body: JSON.stringify({ name: `Exporter cat ${uniq()}` }),
        }),
      )
      expect(created.status).toBe(201)
      const category = (await body(created)).data as unknown as { id: string; version: number }

      const patched = await patchCategory(
        req(`/api/catalog/categories/${category.id}`, {
          method: 'PATCH',
          headers: { 'If-Match': `W/"v${category.version}"` },
          body: JSON.stringify({ name: `Renamed cat ${uniq()}` }),
        }),
        params(category.id),
      )
      expect(patched.status).toBe(200)

      const deleteDenied = await deleteCategory(
        req(`/api/catalog/categories/${category.id}`, {
          method: 'DELETE',
          headers: { 'If-Match': `W/"v${category.version + 1}"` },
        }),
        params(category.id),
      )
      expect(deleteDenied.status).toBe(403)
    } finally {
      authState.roles = ['ADMIN']
    }
  })

  it('records the exporter as the actor on a catalogue write', async () => {
    // Tenant isolation and the audit trail come from the mutation context, not
    // the ability, so widening the grant must leave both intact.
    authState.roles = ['EXPORTER']
    let created: { id: string }
    try {
      const res = await createProduct(
        req('/api/catalog/products', {
          method: 'POST',
          headers: { 'x-request-id': 'f3-exporter-probe' },
          body: JSON.stringify({
            sku: `API-${uniq().toUpperCase()}`,
            name: `Audited by exporter ${uniq()}`,
            categoryId,
          }),
        }),
      )
      expect(res.status).toBe(201)
      created = (await body(res)).data as unknown as { id: string }
    } finally {
      authState.roles = ['ADMIN']
    }

    const audit = await prisma.auditLog.findFirst({
      where: { entityType: 'Product', entityId: created.id, action: 'product.created' },
    })
    expect(audit).not.toBeNull()
    expect(audit!.actorId).toBe(authState.userId)
    expect(audit!.organizationId).toBe(authState.organizationId)
    expect(audit!.requestId).toBe('f3-exporter-probe')
  })

  it('isolates by organization: another org cannot read this org rows', async () => {
    const other = await prisma.organization.upsert({
      where: { slug: 'catalog-api-other' },
      update: {},
      create: { name: 'Other Org', slug: 'catalog-api-other' },
    })
    const mine = authState.organizationId
    authState.organizationId = other.id
    try {
      const res = await listProducts(
        req(`/api/catalog/products?categoryId=${categoryId}&limit=100`),
      )
      const rows = (await body(res)).data as unknown as unknown[]
      expect(rows).toHaveLength(0)
    } finally {
      authState.organizationId = mine
    }
  })

  it('blocks deleting a category that still holds products (409)', async () => {
    const cat = (
      await body(
        await createCategory(
          req('/api/catalog/categories', {
            method: 'POST',
            body: JSON.stringify({ name: `Held ${uniq()}` }),
          }),
        ),
      )
    ).data as unknown as { id: string; version: number }

    await createProduct(
      req('/api/catalog/products', {
        method: 'POST',
        body: JSON.stringify({
          sku: `API-${uniq().toUpperCase()}`,
          name: `Holder ${uniq()}`,
          categoryId: cat.id,
        }),
      }),
    )

    const res = await deleteCategory(
      req(`/api/catalog/categories/${cat.id}`, {
        method: 'DELETE',
        headers: { 'If-Match': `W/"v${cat.version}"` },
      }),
      params(cat.id),
    )
    expect(res.status).toBe(409)
  })

  it('rewrites the subtree path when a category is moved via PATCH', async () => {
    const a = (
      await body(
        await createCategory(
          req('/api/catalog/categories', {
            method: 'POST',
            body: JSON.stringify({ name: `MA ${uniq()}` }),
          }),
        ),
      )
    ).data as unknown as { id: string; version: number; path: string }
    const b = (
      await body(
        await createCategory(
          req('/api/catalog/categories', {
            method: 'POST',
            body: JSON.stringify({ name: `MB ${uniq()}`, parentId: a.id }),
          }),
        ),
      )
    ).data as unknown as { id: string; path: string }
    const home = (
      await body(
        await createCategory(
          req('/api/catalog/categories', {
            method: 'POST',
            body: JSON.stringify({ name: `MH ${uniq()}` }),
          }),
        ),
      )
    ).data as unknown as { id: string; path: string }

    const moved = await patchCategory(
      req(`/api/catalog/categories/${a.id}`, {
        method: 'PATCH',
        headers: { 'If-Match': `W/"v${a.version}"` },
        body: JSON.stringify({ parentId: home.id }),
      }),
      params(a.id),
    )
    expect(moved.status).toBe(200)

    const childAfter = await prisma.category.findUniqueOrThrow({ where: { id: b.id } })
    const parentAfter = await prisma.category.findUniqueOrThrow({ where: { id: a.id } })
    expect(parentAfter.path.startsWith(home.path)).toBe(true)
    expect(childAfter.path.startsWith(parentAfter.path)).toBe(true)
    expect(childAfter.depth).toBe(2)
  })

  it('serves specification definitions and tags', async () => {
    const specs = await listSpecifications(req('/api/catalog/specifications?limit=100'))
    expect(specs.status).toBe(200)
    const specRows = (await body(specs)).data as unknown as Array<{ id: string }>
    expect(specRows.map((s) => s.id)).toContain(definitionId)

    const tags = await listTags(req('/api/catalog/tags'))
    expect(tags.status).toBe(200)
  })

  it('lists categories ordered by materialised path', async () => {
    const res = await listCategories(req('/api/catalog/categories?limit=100'))
    expect(res.status).toBe(200)
    const rows = (await body(res)).data as unknown as Array<{ path: string }>
    const paths = rows.map((r) => r.path)
    expect([...paths].sort()).toEqual(paths)
  })
  /**
   * The round trips the category write UI performs (PR C).
   *
   * The form reads one category for its ETag version, PATCHes with If-Match,
   * and detaches to the root by sending an explicit null parent. Each of those
   * is a contract the screen depends on and none was covered before, because
   * until now nothing in the UI could write a category at all.
   */
  describe('category write round trips', () => {
    it('serves one category with an ETag the edit form can write back with', async () => {
      authState.roles = ['ADMIN']
      const name = `Edit Target ${uniq()}`
      const created = await createCategory(
        req('/api/catalog/categories', { method: 'POST', body: JSON.stringify({ name }) }),
      )
      expect(created.status).toBe(201)
      const { id } = (await body(created)).data as unknown as { id: string }

      const res = await getCategory(req(`/api/catalog/categories/${id}`), params(id))
      expect(res.status).toBe(200)
      // The form prefers the ETag over the row's own version, so it has to be
      // here: without it every first save would 428.
      expect(res.headers.get('etag')).toMatch(/^W\/"v\d+"$/)
      const fetched = (await body(res)).data as unknown as { name: string; version: number }
      expect(fetched.name).toBe(name)
      expect(fetched.version).toBe(1)
    })

    it('completes a create then update round trip as an EXPORTER', async () => {
      authState.roles = ['EXPORTER']
      const created = await createCategory(
        req('/api/catalog/categories', {
          method: 'POST',
          body: JSON.stringify({ name: `Exporter Cat ${uniq()}`, sortOrder: 5 }),
        }),
      )
      expect(created.status).toBe(201)
      const made = (await body(created)).data as unknown as {
        id: string
        version: number
        slug: string
        sortOrder: number
      }
      expect(made.sortOrder).toBe(5)

      const renamed = `Exporter Renamed ${uniq()}`
      const patched = await patchCategory(
        req(`/api/catalog/categories/${made.id}`, {
          method: 'PATCH',
          headers: { 'If-Match': `W/"v${made.version}"` },
          body: JSON.stringify({ name: renamed, description: 'Set by an exporter.' }),
        }),
        params(made.id),
      )
      expect(patched.status).toBe(200)
      const after = (await body(patched)).data as unknown as {
        name: string
        description: string
        sortOrder: number
        version: number
      }
      expect(after.name).toBe(renamed)
      expect(after.description).toBe('Set by an exporter.')
      // patchSchema, not .partial(): renaming must not reset the fields the
      // request left out.
      expect(after.sortOrder).toBe(5)
      expect(after.version).toBe(2)
    })

    it('detaches a child to the root when the form clears the parent', async () => {
      authState.roles = ['ADMIN']
      const parent = await createCategory(
        req('/api/catalog/categories', {
          method: 'POST',
          body: JSON.stringify({ name: `Detach Parent ${uniq()}` }),
        }),
      )
      const parentRow = (await body(parent)).data as unknown as { id: string }

      const child = await createCategory(
        req('/api/catalog/categories', {
          method: 'POST',
          body: JSON.stringify({ name: `Detach Child ${uniq()}`, parentId: parentRow.id }),
        }),
      )
      const childRow = (await body(child)).data as unknown as {
        id: string
        version: number
        depth: number
        slug: string
      }
      expect(childRow.depth).toBe(1)

      // `parentId: null` is what the form sends for "top level". `undefined`
      // would mean "leave the parent alone", which is the bug this pins.
      const moved = await patchCategory(
        req(`/api/catalog/categories/${childRow.id}`, {
          method: 'PATCH',
          headers: { 'If-Match': `W/"v${childRow.version}"` },
          body: JSON.stringify({ parentId: null }),
        }),
        params(childRow.id),
      )
      expect(moved.status).toBe(200)
      const root = (await body(moved)).data as unknown as {
        parentId: string | null
        depth: number
        path: string
      }
      expect(root.parentId).toBeNull()
      expect(root.depth).toBe(0)
      expect(root.path).toBe(`/${childRow.slug}`)
    })

    /**
     * The two shapes the form's parent list leaves out.
     *
     * The filter there is an affordance - it stops the screen offering a
     * guaranteed failure. These assert the server refuses them regardless, so
     * the affordance is never load-bearing.
     */
    it('still refuses a self-parent and a move beneath a descendant', async () => {
      authState.roles = ['ADMIN']
      const top = await createCategory(
        req('/api/catalog/categories', {
          method: 'POST',
          body: JSON.stringify({ name: `Cycle Top ${uniq()}` }),
        }),
      )
      const topRow = (await body(top)).data as unknown as { id: string; version: number }

      const deep = await createCategory(
        req('/api/catalog/categories', {
          method: 'POST',
          body: JSON.stringify({ name: `Cycle Deep ${uniq()}`, parentId: topRow.id }),
        }),
      )
      const deepRow = (await body(deep)).data as unknown as { id: string }

      const ontoSelf = await patchCategory(
        req(`/api/catalog/categories/${topRow.id}`, {
          method: 'PATCH',
          headers: { 'If-Match': `W/"v${topRow.version}"` },
          body: JSON.stringify({ parentId: topRow.id }),
        }),
        params(topRow.id),
      )
      expect(ontoSelf.status).toBe(422)

      const ontoDescendant = await patchCategory(
        req(`/api/catalog/categories/${topRow.id}`, {
          method: 'PATCH',
          headers: { 'If-Match': `W/"v${topRow.version}"` },
          body: JSON.stringify({ parentId: deepRow.id }),
        }),
        params(topRow.id),
      )
      expect(ontoDescendant.status).toBe(422)
    })

    it('rejects a duplicate slug with 409 rather than a second row', async () => {
      authState.roles = ['EXPORTER']
      const slug = `dup-${uniq()}`
      const first = await createCategory(
        req('/api/catalog/categories', {
          method: 'POST',
          body: JSON.stringify({ name: `Dup One ${uniq()}`, slug }),
        }),
      )
      expect(first.status).toBe(201)

      const second = await createCategory(
        req('/api/catalog/categories', {
          method: 'POST',
          body: JSON.stringify({ name: `Dup Two ${uniq()}`, slug }),
        }),
      )
      expect(second.status).toBe(409)
    })
  })

  describe('category hierarchy integrity on restore', () => {
    // Earlier cases in this file reassign `authState.roles` to exercise EXPORTER
    // and leave it there. Delete and restore are both ADMIN-only, so state the
    // role rather than inherit whatever ran last.
    beforeEach(() => {
      authState.roles = ['ADMIN']
    })

    /** Creates a category and returns it. */
    const mkCategory = async (name: string, parentId?: string) =>
      (
        await body(
          await createCategory(
            req('/api/catalog/categories', {
              method: 'POST',
              body: JSON.stringify({ name, ...(parentId ? { parentId } : {}) }),
            }),
          ),
        )
      ).data as unknown as { id: string; version: number; parentId: string | null }

    const del = (id: string, version: number) =>
      deleteCategory(
        req(`/api/catalog/categories/${id}`, {
          method: 'DELETE',
          headers: { 'If-Match': `W/"v${version}"` },
        }),
        params(id),
      )

    const restore = (id: string, version: number) =>
      restoreCategory(
        req(`/api/catalog/categories/${id}/restore`, {
          method: 'POST',
          headers: { 'If-Match': `W/"v${version}"` },
        }),
        params(id),
      )

    /**
     * Builds the state the bug produced: a child and its parent both deleted.
     *
     * `delete` refuses a category that still has live children, so the child has
     * to go first - which is exactly why the child could then be restored on its
     * own and left hanging off a deleted parent.
     */
    async function deletedPair() {
      const parent = await mkCategory(`Restore Parent ${uniq()}`)
      const child = await mkCategory(`Restore Child ${uniq()}`, parent.id)
      expect((await del(child.id, 1)).status).toBe(200)
      expect((await del(parent.id, 1)).status, 'parent deletes once no live child remains').toBe(
        200,
      )
      return { parent, child }
    }

    it('refuses to restore a child while its parent is still deleted', async () => {
      const { child } = await deletedPair()

      const res = await restore(child.id, 2)
      const payload = await body(res)

      // 409, not 404: the category exists and may be restored - just not yet,
      // and not on its own. Same answer `delete` gives for the mirror rule.
      expect(res.status).toBe(409)
      expect(payload.errors).toEqual([
        { code: 'CONFLICT', message: 'Restore the parent category first.' },
      ])

      // And it really is still deleted - the refusal is not cosmetic.
      const row = await prisma.category.findUniqueOrThrow({ where: { id: child.id } })
      expect(row.deletedAt).not.toBeNull()
    })

    it('is a gate and not a wall: parent first, then the child', async () => {
      const { parent, child } = await deletedPair()

      expect((await restore(parent.id, 2)).status, 'a root parent restores freely').toBe(200)
      const res = await restore(child.id, 2)
      expect(res.status, 'and now the child does too').toBe(200)

      const after = (await body(res)).data as unknown as { parentId: string; deletedAt: null }
      expect(after.parentId, 'still under the same parent').toBe(parent.id)
      expect(after.deletedAt).toBeNull()
    })

    it('does not accept a live parent from another organization', async () => {
      const { parent, child } = await deletedPair()

      // A same-id parent cannot be forged across tenants, so assert the check is
      // org-scoped the only way that is meaningful: another org's live category
      // must not unblock this restore, and the answer must not reveal it either.
      const other = await prisma.organization.create({
        data: { name: `Other ${uniq()}`, slug: `other-${uniq()}` },
      })
      await prisma.category.create({
        data: {
          organizationId: other.id,
          name: 'Decoy',
          slug: `decoy-${uniq()}`,
          path: '/decoy',
          depth: 0,
        },
      })

      const res = await restore(child.id, 2)
      expect(res.status).toBe(409)
      const payload = await body(res)
      expect(payload.errors).toEqual([
        { code: 'CONFLICT', message: 'Restore the parent category first.' },
      ])
      expect(parent.id).toBeTruthy()
    })

    it('leaves nothing behind when it refuses: no audit row, no version bump', async () => {
      const { child } = await deletedPair()
      const auditBefore = await prisma.auditLog.count({
        where: { entityType: 'Category', entityId: child.id, action: 'category.restored' },
      })
      const rowBefore = await prisma.category.findUniqueOrThrow({ where: { id: child.id } })

      expect((await restore(child.id, 2)).status).toBe(409)

      // The guard sits inside the same transaction as the write, so a refusal
      // has to be a complete no-op - not a partial one. All three of these have
      // bitten real systems: an audit row claiming a restore that did not
      // happen, a version bumped so the caller's next If-Match fails for the
      // wrong reason, and a row left half-restored.
      const auditAfter = await prisma.auditLog.count({
        where: { entityType: 'Category', entityId: child.id, action: 'category.restored' },
      })
      const rowAfter = await prisma.category.findUniqueOrThrow({ where: { id: child.id } })

      expect(auditAfter, 'no audit row claiming the restore happened').toBe(auditBefore)
      expect(rowAfter.version, 'version untouched, so retrying with v2 still works').toBe(
        rowBefore.version,
      )
      expect(rowAfter.deletedAt, 'still deleted').not.toBeNull()
    })

    /**
     * Which failure a caller hears when two things are wrong at once.
     *
     * The guard runs before the version-gated write, so a stale `If-Match` on a
     * child whose parent is deleted answers 409 rather than 412. That is pinned
     * deliberately rather than left to chance: `delete` already orders its own
     * constraint the same way, ahead of the version check, and a caller who
     * fixes the parent and retries gets the 412 next. Flipping the order would
     * be defensible - a stale version means the whole view may be stale - but it
     * would make restore disagree with delete, which is the worse outcome.
     */
    it('reports the hierarchy conflict ahead of a stale version', async () => {
      const { child } = await deletedPair()

      const res = await restore(child.id, 99)

      expect(res.status).toBe(409)
      expect((await body(res)).errors).toEqual([
        { code: 'CONFLICT', message: 'Restore the parent category first.' },
      ])
    })

    /**
     * The API contract the form now relies on.
     *
     * `reparenting` is `data.parentId !== undefined`, so a patch that omits the
     * field does not re-resolve the parent. That is what lets a row already in
     * the broken state - a live child under a deleted parent, which existed
     * before the guard above - still be renamed.
     */
    it('renames a category under a deleted parent only when parentId is omitted', async () => {
      const { parent, child } = await deletedPair()
      // Reproduce a legacy row: restore the child directly, bypassing the guard
      // that now prevents this state from being created through the API.
      await prisma.category.update({ where: { id: child.id }, data: { deletedAt: null } })
      const live = await prisma.category.findUniqueOrThrow({ where: { id: child.id } })

      const withParent = await patchCategory(
        req(`/api/catalog/categories/${child.id}`, {
          method: 'PATCH',
          headers: { 'If-Match': `W/"v${live.version}"` },
          body: JSON.stringify({ name: 'Renamed the old way', parentId: parent.id }),
        }),
        params(child.id),
      )
      expect(withParent.status, 'sending parentId still asks for a move, and is refused').toBe(404)

      const omitted = await patchCategory(
        req(`/api/catalog/categories/${child.id}`, {
          method: 'PATCH',
          headers: { 'If-Match': `W/"v${live.version}"` },
          body: JSON.stringify({ name: 'Renamed the new way' }),
        }),
        params(child.id),
      )
      expect(omitted.status, 'omitting it is a rename, and succeeds').toBe(200)
      const after = (await body(omitted)).data as unknown as { name: string; parentId: string }
      expect(after.name).toBe('Renamed the new way')
      expect(after.parentId, 'and the parent is untouched').toBe(parent.id)
    })
  })
})
