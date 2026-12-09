import { expect, test } from '@playwright/test'

import { interactive } from './support/interactive'
import { signInAsNewStaff } from './support/staff-fixture'

/**
 * The journey that did not exist (PR C).
 *
 * `/catalog/categories/new` was linked from the category tree while no such
 * route existed, so this spec is the thing that would have caught it: it clicks
 * the control a person clicks, rather than asserting an href and stopping.
 *
 * The fixture bootstraps an ADMIN, which is what it can create. Role coverage
 * for EXPORTER lives where it can be exhaustive and cheap - the ability matrix
 * in `abilities.test.ts`, the component gates in `category-form.test.tsx`, and
 * the HTTP boundary in `catalog-api.integration.test.ts`.
 */
test.describe('category create and edit', () => {
  test.skip(!process.env.DATABASE_URL, 'requires a seeded database')

  test('creates a category from the tree, then renames it', async ({ page }) => {
    await signInAsNewStaff(page, 'category')

    const name = `E2E Cat ${Date.now().toString(36)}`

    await page.goto('/catalog/categories')
    await (await interactive(page.getByRole('link', { name: 'New category' }).first())).click()

    // The route existing at all is the regression. Before this change the click
    // above landed on Next's bare 404 and this heading was never rendered.
    await expect(page.getByRole('heading', { name: 'New category' })).toBeVisible()

    await page.getByLabel(/^Name/).fill(name)
    await (await interactive(page.getByRole('button', { name: 'Create category' }))).click()

    await page.waitForURL(/\/catalog\/categories$/)
    await expect(page.getByText(name)).toBeVisible()

    // Now edit it through the per-row control, which is the other half of the
    // UI this change added.
    await (await interactive(page.getByRole('link', { name: `Edit ${name}` }))).click()
    await expect(page.getByRole('heading', { name: 'Edit category' })).toBeVisible()

    const renamed = `${name} Renamed`
    await page.getByLabel(/^Name/).fill(renamed)
    await (await interactive(page.getByRole('button', { name: 'Save changes' }))).click()

    await page.waitForURL(/\/catalog\/categories$/)
    await expect(page.getByText(renamed)).toBeVisible()
  })

  test('serves the branded 404 for a catalog URL that does not exist', async ({ page }) => {
    await signInAsNewStaff(page, 'notfound')

    await page.goto('/catalog/categories/this-route-does-not-exist/nope')

    await expect(page.getByText('This page does not exist')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Back to dashboard' })).toBeVisible()
    // Next's built-in page, which is what this used to be: asserted absent so
    // the test fails if the root not-found stops being picked up rather than
    // passing on a page that merely has a 404 in it somewhere.
    await expect(page.getByText('This page could not be found')).toHaveCount(0)
  })
})
