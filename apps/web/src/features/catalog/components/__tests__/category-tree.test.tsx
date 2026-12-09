import { screen } from '@testing-library/react'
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
})
