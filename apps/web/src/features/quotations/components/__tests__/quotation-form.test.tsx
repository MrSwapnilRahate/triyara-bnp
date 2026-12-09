import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { detail, http, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'

import { QuotationForm } from '../quotation-form'
import { quotation as makeQuotation } from './fixtures'

/** jsdom does not implement `form=` on a submit button outside the form. */
function submitForm() {
  const form = document.getElementById('quotation-form')
  if (!form) throw new Error('quotation-form not found')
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
 * If-Match the server accepts, overwriting another edit with no 412 and no
 * warning. A quotation is the document a buyer has already been shown, which is
 * the worst place in the product for an edit to vanish silently.
 */
describe('QuotationForm · stale version protection', () => {
  it('sends the version its values came from, not one a refetch advanced to', async () => {
    const QUOTATION = makeQuotation({ version: 3, title: 'Q3 spice programme' })
    let sentIfMatch: string | null = null
    let sentTitle: string | undefined

    server.use(
      http.patch('/api/quotations/:id', async ({ request }) => {
        sentIfMatch = request.headers.get('if-match')
        sentTitle = ((await request.json()) as { title?: string }).title
        return detail({ ...QUOTATION, version: 4 }, 4)
      }),
    )

    const view = renderWithProviders(<QuotationForm quotation={QUOTATION} version={3} />)
    await screen.findByLabelText(/^title/i)

    view.rerender(
      <QuotationForm
        quotation={makeQuotation({ version: 4, title: 'Renamed by someone else' })}
        version={4}
      />,
    )

    expect(screen.getByLabelText(/^title/i)).toHaveValue('Q3 spice programme')

    await userEvent.type(screen.getByLabelText(/^title/i), ' Rev B')
    submitForm()

    await waitFor(() => expect(sentIfMatch).not.toBeNull())

    // v3 - what the values belong to. The server compares it against the stored
    // v4 and returns 412, which describeApiError surfaces as "this record
    // changed while you were editing".
    expect(sentIfMatch).toBe('W/"v3"')
    expect(sentTitle).toBe('Q3 spice programme Rev B')
  })

  it('still sends the current version on an ordinary edit', async () => {
    const QUOTATION = makeQuotation({ version: 3, title: 'Q3 spice programme' })
    let sentIfMatch: string | null = null
    server.use(
      http.patch('/api/quotations/:id', ({ request }) => {
        sentIfMatch = request.headers.get('if-match')
        return detail({ ...QUOTATION, version: 4 }, 4)
      }),
    )

    renderWithProviders(<QuotationForm quotation={QUOTATION} version={3} />)
    await screen.findByLabelText(/^title/i)

    await userEvent.type(screen.getByLabelText(/^title/i), ' Rev B')
    submitForm()

    await waitFor(() => expect(sentIfMatch).toBe('W/"v3"'))
  })
})
