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
 * ADMIN is the only role holding catalogue writes: it has `manage all`, while
 * EXPORTER has `read all` plus create/update on a list that names neither
 * Category nor Product, and READ_ONLY has `read all` alone. So every internal
 * role reads the tree and only ADMIN is offered New category.
 *
 * Hidden rather than disabled, matching the product list: a greyed control
 * teaches an exporter only that something exists they cannot have.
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

    it('HIDES New category from an EXPORTER - the catalogue is ADMIN-write', async () => {
      server.use(...handlers())
      renderWithProviders(<CategoryTree />, { roles: ['EXPORTER'] })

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
    it('offers New category in the empty state to an ADMIN only', async () => {
      server.use(...handlers([]))
      const { unmount } = renderWithProviders(<CategoryTree />, { roles: ['ADMIN'] })

      expect(await screen.findByText('No categories yet')).toBeInTheDocument()
      // Two, and both are intended: the page header's and the empty state's own
      // copy. Asserting the count is what proves the second one is gated too -
      // `getByRole` would have thrown on the pair, and `queryBy` returning
      // something would pass even if only one were present.
      expect(screen.getAllByRole('link', { name: 'New category' })).toHaveLength(2)
      unmount()

      server.use(...handlers([]))
      renderWithProviders(<CategoryTree />, { roles: ['EXPORTER'] })

      expect(await screen.findByText('No categories yet')).toBeInTheDocument()
      expect(screen.queryAllByRole('link', { name: 'New category' })).toHaveLength(0)
    })
  })
})
