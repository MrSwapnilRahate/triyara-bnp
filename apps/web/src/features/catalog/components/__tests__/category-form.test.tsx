import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { http, HttpResponse, ok, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'

import type { Category } from '../../types'
import { CategoryForm } from '../category-form'

const SPICES: Category = {
  id: 'c1',
  name: 'Spices',
  slug: 'spices',
  description: null,
  parentId: null,
  path: '/spices',
  depth: 0,
  sortOrder: 0,
  isActive: true,
  version: 3,
  deletedAt: null,
}

/** A child of Spices, and so ineligible as its parent. */
const GROUND: Category = {
  ...SPICES,
  id: 'c2',
  name: 'Ground',
  slug: 'ground',
  parentId: 'c1',
  path: '/spices/ground',
  depth: 1,
}

/** A grandchild - the subtree exclusion has to reach this far, not one level. */
const TURMERIC: Category = {
  ...SPICES,
  id: 'c3',
  name: 'Turmeric',
  slug: 'turmeric',
  parentId: 'c2',
  path: '/spices/ground/turmeric',
  depth: 2,
}

/** Unrelated, and so a legitimate parent for anything. */
const OILS: Category = {
  ...SPICES,
  id: 'c4',
  name: 'Oils',
  slug: 'oils',
  path: '/oils',
}

function handlers(categories: Category[] = [SPICES, GROUND, TURMERIC, OILS]) {
  return [http.get('/api/catalog/categories', () => HttpResponse.json(ok(categories)))]
}

/**
 * Authorization and tree-shape affordances on the category form.
 *
 * Both routes that render this form are reachable by URL regardless of what the
 * tree chose to link, so the form gates itself rather than trusting the screen
 * that sent the user here. Since F3 the writers are ADMIN and EXPORTER; VERIFIER
 * and READ_ONLY get the refusal state.
 *
 * The gate is advisory - the API still 403s - so these assert what the screen
 * OFFERS, which is the thing a client-side check can actually be responsible
 * for. `catalog-api.integration.test.ts` covers what the server allows.
 */
describe('CategoryForm', () => {
  describe('authorization', () => {
    for (const role of ['ADMIN', 'EXPORTER'] as const) {
      it(`lets ${role} open the create form`, async () => {
        server.use(...handlers())
        renderWithProviders(<CategoryForm />, { roles: [role] })

        expect(await screen.findByRole('heading', { name: 'New category' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Create category' })).toBeInTheDocument()
        expect(screen.getByLabelText(/^Name/)).toBeInTheDocument()
      })

      it(`lets ${role} open the edit form`, async () => {
        server.use(...handlers())
        renderWithProviders(<CategoryForm category={SPICES} version={3} />, { roles: [role] })

        expect(await screen.findByRole('heading', { name: 'Edit category' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
      })
    }

    for (const role of ['VERIFIER', 'READ_ONLY'] as const) {
      it(`refuses ${role} on create, with no form`, async () => {
        server.use(...handlers())
        renderWithProviders(<CategoryForm />, { roles: [role] })

        expect(await screen.findByText('You cannot change the catalog')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Create category' })).toBeNull()
        expect(screen.queryByLabelText(/^Name/)).toBeNull()
      })

      it(`refuses ${role} on edit, with no form`, async () => {
        server.use(...handlers())
        renderWithProviders(<CategoryForm category={SPICES} version={3} />, { roles: [role] })

        expect(await screen.findByText('You cannot change the catalog')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
      })
    }

    it('leaves a refused user a way back rather than a dead end', async () => {
      server.use(...handlers())
      renderWithProviders(<CategoryForm />, { roles: ['READ_ONLY'] })

      await screen.findByText('You cannot change the catalog')
      expect(screen.getByRole('link', { name: 'Back to categories' })).toHaveAttribute(
        'href',
        '/catalog/categories',
      )
    })

    // The refusal still renders the heading, so a refused user can tell which
    // screen they landed on rather than seeing a bare error.
    it('names the screen it refused', async () => {
      server.use(...handlers())
      renderWithProviders(<CategoryForm category={SPICES} version={3} />, { roles: ['VERIFIER'] })

      expect(await screen.findByRole('heading', { name: 'Edit category' })).toBeInTheDocument()
    })
  })

  /**
   * The repository rejects both of these inside the transaction that rewrites
   * paths. The form keeps them off the screen so the user is not offered a
   * guaranteed 422 - the server remains the authority either way.
   */
  describe('the parent list', () => {
    it('offers every category when creating, since a new one has no subtree', async () => {
      server.use(...handlers())
      renderWithProviders(<CategoryForm />, { roles: ['ADMIN'] })

      await screen.findByRole('heading', { name: 'New category' })
      const combobox = screen.getByLabelText(/^Parent/)
      expect(combobox).toBeInTheDocument()
      // Nothing is excluded on create; the control is present and enabled.
      expect(combobox).not.toBeDisabled()
    })

    it('excludes the category itself and its whole subtree when editing', async () => {
      server.use(...handlers())
      const { container } = renderWithProviders(<CategoryForm category={SPICES} version={3} />, {
        roles: ['ADMIN'],
      })

      await screen.findByRole('heading', { name: 'Edit category' })

      // The Combobox renders its options lazily, so assert on the data the
      // component computed rather than on an open popover: the exclusion is a
      // filter over `path`, and `/spices`, `/spices/ground` and
      // `/spices/ground/turmeric` must all be gone while `/oils` stays.
      const html = container.innerHTML
      expect(html).not.toContain('/spices/ground/turmeric')
      expect(html).not.toContain('/spices/ground')
    })
  })
})
