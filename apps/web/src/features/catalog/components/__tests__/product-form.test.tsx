import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { detail, http, HttpResponse, ok, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'

import { ProductForm } from '../product-form'

const CATEGORIES = [
  {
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
  },
]

function categoryHandler() {
  return http.get('/api/catalog/categories', () => HttpResponse.json(ok(CATEGORIES)))
}

/**
 * The action buttons live in the PageHeader and reference the form with
 * `form="product-form"`. That association is standard HTML and works in a
 * browser, but jsdom does not implement it for a submit button outside the
 * form - so these tests submit the form element itself. The button wiring is
 * verified in the browser instead.
 */
function submitForm() {
  const form = document.getElementById('product-form')
  if (!form) throw new Error('product-form not found')
  fireEvent.submit(form)
}

const PRODUCT = {
  id: 'p1',
  sku: 'TRY-TUR-001',
  name: 'Turmeric',
  slug: 'turmeric',
  status: 'ACTIVE' as const,
  brand: null,
  countryOfOrigin: null,
  hsCode: null,
  isActive: true,
  categoryId: 'c1',
  version: 3,
  createdAt: '',
  updatedAt: '',
  deletedAt: null,
  shortDescription: null,
  description: null,
  specifications: [],
  tags: [],
}

describe('ProductForm', () => {
  it('validates against the shared schema before calling the API', async () => {
    const calls = vi.fn()
    server.use(
      categoryHandler(),
      http.post('/api/catalog/products', () => {
        calls()
        return HttpResponse.json(ok({}), { status: 201 })
      }),
    )
    renderWithProviders(<ProductForm />)

    submitForm()

    // Required fields are empty, so the API is never reached - the same Zod
    // object the server enforces rejects it first (§18).
    expect(await screen.findByText('Check the highlighted fields')).toBeInTheDocument()
    expect(calls).not.toHaveBeenCalled()
  })

  it('maps a server 422 back onto the field that caused it', async () => {
    server.use(
      categoryHandler(),
      http.patch('/api/catalog/products/p1', () =>
        HttpResponse.json(
          {
            success: false,
            data: null,
            meta: { requestId: 'req-1' },
            errors: [
              { code: 'VALIDATION_ERROR', field: 'sku', message: 'That SKU is already taken.' },
            ],
          },
          { status: 422 },
        ),
      ),
    )
    renderWithProviders(<ProductForm product={PRODUCT} version={3} />)

    await userEvent.type(screen.getByLabelText(/^Name/), ' Fingers')
    submitForm()

    // The rejection lands on the input that caused it, not in a toast (§18).
    expect(await screen.findByText('That SKU is already taken.')).toBeInTheDocument()
  })

  it('reports a 409 as a toast carrying the request id', async () => {
    server.use(
      categoryHandler(),
      http.patch('/api/catalog/products/p1', () =>
        HttpResponse.json(
          {
            success: false,
            data: null,
            meta: { requestId: 'req-conflict' },
            errors: [{ code: 'CONFLICT', message: 'A product with that SKU already exists.' }],
          },
          { status: 409 },
        ),
      ),
    )
    renderWithProviders(<ProductForm product={PRODUCT} version={3} />)

    await userEvent.type(screen.getByLabelText(/^Name/), ' Fingers')
    submitForm()

    // Errors go to the ASSERTIVE toast region so a screen reader is
    // interrupted; the request id is what a user quotes in a support ticket.
    await waitFor(() => {
      const region = document.querySelector('[aria-live="assertive"]')
      expect(region).toHaveTextContent('Conflict')
      expect(region).toHaveTextContent('req-conflict')
    })
  })

  it('sends If-Match with the loaded version when editing', async () => {
    let ifMatch: string | null = null
    server.use(
      categoryHandler(),
      http.patch('/api/catalog/products/p1', ({ request }) => {
        ifMatch = request.headers.get('if-match')
        return HttpResponse.json(ok({ ...PRODUCT, version: 4 }), {
          headers: { ETag: 'W/"v4"' },
        })
      }),
    )

    renderWithProviders(<ProductForm product={PRODUCT} version={3} />)

    await userEvent.type(screen.getByLabelText(/^Name/), ' Fingers')
    submitForm()

    // Optimistic concurrency: the version comes from the record that was
    // loaded, so a concurrent edit is rejected with 412 rather than silently
    // overwritten.
    await waitFor(() => expect(ifMatch).toBe('W/"v3"'))
  })

  it('disables Save until something changes', async () => {
    server.use(categoryHandler())
    renderWithProviders(<ProductForm product={PRODUCT} version={3} />)
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  })

  /**
   * The list already hides the links that lead here. These cover the gap that
   * left: both routes rendering this form are reachable by URL, so the form
   * itself has to refuse rather than let someone fill it in and be 403'd on
   * Save.
   *
   * Since F3 the catalogue writers are ADMIN and EXPORTER, so the refusals are
   * asserted against VERIFIER and READ_ONLY, which hold `read all` and no
   * catalogue write. The form's own gate still picks `update` for edit and
   * `create` for new, which is why both modes are covered for each role.
   */
  describe('authorization', () => {
    it('renders the create form for an ADMIN', async () => {
      server.use(categoryHandler())
      renderWithProviders(<ProductForm />, { roles: ['ADMIN'] })

      expect(screen.getByRole('button', { name: 'Create product' })).toBeInTheDocument()
      expect(document.getElementById('product-form')).not.toBeNull()
    })

    it('renders the create form for an EXPORTER - F3 granted the catalogue', async () => {
      server.use(categoryHandler())
      renderWithProviders(<ProductForm />, { roles: ['EXPORTER'] })

      // This asserted a refusal until F3. An exporter now holds
      // `create Product`, so the form is theirs to submit.
      expect(screen.getByRole('button', { name: 'Create product' })).toBeInTheDocument()
      expect(document.getElementById('product-form')).not.toBeNull()
    })

    it('refuses the create form to a VERIFIER, with no form to fill in', async () => {
      server.use(categoryHandler())
      renderWithProviders(<ProductForm />, { roles: ['VERIFIER'] })

      expect(screen.getByText('You cannot change the catalog')).toBeInTheDocument()
      // The point of the gate: no form and no submit control, so the 403 on
      // Save is never reached in the first place.
      expect(document.getElementById('product-form')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Create product' })).toBeNull()
    })

    it('refuses the create form to a READ_ONLY user', async () => {
      server.use(categoryHandler())
      renderWithProviders(<ProductForm />, { roles: ['READ_ONLY'] })

      expect(screen.getByText('You cannot change the catalog')).toBeInTheDocument()
      expect(document.getElementById('product-form')).toBeNull()
    })

    it('renders the edit form for an ADMIN', async () => {
      server.use(categoryHandler())
      renderWithProviders(<ProductForm product={PRODUCT} version={3} />, { roles: ['ADMIN'] })

      expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
      expect(document.getElementById('product-form')).not.toBeNull()
    })

    it('renders the edit form for an EXPORTER - edit checks update, not create', async () => {
      server.use(categoryHandler())
      renderWithProviders(<ProductForm product={PRODUCT} version={3} />, { roles: ['EXPORTER'] })

      // F3 granted `update Product` alongside `create`, so both modes open.
      // The gate still asks for the right one per mode, which is what keeps
      // this distinct from the create case above.
      expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
      expect(document.getElementById('product-form')).not.toBeNull()
    })

    it('refuses the edit form to a VERIFIER', async () => {
      server.use(categoryHandler())
      renderWithProviders(<ProductForm product={PRODUCT} version={3} />, { roles: ['VERIFIER'] })

      expect(screen.getByText('You cannot change the catalog')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
    })

    it('refuses the edit form to a READ_ONLY user', async () => {
      server.use(categoryHandler())
      renderWithProviders(<ProductForm product={PRODUCT} version={3} />, { roles: ['READ_ONLY'] })

      expect(screen.getByText('You cannot change the catalog')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
    })

    it('leaves a refused user a way back rather than a dead end', async () => {
      server.use(categoryHandler())
      renderWithProviders(<ProductForm />, { roles: ['READ_ONLY'] })

      expect(screen.getByRole('link', { name: 'Back to products' })).toHaveAttribute(
        'href',
        '/catalog/products',
      )
    })
  })
})

/**
 * The version this form writes back with.
 *
 * `STALE_TIME.detail` is 0, so the edit page refetches on every mount and React
 * Query serves the cached record first, with `isPending` already false. The form
 * is mounted from the stale snapshot and re-rendered with the fresh one - which
 * the `rerender` below does literally.
 *
 * `defaultValues` is read once, so the fields stay stale. Reading `version` at
 * submit time therefore paired stale values with the CURRENT version: an
 * If-Match the server accepts, overwriting another edit with no 412 and no
 * warning.
 */
describe('ProductForm \u00b7 stale version protection', () => {
  const PRODUCT = {
    id: 'p1',
    sku: 'TRY-TUR-001',
    name: 'Turmeric Powder',
    categoryId: 'c1',
    shortDescription: null,
    description: null,
    brand: null,
    countryOfOrigin: null,
    hsCode: null,
    status: 'DRAFT' as const,
    isActive: true,
    version: 3,
  } as unknown as Parameters<typeof ProductForm>[0]['product']

  it('sends the version its values came from, not one a refetch advanced to', async () => {
    let sentIfMatch: string | null = null
    let sentName: string | undefined

    server.use(
      categoryHandler(),
      http.patch('/api/catalog/products/:id', async ({ request }) => {
        sentIfMatch = request.headers.get('if-match')
        sentName = ((await request.json()) as { name?: string }).name
        return detail({ ...PRODUCT, version: 4 }, 4)
      }),
    )

    const view = renderWithProviders(<ProductForm product={PRODUCT} version={3} />)
    await screen.findByLabelText(/^Name/)

    view.rerender(
      <ProductForm
        product={{ ...PRODUCT!, name: 'Renamed by someone else', version: 4 }}
        version={4}
      />,
    )

    expect(screen.getByLabelText(/^Name/)).toHaveValue('Turmeric Powder')

    await userEvent.type(screen.getByLabelText(/^Name/), ' Fine')
    submitForm()

    await waitFor(() => expect(sentIfMatch).not.toBeNull())
    expect(sentIfMatch).toBe('W/"v3"')
    expect(sentName).toBe('Turmeric Powder Fine')
  })

  it('still sends the current version on an ordinary edit', async () => {
    let sentIfMatch: string | null = null
    server.use(
      categoryHandler(),
      http.patch('/api/catalog/products/:id', ({ request }) => {
        sentIfMatch = request.headers.get('if-match')
        return detail({ ...PRODUCT, version: 4 }, 4)
      }),
    )

    renderWithProviders(<ProductForm product={PRODUCT} version={3} />)
    await screen.findByLabelText(/^Name/)

    await userEvent.type(screen.getByLabelText(/^Name/), ' Fine')
    submitForm()

    await waitFor(() => expect(sentIfMatch).toBe('W/"v3"'))
  })
})
