import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { http, HttpResponse, ok, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'

import { CategoryTree } from '../category-tree'

const SPICES = {
  id: 'c1',
  name: 'Spices',
  slug: 'spices',
  description: null,
  parentId: null,
  path: '/spices',
  depth: 0,
  sortOrder: 0,
  isActive: true,
  version: 1,
  deletedAt: null,
}

function handlers(categories: unknown[] = [SPICES]) {
  return [http.get('/api/catalog/categories', () => HttpResponse.json(ok(categories)))]
}

/**
 * Authorization on the category screen.
 *
 * Since F3, ADMIN and EXPORTER hold catalogue writes: ADMIN through
 * `manage all`, EXPORTER through a named create/update grant on Product and
 * Category. VERIFIER and READ_ONLY hold `read all` and nothing else. So every
 * internal role reads the tree, and New category is offered to the two writers.
 *
 * Delete and restore are not part of that grant - restore asserts `manage` -
 * so the restore control stays ADMIN's, which `restore-ui.test.tsx` pins.
 *
 * Hidden rather than disabled, matching the product list: a greyed control
 * teaches a reader only that something exists they cannot have.
 */
describe('CategoryTree', () => {
  it('renders the tree for any internal role', async () => {
    server.use(...handlers())
    renderWithProviders(<CategoryTree />)

    expect(await screen.findByRole('tree', { name: 'Category tree' })).toBeInTheDocument()
    expect(screen.getByText('Spices')).toBeInTheDocument()
  })

  describe('authorization', () => {
    it('shows New category to an ADMIN', async () => {
      server.use(...handlers())
      renderWithProviders(<CategoryTree />, { roles: ['ADMIN'] })

      await screen.findByRole('tree')
      expect(screen.getByRole('link', { name: 'New category' })).toBeInTheDocument()
    })

    it('shows New category to an EXPORTER - F3 granted the catalogue', async () => {
      server.use(...handlers())
      renderWithProviders(<CategoryTree />, { roles: ['EXPORTER'] })

      await screen.findByRole('tree')
      // This asserted the opposite until F3. An exporter now holds
      // create/update on Category, so the control is theirs.
      expect(screen.getByRole('link', { name: 'New category' })).toBeInTheDocument()
    })

    it('hides New category from a VERIFIER', async () => {
      server.use(...handlers())
      renderWithProviders(<CategoryTree />, { roles: ['VERIFIER'] })

      await screen.findByRole('tree')
      expect(screen.queryByRole('link', { name: 'New category' })).toBeNull()
    })

    it('hides New category from a READ_ONLY user', async () => {
      server.use(...handlers())
      renderWithProviders(<CategoryTree />, { roles: ['READ_ONLY'] })

      await screen.findByRole('tree')
      expect(screen.queryByRole('link', { name: 'New category' })).toBeNull()
    })

    it('still lets an EXPORTER read the tree', async () => {
      server.use(...handlers())
      renderWithProviders(<CategoryTree />, { roles: ['EXPORTER'] })

      expect(await screen.findByRole('tree', { name: 'Category tree' })).toBeInTheDocument()
      expect(screen.getByText('Spices')).toBeInTheDocument()
    })

    // The empty state carries its own copy of the control, so it needs its own
    // assertion - gating one site and not the other is exactly the kind of gap
    // this PR exists to close.
    it('offers New category in the empty state to the catalogue writers only', async () => {
      // Two, and both are intended: the page header's and the empty state's own
      // copy. Asserting the count is what proves the second one is gated too -
      // `getByRole` would have thrown on the pair, and `queryBy` returning
      // something would pass even if only one were present.
      for (const role of ['ADMIN', 'EXPORTER'] as const) {
        server.use(...handlers([]))
        const view = renderWithProviders(<CategoryTree />, { roles: [role] })

        expect(await screen.findByText('No categories yet')).toBeInTheDocument()
        expect(screen.getAllByRole('link', { name: 'New category' }), role).toHaveLength(2)
        view.unmount()
      }

      // And the readers prove the gate is still doing work.
      for (const role of ['VERIFIER', 'READ_ONLY'] as const) {
        server.use(...handlers([]))
        const view = renderWithProviders(<CategoryTree />, { roles: [role] })

        expect(await screen.findByText('No categories yet')).toBeInTheDocument()
        expect(screen.queryAllByRole('link', { name: 'New category' }), role).toHaveLength(0)
        view.unmount()
      }
    })
  })

  /**
   * The per-row edit control asks for `update`, which is the ability the API
   * checks on PATCH - not the `manage` that guards restore in the same row.
   * Keeping those two apart in the UI is the whole point of the F3 split, so
   * each is asserted against its own role set.
   */
  describe('the edit control', () => {
    for (const role of ['ADMIN', 'EXPORTER'] as const) {
      it(`offers it to ${role}, linking to that category's edit route`, async () => {
        server.use(...handlers())
        renderWithProviders(<CategoryTree />, { roles: [role] })

        await screen.findByRole('tree')
        const edit = screen.getByRole('link', { name: 'Edit Spices' })
        expect(edit).toHaveAttribute('href', '/catalog/categories/c1/edit')
      })
    }

    for (const role of ['VERIFIER', 'READ_ONLY'] as const) {
      it(`hides it from ${role}`, async () => {
        server.use(...handlers())
        renderWithProviders(<CategoryTree />, { roles: [role] })

        await screen.findByRole('tree')
        expect(screen.queryByRole('link', { name: 'Edit Spices' })).toBeNull()
      })
    }

    // A soft-deleted category cannot be PATCHed - the repository's WHERE
    // includes `deletedAt: null` - so offering an edit link would be offering a
    // 404. Restore is the only thing to do with that row, and it is ADMIN's.
    it('leaves a deleted row with restore and no edit link, even for an ADMIN', async () => {
      server.use(...handlers([{ ...SPICES, deletedAt: '2026-01-01T00:00:00.000Z' }]))
      renderWithProviders(<CategoryTree />, { roles: ['ADMIN'] })

      await screen.findByRole('tree')
      expect(screen.queryByRole('link', { name: 'Edit Spices' })).toBeNull()
      expect(screen.getByRole('button', { name: /restore/i })).toBeInTheDocument()
    })
  })
  /**
   * The cursor the list hook used to throw away.
   *
   * 100 is the API's hard cap on a page. The hook asked for exactly that,
   * computed `nextCursor` and returned it to nobody - so category 101 onward
   * simply did not exist as far as any screen was concerned.
   *
   * The tree is where that is worst: it assembles a hierarchy from a flat list,
   * and `buildCategoryTree` treats a node whose parent is absent as a root. A
   * truncated page does not just hide the tail, it silently redraws the shape of
   * everything whose parent fell past the cap. The same list feeds the category
   * form's parent picker, where an unfetched category cannot be chosen at all.
   */
  describe('pagination', () => {
    it('follows the cursor instead of stopping at the first page', async () => {
      // 100 roots, filling the page exactly, plus a cursor. Then one more
      // category that only a second request can reach.
      const page1 = Array.from({ length: 100 }, (_, i) => ({
        ...SPICES,
        id: `p1-${i}`,
        name: `Bulk ${i}`,
        slug: `bulk-${i}`,
        path: `/bulk-${i}`,
      }))
      const page2 = [
        { ...SPICES, id: 'p2-0', name: 'Zebra Mussels', slug: 'zebra', path: '/zebra' },
      ]

      const seen: Array<string | null> = []
      server.use(
        http.get('/api/catalog/categories', ({ request }) => {
          const cursor = new URL(request.url).searchParams.get('cursor')
          seen.push(cursor)
          return cursor
            ? HttpResponse.json(ok(page2, { nextCursor: null, limit: 100 }))
            : HttpResponse.json(ok(page1, { nextCursor: 'cursor-to-page-2', limit: 100 }))
        }),
      )

      renderWithProviders(<CategoryTree />, { roles: ['ADMIN'] })
      await screen.findByRole('tree')

      // Reached only by following the cursor. Before the fix this was never
      // requested and never rendered.
      expect(await screen.findByText('Zebra Mussels')).toBeInTheDocument()
      expect(screen.getByText('Bulk 0')).toBeInTheDocument()

      // Two requests, the second carrying the cursor the first handed back.
      expect(seen).toEqual([null, 'cursor-to-page-2'])
    })

    it('stops after a single request when there is no cursor', async () => {
      let requests = 0
      server.use(
        http.get('/api/catalog/categories', () => {
          requests++
          return HttpResponse.json(ok([SPICES], { nextCursor: null, limit: 100 }))
        }),
      )

      renderWithProviders(<CategoryTree />, { roles: ['ADMIN'] })
      await screen.findByRole('tree')
      await screen.findByText('Spices')

      expect(requests).toBe(1)
    })

    // A cursor that never resolves must not hang the screen. The walk is bounded,
    // so it terminates and reports the list as incomplete rather than spinning.
    it('gives up on a cursor that never ends, rather than looping forever', async () => {
      let requests = 0
      server.use(
        http.get('/api/catalog/categories', () => {
          requests++
          return HttpResponse.json(
            ok([{ ...SPICES, id: `loop-${requests}`, slug: `loop-${requests}` }], {
              nextCursor: 'always-another',
              limit: 100,
            }),
          )
        }),
      )

      renderWithProviders(<CategoryTree />, { roles: ['ADMIN'] })
      await screen.findByRole('tree')

      // Bounded at 100 pages, so it finishes instead of never resolving.
      await waitFor(() => expect(requests).toBe(100))
      expect(screen.getByRole('tree')).toBeInTheDocument()
    })
  })
})
