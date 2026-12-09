import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { detail, http, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'

import type { Supplier } from '../../types'
import { SupplierForm } from '../supplier-form'

const SUPPLIER = {
  id: 's1',
  supplierCode: 'SUP-000001',
  companyName: 'Acme Spices',
  legalName: 'Acme Spices Pvt Ltd',
  businessType: 'MANUFACTURER',
  email: 'trade@acme.test',
  phone: '+91 484 000 0000',
  country: 'IN',
  state: 'Kerala',
  city: 'Kochi',
  status: 'APPROVED' as const,
  isVerified: true,
  verifiedAt: null,
  accountId: null,
  version: 3,
  createdAt: '',
  updatedAt: '',
  deletedAt: null,
  website: null,
  gstNumber: null,
  iecNumber: null,
  panNumber: null,
  contacts: [],
  addresses: [],
} as unknown as Supplier

/** jsdom does not implement `form=` on a submit button outside the form. */
function submitForm() {
  const form = document.getElementById('supplier-form')
  if (!form) throw new Error('supplier-form not found')
  fireEvent.submit(form)
}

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
 * If-Match the server accepts, overwriting another edit with no 412.
 */
describe('SupplierForm · stale version protection', () => {
  it('sends the version its values came from, not one a refetch advanced to', async () => {
    let sentIfMatch: string | null = null
    let sentName: string | undefined

    server.use(
      http.patch('/api/suppliers/s1', async ({ request }) => {
        sentIfMatch = request.headers.get('if-match')
        sentName = ((await request.json()) as { companyName?: string }).companyName
        return detail({ ...SUPPLIER, version: 4 }, 4)
      }),
    )

    const view = renderWithProviders(<SupplierForm supplier={SUPPLIER} version={3} />)
    await screen.findByLabelText(/company name/i)

    // Somebody else edited it; the refetch lands and the page hands this form
    // the newer record.
    view.rerender(
      <SupplierForm
        supplier={{ ...SUPPLIER, companyName: 'Renamed by someone else', version: 4 }}
        version={4}
      />,
    )

    // The staleness is real, not hypothetical.
    expect(screen.getByLabelText(/company name/i)).toHaveValue('Acme Spices')

    await userEvent.type(screen.getByLabelText(/company name/i), ' Ltd')
    submitForm()

    await waitFor(() => expect(sentIfMatch).not.toBeNull())

    // v3 - what the values belong to. The server compares it against the stored
    // v4 and returns 412, which describeApiError surfaces as "this record
    // changed while you were editing".
    expect(sentIfMatch).toBe('W/"v3"')
    expect(sentName).toBe('Acme Spices Ltd')
  })

  it('still sends the current version on an ordinary edit', async () => {
    let sentIfMatch: string | null = null
    server.use(
      http.patch('/api/suppliers/s1', ({ request }) => {
        sentIfMatch = request.headers.get('if-match')
        return detail({ ...SUPPLIER, version: 4 }, 4)
      }),
    )

    renderWithProviders(<SupplierForm supplier={SUPPLIER} version={3} />)
    await screen.findByLabelText(/company name/i)

    await userEvent.type(screen.getByLabelText(/company name/i), ' Ltd')
    submitForm()

    await waitFor(() => expect(sentIfMatch).toBe('W/"v3"'))
  })
})
